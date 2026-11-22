import process from "node:process";
import type { Readable, Writable } from "node:stream";
import { AcpAgentServer } from "@rylow/integrations";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

/**
 * Runs the Rylow agent in ACP (Agent Client Protocol v1) mode over stdio.
 * Normative reference: docs/blueprint/integrations/ACP_AND_LSP.md Part A
 */
export async function runAcpCommand(_args: ParsedArgs, io?: CliIO): Promise<number> {
  const stdin = (io?.stdin ?? process.stdin) as Readable;
  const stdout = (io?.stdout ?? process.stdout) as Writable;

  const server = new AcpAgentServer(stdin, stdout);

  return new Promise<number>((resolve) => {
    stdin.on("close", () => {
      server.close();
      resolve(0);
    });

    stdin.on("end", () => {
      server.close();
      resolve(0);
    });
  });
}
