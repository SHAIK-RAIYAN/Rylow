import type { MDXComponents } from "mdx/types";
import Link from "next/link";
import { type ComponentPropsWithoutRef, isValidElement, type ReactElement, type ReactNode } from "react";
import { CodeBlock } from "@/components/docs/code-block";
import { Shot } from "@/components/docs/shot";
import { slugify } from "@/data/docs";

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

/** h2 ids come from the same slugify() as the docs registry, so the TOC always matches. */
function H2({ children }: { children?: ReactNode }) {
  const id = slugify(textOf(children));
  return (
    <h2 id={id}>
      {children}
      <a href={`#${id}`} className="heading-anchor" aria-label="Link to this section">
        #
      </a>
    </h2>
  );
}

function A({ href = "", children, ...rest }: ComponentPropsWithoutRef<"a">) {
  if (href.startsWith("/") || href.startsWith("#")) {
    return (
      <Link href={href} {...rest}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" {...rest}>
      {children}
    </a>
  );
}

function Table(props: ComponentPropsWithoutRef<"table">) {
  return (
    <div className="docs-scroll my-6 overflow-x-auto">
      <table {...props} />
    </div>
  );
}

/** Keys as small caps-free chips: <Kbd>Ctrl</Kbd> <Kbd>R</Kbd>. */
function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-grid min-w-[1.6em] place-items-center rounded-[5px] border border-line-strong px-1.5 font-mono text-[0.8em] leading-[1.6] text-ink">
      {children}
    </kbd>
  );
}

/** A plain aside: hairline on the left, no icon, no colour badge. */
function Note({ children }: { children: ReactNode }) {
  return <div className="my-6 border-l-2 border-line-strong pl-4 text-[15px] text-ink-2 [&>p]:m-0">{children}</div>;
}

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    h2: H2,
    a: A,
    pre: CodeBlock,
    table: Table,
    Shot,
    Kbd,
    Note,
    ...components,
  };
}
