import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { speechFrameBytes, speechSegmenter } from './speech-segments.js';
import type { SpeechSegmentEvent } from './speech-segments.js';
import { whisperRuntime } from './whisper-runtime.js';

/** What the composer shows for voice input. `finishing` transcribes the last phrase after the developer stops. */
export type DictationState = 'finishing' | 'idle' | 'installing' | 'listening' | 'starting';

export type DictationEvent =
  | {
    type: 'state';
    state: DictationState
  }
  | {
    type: 'level';
    level: number
  }
  | {
    type: 'partial';
    text: string
  }
  | {
    type: 'text';
    text: string
  }
  | {
    type: 'install';
    received: number;
    total: number
  }
  | {
    type: 'error';
    message: string
  };

const removedEnvironment = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|PRIVATE|^AUTH)|^(?:NODE_OPTIONS|ELECTRON_[A-Z_]+|VSCODE_[A-Z_]+)$/i;
const maximumPhrase = 1200;
const quietLimitMs = 45000;
const sessionLimitMs = 10 * 60 * 1000;

// Editor webviews cannot open the microphone, so audio is read in a child process of the extension host: the Windows
// default recording device through winmm, 16 kHz mono, written to standard output as raw samples in 50 ms buffers.
// The process holds no audio and ends when the extension stops it or its output pipe closes.
const capture = `
using System;using System.IO;using System.Threading;using System.Runtime.InteropServices;
public class MoesisCapture {
  [StructLayout(LayoutKind.Sequential)] struct Fmt { public ushort tag, ch; public uint rate, bytes; public ushort align, bits, cb; }
  [StructLayout(LayoutKind.Sequential)] struct Hdr { public IntPtr data; public uint len, rec; public IntPtr user; public uint flags, loops; public IntPtr next, res; }
  [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint dev, ref Fmt f, IntPtr cb, IntPtr inst, uint fl);
  [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr p, int n);
  [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr p, int n);
  [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
  public static void Run() {
    var f = new Fmt { tag = 1, ch = 1, rate = 16000, bits = 16, align = 2, bytes = 32000 }; IntPtr h;
    var ev = new AutoResetEvent(false);
    int e = waveInOpen(out h, 0xFFFFFFFF, ref f, ev.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, 0x50000);
    if (e != 0) throw new InvalidOperationException("The default recording device could not be opened (code " + e + "). Check that a microphone is connected and allowed for desktop apps.");
    int n = Marshal.SizeOf(typeof(Hdr)); var hs = new IntPtr[6];
    for (int i = 0; i < hs.Length; i++) { var hd = new Hdr { data = Marshal.AllocHGlobal(${speechFrameBytes}), len = ${speechFrameBytes} }; hs[i] = Marshal.AllocHGlobal(n); Marshal.StructureToPtr(hd, hs[i], false); waveInPrepareHeader(h, hs[i], n); waveInAddBuffer(h, hs[i], n); }
    waveInStart(h);
    var o = Console.OpenStandardOutput(); var b = new byte[${speechFrameBytes}]; int next = 0;
    for (;;) { ev.WaitOne(200);
      for (;;) { var hd = (Hdr)Marshal.PtrToStructure(hs[next], typeof(Hdr)); if ((hd.flags & 1) == 0) break;
        int got = (int)hd.rec; Marshal.Copy(hd.data, b, 0, got); o.Write(b, 0, got); o.Flush();
        waveInAddBuffer(h, hs[next], n); next = (next + 1) % hs.Length; } }
  }
}
`;

