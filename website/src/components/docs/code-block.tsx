"use client";

import { isValidElement, type ReactElement, type ReactNode } from "react";
import { CopyButton } from "@/components/install/copy-button";

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

// A small shell colourer, enough for the docs' commands: comments muted, flags in violet,
// quoted strings in teal, the program name full ink, everything else secondary ink.
function Shell({ line }: { line: string }) {
  const hash = line.search(/(^|\s)#/);
  const code = hash >= 0 ? line.slice(0, hash) : line;
  const comment = hash >= 0 ? line.slice(hash) : "";
  const parts = code.split(/("[^"]*"|'[^']*'|\s+)/).filter((p) => p !== "");
  let first = true;
  return (
    <>
      {parts.map((p, i) => {
        if (/^\s+$/.test(p)) return p;
        let cls = "text-ink-2";
        if (first) {
          cls = "text-ink";
          first = false;
        } else if (/^["']/.test(p)) cls = "text-teal";
        else if (/^-{1,2}[\w-]/.test(p)) cls = "text-violet";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens of one static line
          <span key={i} className={cls}>
            {p}
          </span>
        );
      })}
      {comment && <span className="text-ink-3">{comment}</span>}
    </>
  );
}

/** MDX `pre`: a code block with a copy button. Shell blocks get light colouring. */
export function CodeBlock({ children }: { children?: ReactNode }) {
  const code = isValidElement(children) ? (children as ReactElement<{ className?: string; children?: ReactNode }>) : null;
  const lang = code?.props.className?.replace("language-", "") ?? "";
  const text = textOf(children).replace(/\n$/, "");
  const shell = lang === "bash" || lang === "sh" || lang === "shell";
  return (
    <div className="docs-code group relative my-6">
      <pre className="docs-scroll overflow-x-auto rounded-xl bg-bg-sunken px-4 py-3.5 font-mono text-[13.5px] leading-[1.7] shadow-[0_0_0_1px_var(--line)]">
        <code>
          {shell
            ? text.split("\n").map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines of one static block
                <span key={i} className="block">
                  <Shell line={line} />
                </span>
              ))
            : <span className="text-ink-2">{text}</span>}
        </code>
      </pre>
      <div className="absolute top-2 right-2 opacity-100 transition-opacity duration-150 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
        <CopyButton text={text} label="Copy code" />
      </div>
    </div>
  );
}
