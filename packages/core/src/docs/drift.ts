/**
 * Documentation Drift Detector for Public APIs.
 * Library only: it is tested with sample inputs and is not wired into any script or CI.
 */

export type SignatureKind = "function" | "class" | "interface" | "type" | "const" | "variable";

export interface ExportedSignature {
  name: string;
  kind: SignatureKind;
  signature: string;
  file: string;
  line: number;
}

export type DocDriftKind = "SIGNATURE_MISMATCH" | "MISSING_IN_DOCS" | "OBSOLETE_IN_DOCS";

export interface DocDriftItem {
  kind: DocDriftKind;
  symbol: string;
  sourceFile: string;
  sourceLine?: number | undefined;
  docFile: string;
  expectedSignature?: string | undefined;
  actualSignature?: string | undefined;
  reason: string;
}

export interface DocDriftReport {
  driftDetected: boolean;
  items: DocDriftItem[];
  checkedSymbols: number;
  summary: string;
}

export interface DocDriftOptions {
  sourceFiles: Array<{ path: string; content: string }>;
  docFiles: Array<{ path: string; content: string }>;
  strict?: boolean | undefined; // if true, flags missing docs; if false, only flags signature mismatches and obsolete docs
}

/**
 * Normalizes signature text by removing line breaks, excessive whitespace, and comments.
 */
export function normalizeSignatureText(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "") // remove comments
    .replace(/\s+/g, " ") // collapse whitespaces
    .replace(/;\s*$/, "") // remove trailing semicolon
    .trim();
}

/**
 * Extracts public exported TypeScript signatures from source code.
 */
export function extractExportedSignatures(content: string, filePath: string): ExportedSignature[] {
  const signatures: ExportedSignature[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? "";
    const lineNum = i + 1;

    // 1. Export function
    const fnMatch = line.match(
      /^export\s+(?:async\s+)?function\s+([a-zA-Z0-9_$]+)\s*\((.*?)\)(?:\s*:\s*([^;{]+))?/,
    );
    if (fnMatch?.[1]) {
      const name = fnMatch[1];
      const params = fnMatch[2]?.trim() ?? "";
      const retType = fnMatch[3]?.trim() ?? "void";
      signatures.push({
        name,
        kind: "function",
        signature: normalizeSignatureText(`function ${name}(${params}): ${retType}`),
        file: filePath,
        line: lineNum,
      });
      continue;
    }

    // 2. Export interface
    const interfaceMatch = line.match(
      /^export\s+interface\s+([a-zA-Z0-9_$]+)(?:<.*?>)?\s*(?:extends\s+([^{]+))?/,
    );
    if (interfaceMatch?.[1]) {
      const name = interfaceMatch[1];
      const ext = interfaceMatch[2]?.trim() ? ` extends ${interfaceMatch[2].trim()}` : "";
      signatures.push({
        name,
        kind: "interface",
        signature: normalizeSignatureText(`interface ${name}${ext}`),
        file: filePath,
        line: lineNum,
      });
      continue;
    }

    // 3. Export type
    const typeMatch = line.match(/^export\s+type\s+([a-zA-Z0-9_$]+)(?:<.*?>)?\s*=\s*(.+?);?$/);
    if (typeMatch?.[1]) {
      const name = typeMatch[1];
      const definition = typeMatch[2]?.trim() ?? "";
      signatures.push({
        name,
        kind: "type",
        signature: normalizeSignatureText(`type ${name} = ${definition}`),
        file: filePath,
        line: lineNum,
      });
      continue;
    }

    // 4. Export class
    const classMatch = line.match(
      /^export\s+(?:abstract\s+)?class\s+([a-zA-Z0-9_$]+)(?:<.*?>)?\s*(?:extends\s+([^{]+))?/,
    );
    if (classMatch?.[1]) {
      const name = classMatch[1];
      const ext = classMatch[2]?.trim() ? ` extends ${classMatch[2].trim()}` : "";
      signatures.push({
        name,
        kind: "class",
        signature: normalizeSignatureText(`class ${name}${ext}`),
        file: filePath,
        line: lineNum,
      });
      continue;
    }

    // 5. Export const / let
    const constMatch = line.match(
      /^export\s+(?:const|let)\s+([a-zA-Z0-9_$]+)(?:\s*:\s*([^=;]+))?\s*=/,
    );
    if (constMatch?.[1]) {
      const name = constMatch[1];
      const typeAnno = constMatch[2]?.trim() ? `: ${constMatch[2].trim()}` : "";
      signatures.push({
        name,
        kind: "const",
        signature: normalizeSignatureText(`const ${name}${typeAnno}`),
        file: filePath,
        line: lineNum,
      });
    }
  }

  return signatures;
}

/**
 * Extracts documented API signatures from Markdown documents.
 * Scans code blocks and backtick declarations.
 */
export function extractDocumentedSignatures(
  docContent: string,
  docPath: string,
): Map<string, { signature: string; docFile: string; line: number }> {
  const map = new Map<string, { signature: string; docFile: string; line: number }>();
  const lines = docContent.split(/\r?\n/);

  let inTsBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const line = rawLine.trim();
    const lineNum = i + 1;

    if (line.startsWith("```ts") || line.startsWith("```typescript")) {
      inTsBlock = true;
      continue;
    }
    if (line.startsWith("```") && inTsBlock) {
      inTsBlock = false;
      continue;
    }

    if (inTsBlock || line.includes("`")) {
      // Look for function signatures
      const fnMatch = line.match(
        /(?:function\s+|export\s+function\s+)([a-zA-Z0-9_$]+)\s*\((.*?)\)(?:\s*:\s*([^;`{]+))?/,
      );
      if (fnMatch?.[1]) {
        const name = fnMatch[1];
        const params = fnMatch[2]?.trim() ?? "";
        const retType = fnMatch[3]?.trim() ?? "void";
        map.set(name, {
          signature: normalizeSignatureText(`function ${name}(${params}): ${retType}`),
          docFile: docPath,
          line: lineNum,
        });
        continue;
      }

      // Look for interface or type
      const ifMatch = line.match(/(?:interface|type)\s+([a-zA-Z0-9_$]+)(?:<.*?>)?/);
      if (ifMatch?.[1]) {
        const name = ifMatch[1];
        map.set(name, {
          signature: normalizeSignatureText(line.replace(/[`*]/g, "")),
          docFile: docPath,
          line: lineNum,
        });
      }
    }
  }

  return map;
}

