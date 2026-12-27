/**
 * Environment variables the model must never set for a child process. Each one can make an
 * otherwise harmless command load or run arbitrary code (preload libraries, startup scripts,
 * git hooks and pagers, alternate PATH, proxies and CA bundles that redirect traffic).
 * Comparison is case-insensitive, because Windows env names are.
 */
const FORBIDDEN_ENV_EXACT: ReadonlySet<string> = new Set([
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "SYSTEMROOT",
  "WINDIR",
  "PSMODULEPATH",
  "SHELL",
  "ENV",
  "BASH_ENV",
  "IFS",
  "CDPATH",
  "GLOBIGNORE",
  "SHELLOPTS",
  "BASHOPTS",
  "PROMPT_COMMAND",
  "PS1",
  "PS4",
  "ZDOTDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CONFIG_DIRS",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_REPL_EXTERNAL_MODULE",
  "NODE_ENV_FILE",
  "BUN_OPTIONS",
  "DENO_DIR",
  "PERL5OPT",
  "PERL5LIB",
  "PERLLIB",
  "RUBYOPT",
  "RUBYLIB",
  "JAVA_TOOL_OPTIONS",
  "_JAVA_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "CLASSPATH",
  "GOFLAGS",
  "GOPROXY",
  "GOROOT",
  "RUSTFLAGS",
  "RUSTC_WRAPPER",
  "RUSTC_WORKSPACE_WRAPPER",
  "EDITOR",
  "VISUAL",
  "PAGER",
  "MANPAGER",
  "BROWSER",
  "LESSOPEN",
  "LESSCLOSE",
  "SSH_ASKPASS",
  "SUDO_ASKPASS",
  "GCONV_PATH",
  "LOCPATH",
  "NLSPATH",
  "HOSTALIASES",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "PIP_INDEX_URL",
  "PIP_EXTRA_INDEX_URL",
  "TERMINFO",
  "TERMINFO_DIRS",
  "TMPDIR",
  "TEMP",
  "TMP",
]);

const FORBIDDEN_ENV_PREFIXES: readonly string[] = [
  "LD_",
  "DYLD_",
  "GIT_",
  "BASH_FUNC_",
  "NPM_CONFIG_",
  "YARN_",
  "PNPM_",
  "PYTHON",
  "PERL5",
  "RUBY",
  "GEM_",
  "RUSTC",
  "DOTNET_",
  "COR_",
  "CORECLR_",
  "CARGO_",
  "NODE_OPTIONS",
];

/** True when the model may not set this variable for a child process. */
export function isForbiddenEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (FORBIDDEN_ENV_EXACT.has(upper)) return true;
  return FORBIDDEN_ENV_PREFIXES.some((p) => upper.startsWith(p));
}

/** The keys of `env` that are forbidden, in input order. */
export function findForbiddenEnvKeys(env: Record<string, string> | undefined): string[] {
  if (!env) return [];
  return Object.keys(env).filter(isForbiddenEnvKey);
}
