import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  LspClient,
  LspFramer,
  LspManager,
  type LspMessage,
  pathToFileUri,
} from "../src/lsp/index.js";

describe("LSP Stream Framing (LspFramer)", () => {
  it("encodes and decodes messages with Content-Length framing", async () => {
    const input = new PassThrough();
    const output = new PassThrough();

    const received: LspMessage[] = [];
    const framer = new LspFramer(input, output, (msg) => {
      received.push(msg);
    });

    const msg1: LspMessage = { jsonrpc: "2.0", id: 1, method: "test", params: { a: 1 } };
    const msg2: LspMessage = { jsonrpc: "2.0", method: "notify", params: { b: 2 } };

    // Write through framer to output stream
    framer.write(msg1);
    framer.write(msg2);

    // Feed output into input (simulating server -> client stream)
    const chunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => chunks.push(chunk));

    await new Promise((resolve) => setTimeout(resolve, 20));

    // Split chunks arbitrarily to test buffering
    const fullBuffer = Buffer.concat(chunks);
    const half = Math.floor(fullBuffer.length / 2);

    input.write(fullBuffer.slice(0, half));
    await new Promise((resolve) => setTimeout(resolve, 10));
    input.write(fullBuffer.slice(half));

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(received.length).toBe(2);
    expect(received[0]?.id).toBe(1);
    expect(received[0]?.method).toBe("test");
    expect(received[1]?.method).toBe("notify");

    framer.close();
  });
});

describe("LspClient & Mock Language Server", () => {
  function setupMockLsp() {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    // Server side framer
    const serverFramer = new LspFramer(clientToServer, serverToClient, (msg) => {
      // Respond to requests
      if (msg.method === "initialize") {
        serverFramer.write({
          jsonrpc: "2.0",
          id: msg.id,
          result: { capabilities: { documentSymbolProvider: true } },
        });
      } else if (msg.method === "textDocument/documentSymbol") {
        serverFramer.write({
          jsonrpc: "2.0",
          id: msg.id,
          result: [
            {
              name: "UserService",
              kind: 5, // Class
              range: { start: { line: 0, character: 0 }, end: { line: 20, character: 1 } },
              selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 17 } },
              children: [
                {
                  name: "getUser",
                  kind: 6, // Method
                  range: { start: { line: 5, character: 2 }, end: { line: 10, character: 3 } },
                  selectionRange: {
                    start: { line: 5, character: 2 },
                    end: { line: 5, character: 9 },
                  },
                },
              ],
            },
          ],
        });
      } else if (msg.method === "textDocument/definition") {
        serverFramer.write({
          jsonrpc: "2.0",
          id: msg.id,
          result: [
            {
              uri: pathToFileUri("src/models/user.ts"),
              range: { start: { line: 12, character: 4 }, end: { line: 12, character: 8 } },
            },
          ],
        });
      } else if (msg.method === "textDocument/references") {
        serverFramer.write({
          jsonrpc: "2.0",
          id: msg.id,
          result: [
            {
              uri: pathToFileUri("src/routes/user.ts"),
              range: { start: { line: 30, character: 10 }, end: { line: 30, character: 17 } },
            },
          ],
        });
      } else if (msg.method === "workspace/symbol") {
        serverFramer.write({
          jsonrpc: "2.0",
          id: msg.id,
          result: [
            {
              name: "UserModel",
              kind: 5,
              location: {
                uri: pathToFileUri("src/models/user.ts"),
                range: { start: { line: 2, character: 0 }, end: { line: 2, character: 9 } },
              },
            },
          ],
        });
      } else if (msg.method === "shutdown") {
        serverFramer.write({
          jsonrpc: "2.0",
          id: msg.id,
          result: null,
        });
      }
    });

    const client = new LspClient(serverToClient, clientToServer, {
      workspaceRoot: "/test-workspace",
    });

    return { client, serverFramer, clientToServer, serverToClient };
  }

  it("initializes, syncs documents, and handles symbols & definitions", async () => {
    const { client } = setupMockLsp();

    await client.initialize();

    // Document sync
    client.didOpen("src/index.ts", "class UserService {}", "typescript");
    client.didChange("src/index.ts", "class UserService { getUser() {} }");

    // Symbols
    const symbols = await client.documentSymbol("src/index.ts");
    expect(symbols.length).toBe(1);
    expect(symbols[0]?.name).toBe("UserService");
    expect(symbols[0]?.children?.[0]?.name).toBe("getUser");

    // Definition
    const defs = await client.definition("src/index.ts", 1, 5);
    expect(defs.length).toBe(1);
    expect(defs[0]?.range.start.line).toBe(12);

    // References
    const refs = await client.references("src/index.ts", 1, 5);
    expect(refs.length).toBe(1);

    // Workspace symbol
    const wsSyms = await client.workspaceSymbol("User");
    expect(wsSyms.length).toBe(1);
    expect(wsSyms[0]?.name).toBe("UserModel");

    await client.shutdown();
  });

  it("publishes diagnostics and waits for diagnostics after edit", async () => {
    const { client, serverFramer } = setupMockLsp();
    await client.initialize();

    const filePath = "src/routes/users.ts";
    const fileUri = pathToFileUri(filePath);

    // Simulate diagnostic arriving after edit
    setTimeout(() => {
      serverFramer.write({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri: fileUri,
          diagnostics: [
            {
              range: { start: { line: 41, character: 6 }, end: { line: 41, character: 11 } },
              severity: 1, // Error
              code: "TS2339",
              message: "Property 'parse' does not exist on type 'User'",
            },
          ],
        },
      });
    }, 20);

    const diags = await client.waitForDiagnostics(filePath, 500);
    expect(diags.length).toBe(1);
    expect(diags[0]?.code).toBe("TS2339");
    expect(diags[0]?.severity).toBe(1);

    await client.shutdown();
  });
});

