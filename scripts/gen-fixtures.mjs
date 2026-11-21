import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const rootDir = process.cwd();
const fixtureRepoDir = path.join(rootDir, "packages/testkit/fixtures/repos/ts-small");
fs.mkdirSync(path.join(fixtureRepoDir, "src"), { recursive: true });
fs.mkdirSync(path.join(fixtureRepoDir, "test"), { recursive: true });

// 1. package.json
fs.writeFileSync(
  path.join(fixtureRepoDir, "package.json"),
  `${JSON.stringify(
    {
      name: "ts-small",
      version: "1.0.0",
      private: true,
      type: "module",
      scripts: {
        test: "node --test",
      },
    },
    null,
    2,
  )}\n`,
  "utf-8",
);

// 2. tsconfig.json
fs.writeFileSync(
  path.join(fixtureRepoDir, "tsconfig.json"),
  `${JSON.stringify(
    {
      compilerOptions: {
        target: "ES2023",
        module: "NodeNext",
        moduleResolution: "NodeNext",
      },
    },
    null,
    2,
  )}\n`,
  "utf-8",
);

// 3. src/math.ts (deliberate bug for edit/verify testing)
fs.writeFileSync(
  path.join(fixtureRepoDir, "src/math.ts"),
  `export function add(a: number, b: number): number {
  // Intentional bug for agent testing: should be a + b
  return a - b;
}

export function multiply(a: number, b: number): number {
  return a * b;
}
`,
  "utf-8",
);

// 4. src/util.ts
fs.writeFileSync(
  path.join(fixtureRepoDir, "src/util.ts"),
  `export function formatResult(val: number): string {
  return \`Result: \${val}\`;
}
`,
  "utf-8",
);

// 5. test/math.test.ts
fs.writeFileSync(
  path.join(fixtureRepoDir, "test/math.test.ts"),
  `import test from "node:test";
import assert from "node:assert";
import { add, multiply } from "../src/math.js";

test("add function", () => {
  assert.strictEqual(add(2, 3), 5);
});

test("multiply function", () => {
  assert.strictEqual(multiply(2, 3), 6);
});
`,
  "utf-8",
);

// 6. README.md
fs.writeFileSync(
  path.join(fixtureRepoDir, "README.md"),
  `# ts-small Fixture

Synthetic fixture repo for edit-and-verify loops.
Contains a deliberate bug in \`src/math.ts\` (\`add(a, b)\` returns \`a - b\`).
`,
  "utf-8",
);

console.log(`✓ Synthetic fixture ts-small generated at ${fixtureRepoDir}`);
