import process from "node:process";

/**
 * Hides only Node's "SQLite is an experimental feature" notice (the recall
 * index uses node:sqlite); every other process warning still prints.
 */
export function installSqliteWarningFilter(): void {
  // --no-warnings / NODE_NO_WARNINGS=1: Node would print nothing, so neither do we.
  const silenced =
    process.env.NODE_NO_WARNINGS === "1" || process.execArgv.includes("--no-warnings");
  process.removeAllListeners("warning");
  if (silenced) {
    process.on("warning", () => undefined);
    return;
  }
  process.on("warning", (warning: Error) => {
    if (warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message)) return;
    process.stderr.write(`(node:${process.pid}) ${warning.name}: ${warning.message}\n`);
  });
}