/**
 * Checks documentation drift by comparing exported public signatures with documented signatures.
 */
export function checkDocDrift(options: DocDriftOptions): DocDriftReport {
  const codeSignatures: ExportedSignature[] = [];
  for (const src of options.sourceFiles) {
    codeSignatures.push(...extractExportedSignatures(src.content, src.path));
  }

  const docSignatures = new Map<string, { signature: string; docFile: string; line: number }>();
  for (const doc of options.docFiles) {
    const extracted = extractDocumentedSignatures(doc.content, doc.path);
    for (const [k, v] of extracted) {
      docSignatures.set(k, v);
    }
  }

  const items: DocDriftItem[] = [];
  const codeMap = new Map(codeSignatures.map((s) => [s.name, s]));

  // 1. Check for signature mismatches or missing docs for exported code symbols
  for (const sig of codeSignatures) {
    const doc = docSignatures.get(sig.name);
    if (!doc) {
      if (options.strict) {
        items.push({
          kind: "MISSING_IN_DOCS",
          symbol: sig.name,
          sourceFile: sig.file,
          sourceLine: sig.line,
          docFile: options.docFiles[0]?.path ?? "docs",
          actualSignature: sig.signature,
          reason: `Public export '${sig.name}' is not documented in any documentation file.`,
        });
      }
      continue;
    }

    // If documented, check for parameter or return type mismatch
    if (sig.kind === "function" && doc.signature.startsWith("function")) {
      const normCode = normalizeSignatureText(sig.signature);
      const normDoc = normalizeSignatureText(doc.signature);

      if (normCode !== normDoc) {
        items.push({
          kind: "SIGNATURE_MISMATCH",
          symbol: sig.name,
          sourceFile: sig.file,
          sourceLine: sig.line,
          docFile: doc.docFile,
          expectedSignature: normDoc,
          actualSignature: normCode,
          reason: `Signature drift for '${sig.name}': doc specifies '${normDoc}' but code exports '${normCode}'.`,
        });
      }
    }
  }

  // 2. Check for obsolete symbols in docs that no longer exist in code
  for (const [docSymbol, docInfo] of docSignatures.entries()) {
    if (!codeMap.has(docSymbol) && docInfo.signature.startsWith("function")) {
      items.push({
        kind: "OBSOLETE_IN_DOCS",
        symbol: docSymbol,
        sourceFile: options.sourceFiles[0]?.path ?? "src",
        docFile: docInfo.docFile,
        expectedSignature: docInfo.signature,
        reason: `Documented function '${docSymbol}' is no longer exported in code.`,
      });
    }
  }

  const driftDetected = items.length > 0;
  const summary = driftDetected
    ? `Documentation drift detected: ${items.length} discrepancy item(s) found across ${codeSignatures.length} public symbols.`
    : `Documentation is in sync: all ${codeSignatures.length} public symbols match documented signatures.`;

  return {
    driftDetected,
    items,
    checkedSymbols: codeSignatures.length,
    summary,
  };
}
