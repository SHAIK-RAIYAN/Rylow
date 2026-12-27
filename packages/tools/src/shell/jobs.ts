import type { ProcessRunResult } from "@rylow/sandbox";

/** Output kept per job. Older text is dropped; offsets stay absolute so paging still works. */
const MAX_JOB_BUFFER_CHARS = 512 * 1024;
const MAX_RUNNING_JOBS = 8;
const MAX_KEPT_JOBS = 24;

export type ShellJobState = "running" | "exited" | "killed";

export interface ShellJobInfo {
  id: string;
  command: string;
  state: ShellJobState;
  exitCode: number | null;
  signal: string | null;
  startedAt: number;
  endedAt?: number | undefined;
  /** Total characters of output produced so far (absolute, includes dropped text). */
  totalChars: number;
  /** Characters dropped from the start of the buffer. */
  droppedChars: number;
}

interface Job extends ShellJobInfo {
  controller: AbortController;
  buffer: string;
  /** Absolute offset the last shell_status call read up to. */
  statusCursor: number;
  done: Promise<void>;
  killRequested: boolean;
  sessionId: string | undefined;
  /** Queue a completion notice when the job ends (true once it runs in the background). */
  notify: boolean;
  result?: ProcessRunResult | undefined;
}

export interface JobStartOptions {
  /** Session the job belongs to; completion notices are queued per session. */
  sessionId?: string | undefined;
  /** Queue a completion notice when it ends. Default true; foreground-first jobs pass false. */
  notify?: boolean | undefined;
  /** Extra live-output listener (the foreground tool card). */
  onOutput?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
}

export type JobRunner = (
  signal: AbortSignal,
  onOutput: (stream: "stdout" | "stderr", text: string) => void,
) => Promise<ProcessRunResult>;

/**
 * Table of long-running shell commands. Each job streams its (already redacted) output into a
 * bounded buffer the model reads with shell_status or shell_output, and can be stopped with
 * shell_kill. When a job that runs in the background ends by itself, a notice is queued for its
 * session: the agent loop calls `drainNotices(sessionId)` at the start of a turn and injects the
 * strings as a system note, so the model does not have to poll.
 */
