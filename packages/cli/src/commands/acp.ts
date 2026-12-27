import process from "node:process";
import type { Readable, Writable } from "node:stream";
import { AcpAgentServer } from "@rylow/integrations";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";
import { createAcpTurnRunner } from "./acp-runner.js";

/**
 * Runs the Rylow agent in ACP (Agent Client Protocol v1) mode over stdio.
 * Normative reference: docs/blueprint/integrations/ACP_AND_LSP.md Part A
 */
export async function runAcpCommand(_args: ParsedArgs, io?: CliIO): Promise<number> {
  const stdin = (io?.stdin ?? process.stdin) as Readable;
  const stdout = (io?.stdout ?? process.stdout) as Writable;

  const runner = createAcpTurnRunner();
  const server = new AcpAgentServer(stdin, stdout, { turnRunner: runner.run });

  return new Promise<number>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      server.close();
      void runner.dispose().finally(() => resolve(0));
    };
    stdin.on("close", finish);
    stdin.on("end", finish);
  });
}
