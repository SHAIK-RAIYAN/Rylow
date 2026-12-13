import process from "node:process";

/**
 * Hides only Node's "SQLite is an experimental feature" notice (the recall
 * index uses node:sqlite); every other process warning still prints.
 */
export function installSqliteWarningFilter(): void {
  process.removeAllListeners("warning");
  process.on("warning", (warning: Error) => {
    if (warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message)) return;
    process.stderr.write(`(node:${process.pid}) ${warning.name}: ${warning.message}\n`);
  });
}
