/**
 * Deterministic Fake Clock for testing
 */
export class FakeClock {
  private currentTime: number;
  private originalDateNow: (() => number) | null = null;
  private originalDate: DateConstructor | null = null;
  private originalPerfNow: (() => number) | null = null;
  private startTime: number;

  constructor(initialTime = 1700000000000) {
    this.currentTime = initialTime;
    this.startTime = initialTime;
  }

  now(): number {
    return this.currentTime;
  }

  iso(): string {
    return new Date(this.currentTime).toISOString();
  }

  advance(ms: number): void {
    if (ms < 0) {
      throw new Error("Cannot rewind fake clock using advance()");
    }
    this.currentTime += ms;
  }

  setTime(time: number | Date): void {
    this.currentTime = typeof time === "number" ? time : time.getTime();
  }

  /** Patches Date.now, `new Date()` and performance.now to follow this clock. */
  install(): void {
    if (this.originalDateNow !== null) return;
    const clock = this;
    const RealDate = Date;
    this.originalDateNow = Date.now;
    this.originalDate = RealDate;
    this.originalPerfNow = performance.now.bind(performance);
    class FakeDate extends RealDate {
      constructor(...args: unknown[]) {
        super(...((args.length === 0 ? [clock.now()] : args) as [number]));
      }
      static override now(): number {
        return clock.now();
      }
    }
    globalThis.Date = FakeDate as unknown as DateConstructor;
    performance.now = () => this.currentTime - this.startTime;
  }

  uninstall(): void {
    if (this.originalDateNow === null) return;
    if (this.originalDate) globalThis.Date = this.originalDate;
    if (this.originalPerfNow) performance.now = this.originalPerfNow;
    this.originalDateNow = null;
    this.originalDate = null;
    this.originalPerfNow = null;
  }
}
