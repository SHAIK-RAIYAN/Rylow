import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

/** A tiny RFC 6455 server for tests: handshake, text and binary frames, close. */
export interface WsConn {
  url: string;
  protocols: string[];
  received: Array<{ kind: "text" | "binary"; data: Buffer }>;
  sendText(s: string): void;
  close(code?: number): void;
  destroy(): void;
}

export interface TestServer {
  port: number;
  base: string;
  connections: WsConn[];
  /** Called for each upgraded connection. */
  onConnection: (c: WsConn) => void;
  /** Decide the upgrade: return an HTTP status to reject with, or undefined to accept. */
  rejectUpgrade: (req: http.IncomingMessage) => number | undefined;
  /** Plain HTTP handler (the failure probe). */
  onHttp: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  close(): Promise<void>;
}

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head =
    len < 126
      ? Buffer.from([0x80 | opcode, len])
      : Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff]);
  return Buffer.concat([head, payload]);
}

export async function startWsServer(): Promise<TestServer> {
  const server = http.createServer((req, res) => srv.onHttp(req, res));
  const srv: TestServer = {
    port: 0,
    base: "",
    connections: [],
    onConnection: () => {},
    rejectUpgrade: () => undefined,
    onHttp: (_req, res) => {
      res.writeHead(404).end();
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
  server.on("upgrade", (req, socket: Duplex) => {
    const reject = srv.rejectUpgrade(req);
    if (reject) {
      socket.write(`HTTP/1.1 ${reject} Rejected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    const key = String(req.headers["sec-websocket-key"]);
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        ...(protocols[0] ? [`Sec-WebSocket-Protocol: ${protocols[0]}`] : []),
        "",
        "",
      ].join("\r\n"),
    );
    const conn: WsConn = {
      url: req.url ?? "",
      protocols,
      received: [],
      sendText: (s) => socket.write(frame(1, Buffer.from(s))),
      close: (code = 1000) => {
        const p = Buffer.alloc(2);
        p.writeUInt16BE(code);
        socket.write(frame(8, p));
        socket.end();
      },
      destroy: () => socket.destroy(),
    };
    let buf = Buffer.alloc(0);
    socket.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const opcode = (buf[0] as number) & 0x0f;
        const masked = ((buf[1] as number) & 0x80) !== 0;
        let len = (buf[1] as number) & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(off, off + 4) : undefined;
        const payload = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
        if (mask)
          for (let i = 0; i < payload.length; i++)
            payload[i] = (payload[i] as number) ^ (mask[i % 4] as number);
        buf = buf.subarray(need);
        if (opcode === 1) conn.received.push({ kind: "text", data: payload });
        else if (opcode === 2) conn.received.push({ kind: "binary", data: payload });
        else if (opcode === 8) {
          socket.end();
          return;
        }
      }
    });
    socket.on("error", () => {});
    srv.connections.push(conn);
    srv.onConnection(conn);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  srv.port = (server.address() as AddressInfo).port;
  srv.base = `ws://127.0.0.1:${srv.port}`;
  return srv;
}
