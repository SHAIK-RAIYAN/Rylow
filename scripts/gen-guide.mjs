// Regenerates the tables in guide/USAGE.md and guide/CONFIG.md from the code.
//   npm run gen:guide             rewrite the generated blocks
//   npm run gen:guide -- --check  exit 1 when a block is out of date (writes nothing)
// Reads the tsc output in .tsbuild, so run `npm run typecheck` first (gen:guide does).
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  extractBlock,
  injectBlock,
  renderCliTable,
  renderSettingsTable,
  renderSlashTable,
} from "./guide-render.mjs";

const root = process.cwd();
const load = (rel) => import(pathToFileURL(path.join(root, ".tsbuild", rel)).href);

const { DEFAULT_SLASH_COMMANDS } = await load("tui/components/autocomplete.js");
const { COMMAND_REGISTRY } = await load("cli/commands/registry.js");
const { DEFAULT_SETTINGS, getSettingsJsonSchema } = await load("protocol/settings.js");

const targets = [
  {
    file: "guide/USAGE.md",
    blocks: {
      "slash-commands": renderSlashTable(DEFAULT_SLASH_COMMANDS),
      "cli-commands": renderCliTable(COMMAND_REGISTRY),
    },
  },
  {
    file: "guide/CONFIG.md",
    blocks: { settings: renderSettingsTable(getSettingsJsonSchema(), DEFAULT_SETTINGS) },
  },
];

const check = process.argv.includes("--check");
let stale = 0;
for (const { file, blocks } of targets) {
  const full = path.join(root, file);
  let text = fs.readFileSync(full, "utf8");
  for (const [name, body] of Object.entries(blocks)) {
    if (extractBlock(text, name) === body) continue;
    stale++;
    if (check) console.error(`out of date: ${file} block "${name}"`);
    else text = injectBlock(text, name, body);
  }
  if (!check) fs.writeFileSync(full, text, "utf8");
}
if (check) {
  if (stale > 0) {
    console.error("Run `npm run gen:guide` and commit the result.");
    process.exit(1);
  }
  console.log("guide tables are up to date");
} else {
  console.log(`guide tables regenerated (${stale} block(s) changed)`);
}
