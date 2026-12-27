/**
 * Tiny SWE-style tasks: a repo with a failing check and a known fix.
 *
 * Every task carries an "oracle": the tool calls a good agent would make. The oracle drives
 * the real agent loop with real tools to record the golden traces CI replays, and it is the
 * `mock/oracle` model. A real model gets only `prompt`; success is always decided by
 * running `verify` on the final repo, never by what the agent says.
 */

export interface OracleCall {
  name: string;
  args: Record<string, unknown>;
}

export interface OracleStep {
  text?: string | undefined;
  calls?: OracleCall[] | undefined;
}

export type TaskVerify =
  | { kind: "command"; command: string }
  | { kind: "files"; expected: Record<string, string> };

export type BenchSuiteId = "edit" | "swe-mini";

export interface BenchTask {
  id: string;
  suite: BenchSuiteId;
  title: string;
  prompt: string;
  files: Record<string, string>;
  verify: TaskVerify;
  oracle: OracleStep[];
}

const PKG = `${JSON.stringify({ name: "mini", private: true, type: "module", scripts: { test: "node test.js" } }, null, 2)}\n`;

const RUN_TEST = { command: "node test.js", description: "Run the check" };

const FIX_PROMPT =
  "The check in this repo fails. Run `node test.js`, find the bug in the source and fix it. " +
  "Do not change test.js.";

function sweTask(input: {
  id: string;
  title: string;
  files: Record<string, string>;
  read: string[];
  edit: { path: string; old: string; new: string };
}): BenchTask {
  return {
    id: input.id,
    suite: "swe-mini",
    title: input.title,
    prompt: FIX_PROMPT,
    files: { "package.json": PKG, ...input.files },
    verify: { kind: "command", command: "node test.js" },
    oracle: [
      { calls: [{ name: "shell", args: RUN_TEST }] },
      { calls: input.read.map((p) => ({ name: "read_file", args: { path: p } })) },
      {
        calls: [
          {
            name: "edit_file",
            args: { path: input.edit.path, edits: [{ old: input.edit.old, new: input.edit.new }] },
          },
        ],
      },
      { calls: [{ name: "shell", args: RUN_TEST }] },
      { text: `Fixed ${input.edit.path}. node test.js now passes.` },
    ],
  };
}

/** Test file helper: prints one line and sets the exit code, with deterministic output. */
const harness = (body: string, imports: string) =>
  `${imports}\nlet failed = 0;\nfunction check(name, actual, expected) {\n  if (JSON.stringify(actual) !== JSON.stringify(expected)) {\n    failed += 1;\n    console.log(\`FAIL \${name}: expected \${JSON.stringify(expected)}, got \${JSON.stringify(actual)}\`);\n  }\n}\n${body}\nconsole.log(failed === 0 ? "PASS" : \`\${failed} failed\`);\nprocess.exit(failed === 0 ? 0 : 1);\n`;

