import { FRAME_SAMPLES, type Recorder, type RecorderHandlers } from "./types.js";
import { readWavFile, toMono16k } from "./wav.js";

export interface FileRecorderOptions {
  /** 16 kHz mono s16le samples, or a WAV path (`file`). */
  samples?: Int16Array;
  file?: string;
  /** Frames per second of wall time relative to real time. 0 = as fast as possible. Default 0. */
  speed?: number;
}

/** Feeds audio from a WAV file (or samples) as 100 ms frames. For tests and offline decode. */
export class FileRecorder implements Recorder {
  readonly kind = "file" as const;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  readonly samples: Int16Array;

  constructor(private readonly opts: FileRecorderOptions) {
    this.samples = opts.samples ?? toMono16k(readWavFile(opts.file ?? ""));
  }

  async start(h: RecorderHandlers): Promise<void> {
    let offset = 0;
    const speed = this.opts.speed ?? 0;
    const step = () => {
      if (this.stopped) return;
      if (offset >= this.samples.length) {
        h.onEnd?.();
        return;
      }
      const frame = new Int16Array(FRAME_SAMPLES);
      frame.set(this.samples.subarray(offset, offset + FRAME_SAMPLES));
      offset += FRAME_SAMPLES;
      h.onFrame(frame);
      if (speed > 0) this.timer = setTimeout(step, 100 / speed);
      else setImmediate(step);
    };
    // First frame after start() resolves, like a device.
    this.timer = setTimeout(step, 0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
