/**
 * Deterministic Fake Clock for testing
 */
export class FakeClock {
  private currentTime: number;
  private originalDateNow: (() => number) | null = null;

  constructor(initialTime = 1700000000000) {
    this.currentTime = initialTime;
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

  install(): void {
    if (this.originalDateNow === null) {
      this.originalDateNow = Date.now;
      Date.now = () => this.now();
    }
  }

  uninstall(): void {
    if (this.originalDateNow !== null) {
      Date.now = this.originalDateNow;
      this.originalDateNow = null;
    }
  }
}
