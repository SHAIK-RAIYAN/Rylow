import { readFile } from "node:fs/promises";
import path from "node:path";
import { COMMAND_GROUPS, KEYS } from "@/data/commands";
import { DOCS, docHref } from "@/data/docs";
import { installCommands, site } from "@/lib/site";

// llms.txt (https://llmstxt.org): what Rylow is, in plain Markdown, for AI assistants and
// answer engines. Built from the same registry and MDX files as the docs, so it never drifts.

const commandsMd = () =>
  COMMAND_GROUPS.map(
    (g) =>
      `## ${g.title}\n\n| Command | What it does |\n| --- | --- |\n${g.commands
        .map((c) => `| \`${c.cmd}${c.args ? ` ${c.args}` : ""}\` | ${c.what}${c.alias ? ` (also \`${c.alias}\`)` : ""} |`)
        .join("\n")}`,
  ).join("\n\n");

const keysMd = (when: "prompt" | "working") =>
  `| Keys | What they do |\n| --- | --- |\n${KEYS.filter((k) => k.when === when)
    .map((k) => `| ${k.keys.join(" ")} | ${k.what} |`)
    .join("\n")}`;

/** MDX to plain Markdown: drop imports and screens, unwrap the small inline components. */
function plain(mdx: string) {
  return mdx
    .replace(/^import .*$/gm, "")
    .replace(/<Shot[^>]*\/>/g, "")
    .replace(/<CommandTable \/>/g, commandsMd())
    .replace(/<KeyTable when="(prompt|working)" \/>/g, (_, w) => keysMd(w))
    .replace(/<Kbd>(.*?)<\/Kbd>/g, "$1")
    .replace(/<\/?Note>/g, "")
    .replace(/\]\(\/docs\//g, `](${site.url}/docs/`)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const intro = () => `# Rylow

> ${site.description}

- Install: \`${installCommands[0].command}\` (Node.js ${site.node} or newer), or try it with \`npx @rylow-ai/cli\`
- Then run \`rylow\` in a project folder, pick a model, and ask in plain words.
- Open source (${site.license}): ${site.repo}
- npm: ${site.npm}
- No Rylow account and no usage data collected. Free cloud models (with a free provider key), local models (Ollama, LM Studio, llama.cpp, vLLM) or your own key for OpenAI, Anthropic, Google and more.
- Status: alpha.`;

export function llmsIndex() {
  const docs = DOCS.map((d) => `- [${d.title}](${site.url}${docHref(d.slug)}): ${d.summary}`).join("\n");
  return `${intro()}\n\n## Docs\n\n${docs}\n\n## Optional\n\n- [Full docs in one file](${site.url}/llms-full.txt)\n- [About](${site.url}/about/)\n`;
}

export async function llmsFull() {
  const pages = await Promise.all(
    DOCS.map(async (d) => {
      const mdx = await readFile(path.join(process.cwd(), "src/content/docs", `${d.slug}.mdx`), "utf8");
      return `# ${d.title}\n\n${d.summary}\n\nSource: ${site.url}${docHref(d.slug)}\n\n${plain(mdx).replace(/^## /gm, "### ")}`;
    }),
  );
  return `${intro()}\n\n${pages.join("\n\n---\n\n")}\n`;
}