export class ShellJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly notices = new Map<string, string[]>();
  private counter = 0;

  /** Starts a job. Returns an error string when too many jobs are already running. */
  start(
    command: string,
    run: JobRunner,
    opts: JobStartOptions = {},
  ): { ok: true; job: ShellJobInfo } | { ok: false; error: string } {
    const running = [...this.jobs.values()].filter((j) => j.state === "running").length;
    if (running >= MAX_RUNNING_JOBS) {
      return {
        ok: false,
        error: `TOO_MANY_JOBS: ${running} background commands are already running. Stop one with shell_kill first.`,
      };
    }
    this.counter++;
    const controller = new AbortController();
    const job: Job = {
      id: `sh_${this.counter}`,
      command,
      state: "running",
      exitCode: null,
      signal: null,
      startedAt: Date.now(),
      totalChars: 0,
      droppedChars: 0,
      controller,
      buffer: "",
      statusCursor: 0,
      killRequested: false,
      sessionId: opts.sessionId,
      notify: opts.notify ?? true,
      done: Promise.resolve(),
    };
    const append = (text: string) => {
      if (!text) return;
      job.buffer += text;
      job.totalChars += text.length;
      if (job.buffer.length > MAX_JOB_BUFFER_CHARS) {
        const drop = job.buffer.length - MAX_JOB_BUFFER_CHARS;
        job.buffer = job.buffer.slice(drop);
        job.droppedChars += drop;
      }
    };
    job.done = run(controller.signal, (stream, text) => {
      append(text);
      opts.onOutput?.(stream, text);
    }).then(
      (res) => {
        job.result = res;
        job.state = job.killRequested ? "killed" : "exited";
        job.exitCode = res.exitCode;
        job.signal = res.signal;
        job.endedAt = Date.now();
        if (!res.ok && res.error) append(`\n[${res.error}]\n`);
        else if (res.timedOut) append("\n[timed out]\n");
        this.noticeEnd(job);
      },
      (err: unknown) => {
        job.state = job.killRequested ? "killed" : "exited";
        job.endedAt = Date.now();
        append(`\n[failed: ${(err as Error).message}]\n`);
        this.noticeEnd(job);
      },
    );
    this.jobs.set(job.id, job);
    this.evict();
    return { ok: true, job: this.info(job) };
  }

  private noticeEnd(job: Job): void {
    if (!job.notify || job.killRequested) return;
    const secs = Math.round(((job.endedAt ?? Date.now()) - job.startedAt) / 1000);
    const how = job.exitCode === null ? "stopped" : `exited with code ${job.exitCode}`;
    const cmd = job.command.length > 80 ? `${job.command.slice(0, 77)}...` : job.command;
    const key = job.sessionId ?? "";
    const q = this.notices.get(key) ?? [];
    q.push(
      `Background command ${job.id} (${cmd}) ${how} after ${secs}s. Read its output with shell_output ${job.id}.`,
    );
    this.notices.set(key, q);
  }

  /**
   * Returns and clears the completion notices queued for a session. The agent loop injects
   * them as a system note at the start of the next turn.
   */
  drainNotices(sessionId?: string): string[] {
    const key = sessionId ?? "";
    const q = this.notices.get(key) ?? [];
    this.notices.delete(key);
    return q;
  }

  /** Waits until the job ends or `ms` pass. */
  async waitFor(
    id: string,
    ms: number,
  ): Promise<{ ended: boolean; result?: ProcessRunResult | undefined }> {
    const job = this.jobs.get(id);
    if (!job) return { ended: true };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), ms);
      timer.unref?.();
    });
    const outcome = await Promise.race([job.done.then(() => "done" as const), timeout]);
    if (timer) clearTimeout(timer);
    return outcome === "done" ? { ended: true, result: job.result } : { ended: false };
  }

  /** Turns on the completion notice for a job that was started in the foreground. */
  markBackground(id: string): void {
    const job = this.jobs.get(id);
    if (job) job.notify = true;
  }

  /** Last `lines` lines of a job's output so far. */
  tail(id: string, lines: number): string {
    const job = this.jobs.get(id);
    if (!job) return "";
    return job.buffer.split("\n").slice(-lines).join("\n");
  }

  private evict(): void {
    const finished = [...this.jobs.values()].filter((j) => j.state !== "running");
    for (const j of finished.slice(0, Math.max(0, this.jobs.size - MAX_KEPT_JOBS))) {
      this.jobs.delete(j.id);
    }
  }

  private info(job: Job): ShellJobInfo {
    return {
      id: job.id,
      command: job.command,
      state: job.state,
      exitCode: job.exitCode,
      signal: job.signal,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      totalChars: job.totalChars,
      droppedChars: job.droppedChars,
    };
  }

  get(id: string): ShellJobInfo | undefined {
    const job = this.jobs.get(id);
    return job ? this.info(job) : undefined;
  }

  list(): ShellJobInfo[] {
    return [...this.jobs.values()].map((j) => this.info(j));
  }

  /** Output from absolute offset `since` on, at most `maxChars` (the newest part wins). */
  read(
    id: string,
    since: number,
    maxChars: number,
  ): { info: ShellJobInfo; text: string; nextOffset: number; skipped: number } | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    const start = Math.max(since, job.droppedChars);
    let text = job.buffer.slice(start - job.droppedChars);
    let skipped = start - since;
    if (text.length > maxChars) {
      skipped += text.length - maxChars;
      text = text.slice(text.length - maxChars);
    }
    return { info: this.info(job), text, nextOffset: job.totalChars, skipped };
  }

  /** Output since the last status call. */
  readNew(id: string, maxChars: number) {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    const res = this.read(id, job.statusCursor, maxChars);
    if (res) job.statusCursor = res.nextOffset;
    return res;
  }

  /** Stops a running job and waits briefly for it to end. */
  async kill(id: string): Promise<ShellJobInfo | undefined> {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    if (job.state === "running") {
      job.killRequested = true;
      job.controller.abort();
      await Promise.race([job.done, new Promise((r) => setTimeout(r, 3000).unref?.())]);
    }
    return this.info(job);
  }

  /** Stops every running job (process exit, session end). */
  killAll(): void {
    for (const job of this.jobs.values()) {
      if (job.state === "running") {
        job.killRequested = true;
        job.controller.abort();
      }
    }
  }
}

export const defaultShellJobs = new ShellJobs();
process.once("exit", () => defaultShellJobs.killAll());