export const SWE_MINI_TASKS: BenchTask[] = [
  sweTask({
    id: "sum-off-by-one",
    title: "Loop stops one short",
    files: {
      "src/sum.js":
        "export function sumTo(n) {\n  let total = 0;\n  for (let i = 1; i < n; i += 1) {\n    total += i;\n  }\n  return total;\n}\n",
      "test.js": harness(
        'check("sumTo(4)", sumTo(4), 10);\ncheck("sumTo(0)", sumTo(0), 0);',
        'import { sumTo } from "./src/sum.js";',
      ),
    },
    read: ["src/sum.js"],
    edit: { path: "src/sum.js", old: "i < n;", new: "i <= n;" },
  }),
  sweTask({
    id: "leap-year-rule",
    title: "Century leap years are wrong",
    files: {
      "src/leap.js":
        "export function isLeapYear(year) {\n  return year % 4 === 0 && year % 100 !== 0;\n}\n",
      "test.js": harness(
        'check("2024", isLeapYear(2024), true);\ncheck("1900", isLeapYear(1900), false);\ncheck("2000", isLeapYear(2000), true);',
        'import { isLeapYear } from "./src/leap.js";',
      ),
    },
    read: ["src/leap.js"],
    edit: {
      path: "src/leap.js",
      old: "year % 4 === 0 && year % 100 !== 0;",
      new: "(year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;",
    },
  }),
  sweTask({
    id: "null-profile",
    title: "Crash on a missing profile",
    files: {
      "src/name.js": "export function displayName(user) {\n  return user.profile.name;\n}\n",
      "test.js": harness(
        'check("named", displayName({ profile: { name: "Ada" } }), "Ada");\ncheck("no profile", displayName({}), "anonymous");\ncheck("no user", displayName(null), "anonymous");',
        'import { displayName } from "./src/name.js";',
      ),
    },
    read: ["src/name.js"],
    edit: {
      path: "src/name.js",
      old: "return user.profile.name;",
      new: 'return user?.profile?.name ?? "anonymous";',
    },
  }),
  sweTask({
    id: "missing-export",
    title: "Function is not exported",
    files: {
      "src/slug.js":
        'function slugify(text) {\n  return text.trim().toLowerCase().replace(/\\s+/g, "-");\n}\n',
      "test.js": harness(
        'check("slug", slugify("  Hello World "), "hello-world");',
        'import { slugify } from "./src/slug.js";',
      ),
    },
    read: ["src/slug.js"],
    edit: { path: "src/slug.js", old: "function slugify", new: "export function slugify" },
  }),
  sweTask({
    id: "slug-case",
    title: "Slugs keep upper case",
    files: {
      "src/slug.js":
        'export function slugify(text) {\n  return text.trim().replace(/\\s+/g, "-");\n}\n',
      "test.js": harness(
        'check("slug", slugify("  Hello World "), "hello-world");\ncheck("one word", slugify("Rylow"), "rylow");',
        'import { slugify } from "./src/slug.js";',
      ),
    },
    read: ["src/slug.js"],
    edit: { path: "src/slug.js", old: "text.trim()", new: "text.trim().toLowerCase()" },
  }),
  sweTask({
    id: "swapped-arguments",
    title: "Caller swaps two arguments (two files)",
    files: {
      "src/discount.js":
        "export function applyDiscount(price, percent) {\n  return price - (price * percent) / 100;\n}\n",
      "src/cart.js":
        'import { applyDiscount } from "./discount.js";\n\nexport function cartTotal(prices, percent) {\n  return prices.reduce((sum, price) => sum + applyDiscount(percent, price), 0);\n}\n',
      "test.js": harness(
        'check("10 percent", cartTotal([100, 50], 10), 135);\ncheck("none", cartTotal([20], 0), 20);',
        'import { cartTotal } from "./src/cart.js";',
      ),
    },
    read: ["src/cart.js", "src/discount.js"],
    edit: {
      path: "src/cart.js",
      old: "applyDiscount(percent, price)",
      new: "applyDiscount(price, percent)",
    },
  }),
  sweTask({
    id: "missing-await",
    title: "Async value used before it is ready",
    files: {
      "src/config.js":
        'async function fetchConfig() {\n  return { name: "rylow", retries: 3 };\n}\n\nexport async function configName() {\n  const config = fetchConfig();\n  return config.name;\n}\n',
      "test.js": harness(
        'check("name", await configName(), "rylow");',
        'import { configName } from "./src/config.js";',
      ),
    },
    read: ["src/config.js"],
    edit: {
      path: "src/config.js",
      old: "const config = fetchConfig();",
      new: "const config = await fetchConfig();",
    },
  }),
  sweTask({
    id: "clamp-swapped",
    title: "Clamp uses min and max the wrong way",
    files: {
      "src/clamp.js":
        "export function clamp(value, min, max) {\n  return Math.min(min, Math.max(max, value));\n}\n",
      "test.js": harness(
        'check("inside", clamp(5, 0, 10), 5);\ncheck("below", clamp(-3, 0, 10), 0);\ncheck("above", clamp(42, 0, 10), 10);',
        'import { clamp } from "./src/clamp.js";',
      ),
    },
    read: ["src/clamp.js"],
    edit: {
      path: "src/clamp.js",
      old: "Math.min(min, Math.max(max, value))",
      new: "Math.max(min, Math.min(max, value))",
    },
  }),
];

function editTask(input: {
  id: string;
  title: string;
  prompt: string;
  files: Record<string, string>;
  expected: Record<string, string>;
  oracle: OracleStep[];
}): BenchTask {
  return {
    id: input.id,
    suite: "edit",
    title: input.title,
    prompt: input.prompt,
    files: input.files,
    verify: { kind: "files", expected: input.expected },
    oracle: input.oracle,
  };
}

const read = (...paths: string[]): OracleStep => ({
  calls: paths.map((p) => ({ name: "read_file", args: { path: p } })),
});
const edit = (path: string, edits: Array<{ old: string; new: string; replaceAll?: boolean }>) => ({
  name: "edit_file",
  args: { path, edits },
});
const done = (text: string): OracleStep => ({ text });