describe("LspManager & Diagnostics Formatting", () => {
  it("formats diagnostics after edit with compact summary", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    const serverFramer = new LspFramer(clientToServer, serverToClient, (msg) => {
      if (msg.method === "initialize") {
        serverFramer.write({ jsonrpc: "2.0", id: msg.id, result: {} });
      }
    });

    const client = new LspClient(serverToClient, clientToServer, {
      workspaceRoot: "/workspace",
    });

    const manager = new LspManager({
      workspaceRoot: "/workspace",
    });
    manager.registerClient("typescript", client);
    await client.initialize();

    const testFile = "/workspace/src/app.ts";
    const testUri = pathToFileUri(testFile);

    // Emit diagnostic
    serverFramer.write({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri: testUri,
        diagnostics: [
          {
            range: { start: { line: 9, character: 4 }, end: { line: 9, character: 10 } },
            severity: 1,
            code: "TS2304",
            message: "Cannot find name 'foo'",
          },
          {
            range: { start: { line: 15, character: 2 }, end: { line: 15, character: 8 } },
            severity: 2,
            code: "TS6133",
            message: "'bar' is declared but never read",
          },
        ],
      },
    });

    await new Promise((r) => setTimeout(r, 20));

    const report = await manager.formatDiagnosticsAfterEdit([testFile], 100);
    expect(report).not.toBeNull();
    expect(report).toContain("diagnostics (typescript):");
    expect(report).toContain("error TS2304 Cannot find name 'foo'");
    expect(report).toContain("warning TS6133 'bar' is declared but never read");

    await manager.shutdownAll();
  });

  it("creates tool registrations with R0 risk", () => {
    const manager = new LspManager({ workspaceRoot: "/workspace" });
    const tools = manager.createTools();

    expect(tools.lsp_symbols.contract.risk).toBe("R0");
    expect(tools.lsp_symbols.contract.concurrencySafe).toBe(true);

    expect(tools.lsp_definition.contract.risk).toBe("R0");
    expect(tools.lsp_definition.contract.concurrencySafe).toBe(true);

    expect(tools.lsp_references.contract.risk).toBe("R0");
    expect(tools.lsp_references.contract.concurrencySafe).toBe(true);

    expect(tools.lsp_workspace_symbols.contract.risk).toBe("R0");
    expect(tools.lsp_workspace_symbols.contract.concurrencySafe).toBe(true);
  });
});
