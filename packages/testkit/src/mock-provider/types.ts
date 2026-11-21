import type { ModelCaps, NormalizedRequest, StopReason } from "@rylow/ai";

export interface ExpectedToolResult {
  name?: string | undefined;
  ok?: boolean | undefined;
  contains?: string | undefined;
  contentMatches?: string | undefined;
}

export interface ExpectedRequest {
  lastUserMessageContains?: string | undefined;
  lastUser?: { contains?: string | undefined } | undefined;
  toolsOffered?: string[] | undefined;
  lastToolResult?: ExpectedToolResult | undefined;
}

export interface ScriptedToolCall {
  id?: string | undefined;
  name: string;
  args: Record<string, unknown>;
  valid?: boolean | undefined;
  rawJson?: string | undefined;
}

export interface ScriptedResponse {
  text?: string | undefined;
  reasoning?: string | undefined;
  toolCalls?: ScriptedToolCall[] | undefined;
  usage?: { input?: number | undefined; output?: number | undefined } | undefined;
  stopReason?: StopReason | undefined;
}

export interface ScriptedTurn {
  expect?: ExpectedRequest | undefined;
  respond?: ScriptedResponse | ScriptedResponse[] | undefined;
}

export type FaultKind =
  | "http429"
  | "http500"
  | "http401"
  | "http400"
  | "contextOverflow"
  | "disconnectMidStream"
  | "malformedToolArgs"
  | "emptyResponse";

export interface ScriptedFault {
  atTurn?: number | undefined;
  at?: number | undefined;
  kind?: FaultKind | undefined;
  error?:
    | {
        status?: number | undefined;
        retryAfterMs?: number | undefined;
        message?: string | undefined;
      }
    | undefined;
  retryAfterMs?: number | undefined;
  afterEvents?: number | undefined;
}

export interface ScriptedScenario {
  id?: string | undefined;
  name?: string | undefined;
  description?: string | undefined;
  fixtureRepo?: string | undefined;
  model?:
    | {
        contextWindow?: number | undefined;
        maxOutput?: number | undefined;
        caps?: Partial<ModelCaps> | undefined;
      }
    | undefined;
  seed?: number | undefined;
  turns?: ScriptedTurn[] | undefined;
  steps?: ScriptedTurn[] | undefined;
  faults?: ScriptedFault[] | undefined;
  usage?: { perTurn?: { input: number; output: number } | undefined } | undefined;
}

export interface MockProviderOptions {
  seed?: number | undefined;
  onTurn?: ((turnIndex: number, req: NormalizedRequest) => void) | undefined;
}
