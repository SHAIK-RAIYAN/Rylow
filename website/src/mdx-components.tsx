import type { MDXComponents } from "mdx/types";

// Docs components are registered here in step 9.
export function useMDXComponents(components: MDXComponents): MDXComponents {
  return { ...components };
}
