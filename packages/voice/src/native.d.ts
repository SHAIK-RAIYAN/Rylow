/** Directory the native speech modules are installed into on demand. */
export function runtimeDir(env?: NodeJS.ProcessEnv, home?: string): string;
/** Resolves a native module from the runtime directory, then the normal lookup. */
export function resolveNative(name: string): string | undefined;
/** Loads a native module from the runtime directory, then the normal lookup. */
export function loadNative<T = unknown>(name: string): T;
