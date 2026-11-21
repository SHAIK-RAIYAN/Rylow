import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { getSettingsJsonSchema } from "../packages/protocol/dist/settings.js";

const rootDir = process.cwd();
const schemasDir = path.join(rootDir, "schemas");
fs.mkdirSync(schemasDir, { recursive: true });

const schema = getSettingsJsonSchema();
const outputPath = path.join(schemasDir, "settings.schema.json");
fs.writeFileSync(outputPath, `${JSON.stringify(schema, null, 2)}\n`, "utf-8");

console.log(`✓ Generated JSON Schema at ${outputPath}`);
