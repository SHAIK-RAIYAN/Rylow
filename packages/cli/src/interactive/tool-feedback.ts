/**
 * Produces clean, concise human-readable descriptions of tool actions for the terminal UI.
 * Prevents dumping large, noisy argument blobs or multiline text onto the terminal.
 */
export function getToolActionDescription(name: string, args: Record<string, unknown> = {}): string {
  switch (name) {
    case "read_file":
      return `Reading ${String(args.path ?? "")}`;

    case "read_many": {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      if (paths.length === 1) return `Reading ${paths[0]}`;
      if (paths.length <= 3) return `Reading ${paths.join(", ")}`;
      return `Reading ${paths.length} files`;
    }

    case "list_dir":
      return `Listing directory ${String(args.path ?? ".")}`;

    case "glob":
      return `Searching files '${String(args.pattern ?? "*")}'`;

    case "grep":
      return `Searching code for '${String(args.pattern ?? "")}'`;

    case "write_file":
      return `Writing ${String(args.path ?? "")}`;

    case "edit_file":
      return `Editing ${String(args.path ?? "")}`;

    case "apply_patch":
      return "Applying patch";

    case "move_path":
      return `Moving ${String(args.from ?? "")} → ${String(args.to ?? "")}`;

    case "delete_path":
      return `Deleting ${String(args.path ?? "")}`;

    case "shell": {
      const cmd = String(args.command ?? "");
      const cleanCmd = cmd.length > 45 ? `${cmd.slice(0, 42)}...` : cmd;
      return `Running '${cleanCmd}'`;
    }

    case "run_check":
      return `Running verification: ${String(args.kind ?? "check")}`;

    case "git_status":
      return "Checking git status";

    case "git_diff":
      return "Checking git diff";

    case "git_log":
      return "Reading git log";

    case "batch": {
      const count = Array.isArray(args.calls) ? args.calls.length : "";
      return `Executing batch${count ? ` (${count} calls)` : ""}`;
    }

    case "todo_write":
      return "Updating task ledger";

    default:
      return `${name}`;
  }
}

/**
 * Extracts a concise, human-readable summary of tool results (line count, byte size, exit code).
 */
export function getToolResultSummary(name: string, data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;

  switch (name) {
    case "read_file": {
      if (typeof d.content === "string") {
        const lines = d.content.split("\n").length;
        const bytes = Buffer.byteLength(d.content, "utf8");
        const kb = (bytes / 1024).toFixed(1);
        return `(${lines} ${lines === 1 ? "line" : "lines"}, ${kb} KB)`;
      }
      return undefined;
    }

    case "read_many": {
      if (Array.isArray(d.files)) {
        return `(${d.files.length} files read)`;
      }
      return undefined;
    }

    case "list_dir": {
      if (Array.isArray(d.entries)) {
        return `(${d.entries.length} entries)`;
      }
      return undefined;
    }

    case "glob": {
      if (Array.isArray(d.matches)) {
        return `(${d.matches.length} matches)`;
      }
      return undefined;
    }

    case "grep": {
      if (Array.isArray(d.matches)) {
        return `(${d.matches.length} occurrences)`;
      }
      return undefined;
    }

    case "write_file": {
      if (typeof d.lines === "number") {
        return `(${d.lines} lines written)`;
      }
      return "(written)";
    }

    case "edit_file": {
      const count =
        typeof d.applied === "number"
          ? d.applied
          : typeof d.replacements === "number"
            ? d.replacements
            : undefined;
      if (count !== undefined) {
        return `(${count} ${count === 1 ? "replacement" : "replacements"})`;
      }
      return "(updated)";
    }

    case "apply_patch": {
      if (Array.isArray(d.modifiedFiles)) {
        return `(${d.modifiedFiles.length} files patched)`;
      }
      return "(patch applied)";
    }

    case "shell": {
      if (d.exitCode !== undefined) {
        return `(exit code ${d.exitCode})`;
      }
      return undefined;
    }

    case "run_check": {
      if (typeof d.status === "string") {
        return `(${d.status})`;
      }
      return undefined;
    }

    default:
      return undefined;
  }
}
