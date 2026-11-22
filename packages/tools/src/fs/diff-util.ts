/**
 * Utility functions for EOL detection, UTF-8 BOM, and unified diff generation.
 */

export function detectEol(content: string): "\r\n" | "\n" {
  const crlfCount = (content.match(/\r\n/g) || []).length;
  const lfCount = (content.match(/[^\r]\n/g) || []).length;
  return crlfCount > lfCount ? "\r\n" : "\n";
}

export function hasUtf8Bom(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

export function stripUtf8Bom(buf: Buffer): { hasBom: boolean; content: string } {
  if (hasUtf8Bom(buf)) {
    return {
      hasBom: true,
      content: buf.subarray(3).toString("utf8"),
    };
  }
  return {
    hasBom: false,
    content: buf.toString("utf8"),
  };
}

export function applyEol(text: string, eol: "\r\n" | "\n"): string {
  const normalized = text.replace(/\r\n/g, "\n");
  if (eol === "\r\n") {
    return normalized.replace(/\n/g, "\r\n");
  }
  return normalized;
}

/**
 * Checks if a buffer is binary (contains null bytes in the first 8000 bytes).
 */
export function isBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 8000);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function computeDiffStat(
  oldStr: string,
  newStr: string,
): { added: number; removed: number } {
  const oldLines = oldStr.replace(/\r\n/g, "\n").split("\n");
  const newLines = newStr.replace(/\r\n/g, "\n").split("\n");

  const oldSet = new Map<string, number>();
  for (const l of oldLines) {
    oldSet.set(l, (oldSet.get(l) ?? 0) + 1);
  }

  let added = 0;
  for (const l of newLines) {
    const cur = oldSet.get(l) ?? 0;
    if (cur > 0) {
      oldSet.set(l, cur - 1);
    } else {
      added += 1;
    }
  }

  let removed = 0;
  for (const count of oldSet.values()) {
    removed += count;
  }

  return { added, removed };
}

/**
 * Generates a clean unified diff string between oldStr and newStr.
 */
export function generateUnifiedDiff(filePath: string, oldStr: string, newStr: string): string {
  const normOld = oldStr.replace(/\r\n/g, "\n");
  const normNew = newStr.replace(/\r\n/g, "\n");

  if (normOld === normNew) {
    return "";
  }

  const oldLines = normOld ? normOld.split("\n") : [];
  const newLines = normNew ? normNew.split("\n") : [];

  const header = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
  ];

  const body: string[] = [];

  // Simple line diff for summary display
  let i = 0;
  let j = 0;
  while (i < oldLines.length || j < newLines.length) {
    const o = oldLines[i];
    const n = newLines[j];

    if (o === n && o !== undefined) {
      body.push(` ${o}`);
      i += 1;
      j += 1;
    } else {
      if (o !== undefined && (n === undefined || !newLines.slice(j).includes(o))) {
        body.push(`-${o}`);
        i += 1;
      } else if (n !== undefined) {
        body.push(`+${n}`);
        j += 1;
      } else {
        i += 1;
        j += 1;
      }
    }
  }

  return [...header, ...body].join("\n");
}
