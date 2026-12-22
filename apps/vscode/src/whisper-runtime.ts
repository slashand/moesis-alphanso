import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

/**
 * Local speech-to-text with the open-source Whisper model. Audio is transcribed on this computer by a runner bound
 * to the loopback interface; no audio, text or identifier leaves the machine. The runner and model are fetched once,
 * only when the developer asks, from their publishers and checked against pinned SHA-256 digests.
 *
 * Provenance: whisper.cpp build b5907 (MIT, https://github.com/ggml-org/whisper.cpp) and the Whisper base.en model in
 * its 5-bit quantized form (MIT, https://huggingface.co/ggerganov/whisper.cpp).
 */
const assets = {
  runner: {
    name: 'whisper-bin-x64.zip', bytes: 9168428, sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
    url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip'
  },
  model: {
    name: 'ggml-base.en-q5_1.bin', bytes: 59721011, sha256: '4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin'
  }
} as const;

const removedEnvironment = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|PRIVATE|^AUTH)|^(?:NODE_OPTIONS|ELECTRON_[A-Z_]+|VSCODE_[A-Z_]+)$/i;
const idleServerMs = 5 * 60 * 1000;

/** Total one-time download in bytes. */
export const whisperDownloadBytes = assets.runner.bytes + assets.model.bytes;

function wave(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No free local port')));
    });
  });
}

/** Whisper assets and runner under one directory, normally `<Moesis home>/speech`. */
export function whisperRuntime(directory: () => string) {
  let server: {
    child: ChildProcess;
    origin: string
  } | undefined;
  let starting: Promise<string> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;

  const runnerDirectory = () => join(directory(), 'whisper-b5907');
  const executable = () => join(runnerDirectory(), 'Release', 'whisper-server.exe');
  const model = () => join(directory(), assets.model.name);

  function supported(): boolean {
    return process.platform === 'win32' && process.arch === 'x64';
  }

  function installed(): boolean {
    return existsSync(executable()) && existsSync(model());
  }

  async function download(asset: typeof assets[keyof typeof assets], target: string, progress: (bytes: number) => void): Promise<void> {
    const partial = `${target}.partial`;
    const response = await fetch(asset.url, { redirect: 'follow' });
    if (!response.ok || !response.body)
      throw new Error(`The download of ${asset.name} failed (${response.status}).`);
    const hash = createHash('sha256');
    const file = createWriteStream(partial);
    let received = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        received += chunk.length;
        if (received > asset.bytes)
          throw new Error(`${asset.name} is larger than expected.`);
        if (!file.write(chunk))
          await new Promise<void>(resolve => file.once('drain', () => resolve()));
        progress(chunk.length);
      }
      await new Promise<void>((resolve, reject) => file.end((error?: Error | null) => error ? reject(error) : resolve()));
      if (received !== asset.bytes || hash.digest('hex') !== asset.sha256)
        throw new Error(`${asset.name} did not match its published checksum, so it was discarded.`);
      await rename(partial, target);
    } catch (error) {
      file.destroy();
      await rm(partial, { force: true });
      throw error;
    }
  }

  /** Fetches the runner and model after the developer's explicit request. Nothing is kept unless its checksum matches. */
  async function install(progress: (received: number, total: number) => void): Promise<void> {
    if (!supported())
      throw new Error('Local voice input is available on 64-bit Windows only for now.');
    await mkdir(directory(), { recursive: true });
    let received = 0;
    const report = (bytes: number) => progress(received += bytes, whisperDownloadBytes);
    if (!existsSync(model()))
      await download(assets.model, model(), report);
    else
      report(assets.model.bytes);
    if (!existsSync(executable())) {
      const archive = join(directory(), assets.runner.name);
      await download(assets.runner, archive, report);
      const staging = `${runnerDirectory()}.staging`;
      await rm(staging, { recursive: true, force: true });
      await mkdir(staging, { recursive: true });
      await new Promise<void>((resolve, reject) => {
        const tar = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', staging], { shell: false, windowsHide: true, stdio: 'ignore' });
        tar.once('error', reject);
        tar.once('exit', code => code === 0 ? resolve() : reject(new Error('The voice runner could not be unpacked.')));
      });
      await rm(runnerDirectory(), { recursive: true, force: true });
      await rename(staging, runnerDirectory());
      await rm(archive, { force: true });
      await writeFile(join(directory(), 'PROVENANCE.json'), JSON.stringify({
        purpose: 'Local voice input for Moesis. Safe to delete; Moesis offers the download again.',
        runner: { source: assets.runner.url, sha256: assets.runner.sha256, license: 'MIT' }, model: { source: assets.model.url, sha256: assets.model.sha256, license: 'MIT' }
      }, null, 2));
    } else {
      report(assets.runner.bytes);
    }
    if (!installed() || (await stat(model())).size !== assets.model.bytes)
      throw new Error('The voice model did not install correctly.');
  }

  function stop(): void {
    clearTimeout(idle);
    const running = server?.child;
    server = undefined;
    starting = undefined;
    if (running && running.exitCode === null)
      running.kill();
  }

  async function origin(): Promise<string> {
    if (server && server.child.exitCode === null)
      return server.origin;
    starting ??= (async () => {
      const port = await freePort();
      const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !removedEnvironment.test(name)));
      // `-ac 768` limits the audio window to about 15 seconds, which is what makes short phrases fast; the segmenter never sends more.
      const child = spawn(executable(), ['-m', model(), '--host', '127.0.0.1', '--port', String(port), '-t', String(Math.max(2, Math.min(8, availableParallelism()))), '-nt', '-ac', '768', '-sns'],
        { cwd: join(runnerDirectory(), 'Release'), shell: false, windowsHide: true, env: environment, stdio: 'ignore' });
      const address = `http://127.0.0.1:${port}`;
      const failed = new Promise<never>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', () => reject(new Error('The local voice runner stopped unexpectedly.')));
      });
      failed.catch(() => undefined);
      const ready = (async () => {
        for (let attempt = 0; attempt < 120; attempt++) {
          if (await fetch(address, { signal: AbortSignal.timeout(1000) }).then(response => response.ok, () => false))
            return;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        throw new Error('The local voice runner did not start.');
      })();
      try {
        await Promise.race([ready, failed]);
      } catch (error) {
        child.kill();
        throw error;
      }
      child.once('exit', () => {
        if (server?.child === child)
          server = undefined;
      });
      server = { child, origin: address };
      return address;
    })().finally(() => {
      starting = undefined;
    });
    return starting;
  }

  /** Transcribes one phrase of 16 kHz mono PCM. `context` biases spelling toward words already in the composer. */
  async function transcribe(pcm: Buffer, context: string): Promise<string> {
    const address = await origin();
    clearTimeout(idle);
    idle = setTimeout(stop, idleServerMs);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wave(pcm))], { type: 'audio/wav' }), 'phrase.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0.0');
    form.append('prompt', `Moesis and Alphanso. ${context}`.slice(-400));
    const response = await fetch(`${address}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
    if (!response.ok)
      throw new Error('The local voice runner could not transcribe that phrase.');
    const body = await response.json() as {
      text?: unknown
    };
    const text = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
    // The model labels silence and noise in brackets; those are not words the developer said.
    return /^[[(].*[\])]$/.test(text) ? '' : text.replace(/\s*[[(](?:BLANK_AUDIO|silence|inaudible|music)[\])]\s*/gi, ' ').trim();
  }

  return { downloadBytes: whisperDownloadBytes, install, installed, start: origin, stop, supported, transcribe };
}

export type WhisperRuntime = ReturnType<typeof whisperRuntime>;