const recorder = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
${capture}
'@
  [MoesisCapture]::Run()
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`;

function windowsPowerShell(): string | undefined {
  const path = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return existsSync(path) ? path : undefined;
}

/**
 * Voice input for the composer, started only by the developer. Moesis records the microphone itself and transcribes
 * on this computer with a local Whisper model; no audio or text is sent to any service. The model is a one-time
 * download the developer starts explicitly.
 */
export function dictation(speechDirectory: () => string) {
  const runtime = whisperRuntime(speechDirectory);
  let child: ChildProcess | undefined;
  let state: DictationState = 'idle';
  let listener: ((event: DictationEvent) => void) | undefined;
  let limits: ReturnType<typeof setInterval> | undefined;

  function availability(): {
    available: boolean;
    installed: boolean;
    downloadBytes: number;
    reason: string
  } {
    const base = { installed: runtime.installed(), downloadBytes: runtime.downloadBytes };
    if (vscode.env.remoteName)
      return { ...base, available: false, reason: 'Voice input needs the microphone of the computer running the extension, so it is unavailable in remote sessions.' };
    if (!runtime.supported() || !windowsPowerShell())
      return { ...base, available: false, reason: 'Voice input is available on 64-bit Windows only for now.' };
    return {
      ...base, available: true,
      reason: base.installed ? 'Dictate. Your speech is transcribed on this computer and never sent anywhere.' : 'Voice input needs a one-time download of the local speech model.'
    };
  }

  const current = (): DictationState => state;

  function change(next: DictationState): void {
    state = next;
    listener?.({ type: 'state', state });
  }

  function fail(message: string): void {
    listener?.({ type: 'error', message });
  }

  /** Downloads the speech model and runner after the developer asked for it in the composer. */
  async function install(receive: (event: DictationEvent) => void): Promise<void> {
    if (state !== 'idle')
      return;
    listener = receive;
    change('installing');
    try {
      let reported = 0;
      await runtime.install((received, total) => {
        if (received - reported > 512 * 1024 || received === total) {
          reported = received;
          listener?.({ type: 'install', received, total });
        }
      });
    } catch (error) {
      fail(error instanceof Error ? error.message : 'The voice model could not be downloaded.');
    } finally {
      change('idle');
      listener = undefined;
    }
  }

  function stopCapture(): void {
    clearInterval(limits);
    const running = child;
    child = undefined;
    if (running && running.exitCode === null)
      running.kill();
  }

  async function start(receive: (event: DictationEvent) => void): Promise<void> {
    const executable = windowsPowerShell();
    const facts = availability();
    if (!facts.available || !executable)
      throw new Error(facts.reason);
    if (!facts.installed)
      throw new Error('Download the voice model first.');
    if (state !== 'idle')
      return;
    listener = receive;
    change('starting');
    try {
      await runtime.start();
    } catch (error) {
      fail(error instanceof Error ? error.message : 'The local voice runner did not start.');
      change('idle');
      listener = undefined;
      return;
    }
    // The developer may have stopped while the model was loading.
    if (current() !== 'starting')
      return;
    const segments = speechSegmenter();
    const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !removedEnvironment.test(name)));
    const started = spawn(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(recorder, 'utf16le').toString('base64')],
      { shell: false, windowsHide: true, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    child = started;
    let pending: Buffer = Buffer.alloc(0);
    let problem = '';
    let finals: Promise<void> = Promise.resolve();
    let provisional = false;
    let finished = -1;
    let context = '';
    let shownLevel = -1;
    let lastSpeech = Date.now();
    const begun = Date.now();

    const handle = (event: SpeechSegmentEvent) => {
      if (event.type === 'level') {
        if (Math.abs(event.level - shownLevel) >= 2) {
          shownLevel = event.level;
          listener?.({ type: 'level', level: event.level });
        }
        return;
      }
      lastSpeech = Date.now();
      if (event.type === 'partial') {
        // One provisional request at a time; a phrase that has since been finalized ignores its late provisional text.
        if (provisional)
          return;
        provisional = true;
        void runtime.transcribe(event.audio, context).then(text => {
          if (text && event.phrase > finished)
            listener?.({ type: 'partial', text: text.slice(0, maximumPhrase) });
        }, () => undefined).finally(() => {
          provisional = false;
        });
        return;
      }
      finals = finals.then(async () => {
        const text = await runtime.transcribe(event.audio, context).catch(() => '');
        finished = event.phrase;
        // An empty final still clears the provisional words of a phrase that turned out to be noise.
        listener?.({ type: 'text', text: text.slice(0, maximumPhrase) });
        if (text)
          context = `${context} ${text}`.slice(-300);
      });
    };

    const finish = () => {
      if (child === started)
        child = undefined;
      clearInterval(limits);
      if (state !== 'listening' && state !== 'starting')
        return;
      change('finishing');
      segments.flush().forEach(handle);
      void finals.finally(() => {
        if (problem && !/^\s*$/.test(problem))
          fail(`Voice input stopped: ${problem.trim().slice(0, 300)}`);
        change('idle');
        listener = undefined;
      });
    };

    started.stdout?.on('data', (chunk: Buffer) => {
      if (state === 'starting')
        change('listening');
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= speechFrameBytes) {
        segments.push(pending.subarray(0, speechFrameBytes)).forEach(handle);
        pending = pending.subarray(speechFrameBytes);
      }
    });
    started.stderr?.setEncoding('utf8');
    started.stderr?.on('data', (text: string) => {
      problem = (problem + text).slice(-600);
    });
    started.once('error', () => {
      problem ||= 'the recorder could not start on this computer.';
      finish();
    });
    started.once('exit', finish);
    limits = setInterval(() => {
      if (Date.now() - lastSpeech > quietLimitMs || Date.now() - begun > sessionLimitMs)
        stopCapture();
    }, 1000);
  }

  /** Stops recording. The phrase in progress is still transcribed before the state returns to idle. */
  function stop(): void {
    if (state === 'starting' && !child) {
      change('idle');
      listener = undefined;
      return;
    }
    stopCapture();
  }

  function dispose(): void {
    listener = undefined;
    stopCapture();
    runtime.stop();
  }

  return { availability, dispose, install, start, state: () => state, stop };
}

export type Dictation = ReturnType<typeof dictation>;
