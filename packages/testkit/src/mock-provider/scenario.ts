import fs from "node:fs";
import YAML from "yaml";
import type { ScriptedScenario } from "./types.js";

/**
 * Parses a scripted scenario from YAML or JSON string
 */
export function parseScenario(content: string): ScriptedScenario {
  const parsed = YAML.parse(content) as ScriptedScenario;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid scenario: root must be an object");
  }
  return parsed;
}

/**
 * Loads a scripted scenario from a YAML or JSON file
 */
export function loadScenario(filePath: string): ScriptedScenario {
  const content = fs.readFileSync(filePath, "utf-8");
  return parseScenario(content);
}
