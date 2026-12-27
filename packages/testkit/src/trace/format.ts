import { createHash } from "node:crypto";
import { isVolatileContextText, type NormalizedRequest, type StreamEvent } from "@rylow/ai";
import { redactSecrets } from "@rylow/core";
import type { ContentBlock } from "@rylow/protocol";

/** Placeholder the recorder writes for the workspace root; replay puts the real root back. */
export const TRACE_ROOT = "<ROOT>";
export const TRACE_VERSION = 1;

/** What a replayed request must look like for the recorded turn to apply. */
export interface TraceKey {
  /** Hash of the first user message (the task prompt), normalized. */
  prompt: string;
  /** `ok` of every tool_result in the history, in order. */
  resultsOk: boolean[];
  /** Tool names the recorded answer called; the replayed request must still offer them. */
  calls: string[];
  /** Hash of every message with tool output included; only compared in strict mode. */
  messages: string;
}

export interface TraceHeader {
  kind: "header";
  version: number;
  model: string;
  recordedAt: string;
  note?: string | undefined;
}

export interface TraceTurn {
  kind: "turn";
  turn: number;
  key: TraceKey;
  events: StreamEvent[];
  /** Set when the real stream threw; replay throws the same message. */
  error?: { message: string; code?: string | undefined } | undefined;
}

export interface TraceFile {
  header: TraceHeader;
  turns: TraceTurn[];
}

/** Variants of a root path as they may appear in tool output (slashes, escaped). */
export function rootVariants(roots: string[]): string[] {
  const out = new Set<string>();
  for (const root of roots) {
    if (!root) continue;
    out.add(root);
    out.add(root.replace(/\\/g, "/"));
    out.add(root.replace(/\//g, "\\"));
    out.add(root.replace(/\\/g, "\\\\"));
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** Replaces roots with <ROOT> and blanks volatile timestamps and durations. */
export function normalizeText(text: string, roots: string[]): string {
  let out = text;
  for (const variant of rootVariants(roots)) out = out.split(variant).join(TRACE_ROOT);
  return out
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, "<TS>")
    .replace(/\b\d+(\.\d+)?\s?ms\b/g, "<DUR>");
}

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function blockText(block: ContentBlock): string {
  switch (block.type) {
    case "text":
      return block.text;
    case "tool_call":
      return `call:${block.name}:${JSON.stringify(block.args)}`;
    case "tool_result":
      return `result:${block.name}:${block.ok}:${
        typeof block.content === "string" ? block.content : JSON.stringify(block.content)
      }`;
    default:
      return block.type;
  }
}

/** Computes the match key of a request, without the part the recorded answer decides. */
export function keyOfRequest(req: NormalizedRequest, roots: string[]): Omit<TraceKey, "calls"> {
  const firstUser = req.messages.find((m) => m.role === "user");
  const firstText = firstUser
    ? firstUser.content
        // The per-turn context block (date, branch, ledger) changes every run: not part of the task.
        .filter((b) => b.type === "text" && !isVolatileContextText(blockText(b)))
        .map(blockText)
        .join("\n")
    : "";
  const resultsOk: boolean[] = [];
  const all: string[] = [];
  for (const message of req.messages) {
    for (const block of message.content) {
      if (block.type === "tool_result") resultsOk.push(block.ok);
      if (block.type === "text" && isVolatileContextText(blockText(block))) continue;
      if (block.type !== "reasoning") all.push(`${message.role}|${blockText(block)}`);
    }
  }
  return {
    prompt: sha(normalizeText(firstText, roots)),
    resultsOk,
    messages: sha(normalizeText(all.join("\n"), roots)),
  };
}

/** Names of the tool calls in a recorded event list. */
export function toolCallsOf(events: StreamEvent[]): string[] {
  return events.flatMap((e) => (e.type === "tool_call.start" ? [e.name] : []));
}

function mapStrings<T>(value: T, fn: (s: string) => string): T {
  if (typeof value === "string") return fn(value) as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapStrings(v, fn);
    return out as T;
  }
  return value;
}

/** Redacts secrets and replaces the workspace root in one string. */
export function sanitizeText(text: string, roots: string[]): string {
  let out = redactSecrets(text);
  for (const variant of rootVariants(roots)) out = out.split(variant).join(TRACE_ROOT);
  return out;
}

/** Redacts secrets and replaces the workspace root, in every string of the event. */
export function sanitizeEvent(event: StreamEvent, roots: string[]): StreamEvent {
  return mapStrings(event, (s) => sanitizeText(s, roots));
}

/** Puts the real root back into a recorded event. */
export function restoreEvent(event: StreamEvent, root: string): StreamEvent {
  return mapStrings(event, (s) => s.split(TRACE_ROOT).join(root));
}

export function serializeTrace(trace: TraceFile): string {
  return `${[trace.header, ...trace.turns].map((l) => JSON.stringify(l)).join("\n")}\n`;
}

export function parseTrace(text: string): TraceFile {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const first = lines[0] ? (JSON.parse(lines[0]) as TraceHeader) : undefined;
  if (first?.kind !== "header") throw new Error("Not a trace file: header line missing.");
  if (first.version !== TRACE_VERSION) {
    throw new Error(`Unsupported trace version ${first.version}; expected ${TRACE_VERSION}.`);
  }
  const turns = lines.slice(1).map((l) => JSON.parse(l) as TraceTurn);
  return { header: first, turns };
}