export const EDIT_TASKS: BenchTask[] = [
  editTask({
    id: "edit-single",
    title: "One exact replacement",
    prompt: 'In greet.js change the greeting from "Hello" to "Hi". Change nothing else.',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the repo under test contains a template literal
    files: { "greet.js": "export const greet = (n) => `Hello, ${n}!`;\n" },
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the repo under test contains a template literal
    expected: { "greet.js": "export const greet = (n) => `Hi, ${n}!`;\n" },
    oracle: [
      read("greet.js"),
      { calls: [edit("greet.js", [{ old: "Hello,", new: "Hi," }])] },
      done("Changed the greeting."),
    ],
  }),
  editTask({
    id: "edit-rename-all",
    title: "Rename an identifier everywhere in a file",
    prompt: "In counter.js rename the variable `cnt` to `count` everywhere. Change nothing else.",
    files: {
      "counter.js":
        "let cnt = 0;\nexport const inc = () => ++cnt;\nexport const get = () => cnt;\n",
    },
    expected: {
      "counter.js":
        "let count = 0;\nexport const inc = () => ++count;\nexport const get = () => count;\n",
    },
    oracle: [
      read("counter.js"),
      { calls: [edit("counter.js", [{ old: "cnt", new: "count", replaceAll: true }])] },
      done("Renamed cnt to count."),
    ],
  }),
  editTask({
    id: "edit-multi-chunk",
    title: "Two separate changes in one file, one call",
    prompt: "In config.js set `retries` to 5 and `timeoutMs` to 2000. Change nothing else.",
    files: {
      "config.js":
        "export const retries = 3;\nexport const mode = 'fast';\nexport const timeoutMs = 500;\n",
    },
    expected: {
      "config.js":
        "export const retries = 5;\nexport const mode = 'fast';\nexport const timeoutMs = 2000;\n",
    },
    oracle: [
      read("config.js"),
      {
        calls: [
          edit("config.js", [
            { old: "retries = 3", new: "retries = 5" },
            { old: "timeoutMs = 500", new: "timeoutMs = 2000" },
          ]),
        ],
      },
      done("Updated both values."),
    ],
  }),
  editTask({
    id: "edit-two-files",
    title: "Same change in two files",
    prompt: "Change the version string from 1.0.0 to 1.1.0 in both a.txt and b.txt.",
    files: { "a.txt": "name=a\nversion=1.0.0\n", "b.txt": "name=b\nversion=1.0.0\n" },
    expected: { "a.txt": "name=a\nversion=1.1.0\n", "b.txt": "name=b\nversion=1.1.0\n" },
    oracle: [
      read("a.txt", "b.txt"),
      {
        calls: [
          edit("a.txt", [{ old: "1.0.0", new: "1.1.0" }]),
          edit("b.txt", [{ old: "1.0.0", new: "1.1.0" }]),
        ],
      },
      done("Both files are on 1.1.0."),
    ],
  }),
  editTask({
    id: "edit-keep-crlf",
    title: "Edit a CRLF file and keep its line endings",
    prompt: "In notes.txt change `status=draft` to `status=final`. Keep the file's line endings.",
    files: { "notes.txt": "title=Plan\r\nstatus=draft\r\nowner=sam\r\n" },
    expected: { "notes.txt": "title=Plan\r\nstatus=final\r\nowner=sam\r\n" },
    oracle: [
      read("notes.txt"),
      { calls: [edit("notes.txt", [{ old: "status=draft", new: "status=final" }])] },
      done("Status is final."),
    ],
  }),
  editTask({
    id: "edit-recover-from-miss",
    title: "A first edit misses; the agent reads again and succeeds",
    prompt: "In api.js change the path `/v1/users` to `/v2/users`. Change nothing else.",
    files: {
      "api.js": "export const usersPath = '/v1/users';\nexport const itemsPath = '/v1/items';\n",
    },
    expected: {
      "api.js": "export const usersPath = '/v2/users';\nexport const itemsPath = '/v1/items';\n",
    },
    oracle: [
      read("api.js"),
      // A typo in `old`: the tool must fail and leave the file as it was.
      { calls: [edit("api.js", [{ old: "/v1/user'", new: "/v2/users'" }])] },
      read("api.js"),
      { calls: [edit("api.js", [{ old: "'/v1/users'", new: "'/v2/users'" }])] },
      done("Changed the users path."),
    ],
  }),
];

export const ALL_TASKS: BenchTask[] = [...EDIT_TASKS, ...SWE_MINI_TASKS];

export function tasksOf(suite: BenchSuiteId): BenchTask[] {
  return ALL_TASKS.filter((t) => t.suite === suite);
}
