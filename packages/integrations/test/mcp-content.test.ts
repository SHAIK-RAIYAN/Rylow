import { describe, expect, it } from "vitest";
import { parseMcpContent } from "../src/mcp/content.js";

describe("MCP tool-result content parsing (P09-T02)", () => {
  it("reads the nested resource shape {resource:{uri,text}}", () => {
    expect(
      parseMcpContent([{ type: "resource", resource: { uri: "file:///a.txt", text: "hello" } }]),
    ).toEqual([{ type: "resource", uri: "file:///a.txt", text: "hello" }]);
  });

  it("still accepts the flat legacy resource shape", () => {
    expect(parseMcpContent([{ type: "resource", uri: "file:///b", text: "x" }])).toEqual([
      { type: "resource", uri: "file:///b", text: "x" },
    ]);
  });

  it("turns a blob resource into a placeholder without the payload", () => {
    const [item] = parseMcpContent([
      { type: "resource", resource: { uri: "u", blob: "QUJD", mimeType: "image/png" } },
    ]);
    expect(item?.text).toContain("Binary resource (image/png)");
    expect(item?.text).not.toContain("QUJD");
  });

  it("maps resource_link and audio to text lines and drops unknown types", () => {
    const out = parseMcpContent([
      { type: "resource_link", uri: "https://x/y", name: "doc" },
      { type: "audio", mimeType: "audio/wav", data: "AAAA" },
      { type: "mystery" },
    ]);
    expect(out).toEqual([
      { type: "text", text: "[Resource link: doc https://x/y]" },
      { type: "text", text: "[Audio: audio/wav]" },
    ]);
  });
});
