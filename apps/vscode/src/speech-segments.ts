/**
 * Splits a live microphone stream into spoken phrases. Pure: frames in, events out, no clock and no I/O.
 * Audio is 16 kHz mono signed 16-bit little-endian, delivered in 50 ms frames of 1600 bytes.
 */
export const speechFrameBytes = 1600;

export type SpeechSegmentEvent =
  | {
    type: 'level';
    level: number
  }
  | {
    /** The phrase so far, for a provisional transcription while the developer is still speaking. */
    type: 'partial';
    phrase: number;
    audio: Buffer
  }
  | {
    /** A finished phrase, closed by a pause or by the length limit. */
    type: 'final';
    phrase: number;
    audio: Buffer
  };

const preRollFrames = 6;
const startFrames = 2;
const pauseFrames = 14;
const minimumSpeechFrames = 5;
const maximumPhraseFrames = 260;
const partialEveryFrames = 20;
const keptSilenceFrames = 4;

function peak(frame: Buffer): number {
  let top = 0;
  for (let offset = 0; offset + 1 < frame.length; offset += 2) {
    const sample = Math.abs(frame.readInt16LE(offset));
    if (sample > top)
      top = sample;
  }
  return top;
}

/** Creates a segmenter. `push` accepts exactly one frame; `flush` closes the phrase in progress when recording stops. */
export function speechSegmenter() {
  let noise = 150;
  let phrase = 0;
  let frames: Buffer[] = [];
  let preRoll: Buffer[] = [];
  let speaking = false;
  let starting = 0;
  let speech = 0;
  let silence = 0;
  let sincePartial = 0;

  function close(events: SpeechSegmentEvent[], trim: number): void {
    if (speech >= minimumSpeechFrames)
      events.push({ type: 'final', phrase, audio: Buffer.concat(trim > 0 ? frames.slice(0, frames.length - trim) : frames) });
    phrase++;
    frames = [];
    speaking = false;
    speech = 0;
    silence = 0;
    sincePartial = 0;
    starting = 0;
  }

  function push(frame: Buffer): SpeechSegmentEvent[] {
    const loudest = peak(frame);
    // The threshold follows the room: it rises above the measured background and never drops below a quiet floor.
    const threshold = Math.min(4000, Math.max(500, noise * 3.5));
    const voiced = loudest > threshold;
    const events: SpeechSegmentEvent[] = [{ type: 'level', level: Math.min(100, Math.round(loudest * 100 / 9000)) }];
    if (!speaking) {
      if (!voiced)
        noise = noise * .95 + loudest * .05;
      preRoll.push(frame);
      if (preRoll.length > preRollFrames)
        preRoll.shift();
      starting = voiced ? starting + 1 : 0;
      if (starting >= startFrames) {
        speaking = true;
        frames = preRoll;
        preRoll = [];
        speech = starting;
        silence = 0;
        sincePartial = 0;
      }
      return events;
    }
    frames.push(frame);
    if (voiced) {
      speech++;
      silence = 0;
    } else {
      silence++;
    }
    if (silence >= pauseFrames) {
      close(events, silence - keptSilenceFrames);
    } else if (frames.length >= maximumPhraseFrames) {
      close(events, 0);
    } else if (++sincePartial >= partialEveryFrames && speech >= minimumSpeechFrames) {
      sincePartial = 0;
      events.push({ type: 'partial', phrase, audio: Buffer.concat(frames) });
    }
    return events;
  }

  function flush(): SpeechSegmentEvent[] {
    const events: SpeechSegmentEvent[] = [];
    if (speaking)
      close(events, Math.max(0, silence - keptSilenceFrames));
    return events;
  }

  return { flush, push };
}
