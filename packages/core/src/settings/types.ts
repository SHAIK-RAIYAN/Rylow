import type { Settings } from "@rylow/protocol";

export type SettingsScope =
  | "defaults"
  | "user"
  | "project"
  | "local"
  | "session"
  | "env"
  | "flags"
  | "managed";

export interface SettingsOrigin {
  scope: SettingsScope;
  file?: string | undefined;
  keyPath: string;
}

export interface ResolvedSettings {
  settings: Settings;
  origins: Map<string, SettingsOrigin>;
  warnings: string[];
}

export interface LoadSettingsOptions {
  workspaceRoot?: string | undefined;
  homeDir?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  flags?: Record<string, unknown> | undefined;
  sessionOverrides?: Partial<Settings> | undefined;
  managedPath?: string | undefined;
  trusted?: boolean | undefined;
  onWarning?: ((warning: string) => void) | undefined;
}
