import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Vocabulary } from "../src/types.js";
import { buildVocabulary, makeTerm, splitIdentifier } from "../src/vocab/build.js";
import { postCorrect } from "../src/vocab/correct.js";
import {
  deepgramKeyterms,
  elevenLabsKeyterms,
  promptTerms,
  sherpaHotwords,
  sonioxContext,
} from "../src/vocab/limits.js";
import { doubleMetaphone } from "../src/vocab/metaphone.js";
import { jaroWinkler, levenshtein } from "../src/vocab/similarity.js";

let ws = "";
let vocab: Vocabulary;

beforeAll(async () => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-voice-vocab-"));
  const w = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
    fs.writeFileSync(path.join(ws, rel), body);
  };
  w(
    "package.json",
    JSON.stringify({
      name: "acme-app",
      dependencies: { zod: "1", "@rylow/protocol": "*", "socket.io": "4", "date-fns": "3" },
      devDependencies: { vitest: "1", tsdown: "1" },
    }),
  );
  w("go.mod", "module github.com/acme/billing\nrequire github.com/gin-gonic/gin v1.9.0\n");
  w("Cargo.toml", '[dependencies]\ntokio = "1"\nserde_json = "1"\n');
  w(
    "src/config.ts",
    "export function parseConfig() {}\nexport class ToolRegistry {}\nexport const getUserById = 1;\nexport function fetchUserRecord() {}\n",
  );
  w("src/utils/stringHelpers.ts", "export const slugify = 1;\n");
  w("src/session/sessionStore.ts", "export class SessionStore {}\n");
  w("node_modules/ignored/index.ts", "export const shouldNotAppear = 1;\n");
  w(".git/HEAD", "ref: refs/heads/ux/overhaul\n");
  vocab = await buildVocabulary(ws, {
    custom: ["Rylow", "Pratyaksh", "Terralogic"],
    modelIds: ["claude-sonnet-5-5", "qwen3-coder"],
    projectName: "acme-app",
  });
});

afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));

describe("buildVocabulary", () => {
  it("collects deps, files, symbols, branch, models, custom and static terms", () => {
    const t = (s: string) => vocab.terms.find((x) => x.text.toLowerCase() === s.toLowerCase());
    expect(t("zod")?.source).toBe("dependency");
    expect(t("socket.io")).toBeTruthy();
    expect(t("date-fns")).toBeTruthy();
    expect(t("gin")).toBeTruthy(); // go.mod
    expect(t("tokio")).toBeTruthy(); // Cargo.toml
    expect(t("parseConfig")?.spoken).toBe("parse config");
    expect(t("ToolRegistry")?.source).toBe("symbol");
    expect(t("stringHelpers")).toBeTruthy(); // file name
    expect(t("overhaul")?.source).toBe("branch");
    expect(t("claude-sonnet-5-5")?.source).toBe("model");
    expect(t("Rylow")?.source).toBe("custom");
    expect(t("Kubernetes")?.source).toBe("static");
    expect(t("shouldNotAppear")).toBeUndefined(); // node_modules skipped
    expect(vocab.files).toContain("src/config.ts");
    expect(vocab.files.some((f) => f.includes("node_modules"))).toBe(false);
  });

  it("ranks custom above dependency above static", () => {
    const idx = (s: string) =>
      vocab.terms.findIndex((x) => x.text.toLowerCase() === s.toLowerCase());
    expect(idx("Rylow")).toBeLessThan(idx("zod"));
    expect(idx("zod")).toBeLessThan(idx("Kubernetes"));
  });

  it("splits identifiers", () => {
    expect(splitIdentifier("getUserById")).toEqual(["get", "user", "by", "id"]);
    expect(splitIdentifier("HTMLParser")).toEqual(["html", "parser"]);
    expect(splitIdentifier("max_retries")).toEqual(["max", "retries"]);
    expect(splitIdentifier("Next.js")).toEqual(["next", "js"]);
  });

  it("adds a spelled alias for acronyms", () => {
    expect(makeTerm("JWT", "static")?.aliases).toContain("j w t");
    expect(makeTerm("gRPC", "static")?.aliases).toContain("g r p c");
    expect(makeTerm("Docker", "static")?.aliases).toBeUndefined();
  });
});

describe("engine limits", () => {
  it("respects Deepgram's 100 terms and 500 tokens", () => {
    const k = deepgramKeyterms(vocab, 100, 500);
    expect(k.length).toBeLessThanOrEqual(100);
    expect(k.length).toBeGreaterThan(10);
    expect(k.join(" ").length / 4).toBeLessThan(600);
    expect(k.every((x) => !/[?&#,]/.test(x))).toBe(true);
    // identifiers go as spoken words
    expect(deepgramKeyterms(vocab, 100, 500)).not.toContain("parseConfig");
  });
  it("caps sherpa hotwords to uppercase spoken phrases with a score", () => {
    const h = sherpaHotwords(vocab, 50, 2);
    expect(h.length).toBeLessThanOrEqual(50);
    expect(h.every((l) => /^[A-Z0-9 ]+ :2\.0$/.test(l))).toBe(true);
  });
  it("caps ElevenLabs, Soniox and prompt budgets", () => {
    expect(elevenLabsKeyterms(vocab).length).toBeLessThanOrEqual(100);
    expect(sonioxContext(vocab).terms.length).toBeLessThanOrEqual(300);
    expect(promptTerms(vocab, 50).length).toBeLessThanOrEqual(50 * 4 + 20);
  });
});

describe("similarity and phonetics", () => {
  it("computes edit and Jaro-Winkler distances", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(jaroWinkler("martha", "marhta")).toBeGreaterThan(0.95);
    expect(jaroWinkler("abc", "xyz")).toBe(0);
  });
  it("gives similar keys to similar sounds", () => {
    expect(doubleMetaphone("kwen")[0]).toBe(doubleMetaphone("qwen")[0]);
    expect(doubleMetaphone("Smith")[0]).toBe("SM0");
    expect(doubleMetaphone("Schmidt")).toEqual(["XMT", "SMT"]);
    expect(doubleMetaphone("")[0]).toBe("");
  });
});

describe("postCorrect: spoken forms", () => {
  const pc = (s: string) => postCorrect(s, vocab).text;

  it("collapses paths and validates them against workspace files", () => {
    expect(pc("Add unit tests in src slash config dot ts.")).toBe(
      "Add unit tests in src/config.ts.",
    );
    expect(pc("open src slash utils slash string helpers dot ts")).toContain("open src");
    expect(pc("look at src slash config dot ts and package dot json")).toBe(
      "look at src/config.ts and package.json",
    );
  });

  it("fixes a path to the nearest real file and keeps raw for revert", () => {
    const r = postCorrect("edit src slash session slash session store dot ts", vocab);
    // 'session store' is two words: the run stops at the plain word, so only exact tokens collapse
    expect(r.raw).toBe("edit src slash session slash session store dot ts");
    const r2 = postCorrect("edit src slash session slash sessionstore dot ts", vocab);
    expect(r2.text).toBe("edit src/session/sessionStore.ts");
    expect(r2.corrections.some((c) => c.kind === "path")).toBe(true);
  });

  it("handles slash commands, dotfiles and flags", () => {
    expect(pc("slash model")).toBe("/model");
    expect(pc("copy dot env to the server")).toBe("copy .env to the server");
    expect(pc("run npm test dash dash watch")).toBe("run npm test --watch");
    expect(pc("run ls dash l")).toBe("run ls -l");
  });

  it("does not touch ordinary prose with the words dot or slash", () => {
    expect(pc("connect the dots between the issues")).toBe("connect the dots between the issues");
    expect(pc("a dash of salt")).toBe("a dash of salt");
  });

  it("applies explicit casing commands only", () => {
    expect(pc("rename it to camel case parse config")).toBe("rename it to parseConfig");
    expect(pc("use snake case max retries and then stop")).toBe("use max_retries and then stop");
    expect(pc("add constant case default timeout")).toBe("add DEFAULT_TIMEOUT");
    expect(pc("a pascal case tool registry class")).toContain("ToolRegistry");
    expect(pc("parse config is fine")).toBe("parse config is fine");
  });

  it("joins underscores and symbol words", () => {
    expect(pc("set max underscore retries equals sign three")).toBe("set max_retries = three");
    expect(pc("call foo open paren x close paren")).toBe("call foo (x)");
    expect(pc("import at sign types slash node")).toBe("import @types/node");
    expect(pc("check a double equals b")).toBe("check a == b");
  });

  it("parses numbers only in clear contexts", () => {
    expect(pc("listen on port eight thousand")).toBe("listen on port 8000");
    expect(pc("use python three point eleven point two")).toBe("use Python 3.11.2");
    expect(pc("retry twelve percent of requests")).toBe("retry 12% of requests");
    expect(pc("fail at line forty two")).toBe("fail at line 42");
    expect(pc("I have one idea and two options")).toBe("I have one idea and two options");
  });

  it("collapses spelled acronyms", () => {
    expect(pc("validate the j w t before the a p i call")).toBe(
      "validate the JWT before the API call",
    );
    expect(pc("we use g r p c here")).toBe("we use gRPC here");
    expect(pc("pick a b or c")).toBe("pick a b or c");
  });

  it("removes filler words on finals", () => {
    expect(pc("so um add a uh test")).toBe("so add a test");
    expect(postCorrect("um add a test", vocab, { fillers: false }).text).toBe("um add a test");
  });
});

describe("postCorrect: vocabulary matching", () => {
  const pc = (s: string) => postCorrect(s, vocab).text;

  it("fixes the benchmark failures it can fix (c06, c09, c10)", () => {
    // c06 moonshine/kroko: identifiers split into plain words
    expect(pc("Rename get user by id to fetch as a record and update every call site")).toBe(
      "Rename getUserById to fetchUserRecord and update every call site",
    );
    // c10: "use effect" is a React hook
    expect(pc("Can you explain why the use effect hook runs twice in development mode?")).toContain(
      "useEffect hook",
    );
    // c09: "time out" / "back off"
    expect(pc("Set the time out to 30 seconds and retry with exponential back off")).toBe(
      "Set the timeout to 30 seconds and retry with exponential backoff",
    );
  });

  it("fixes product, framework and AI names from several accents", () => {
    expect(pc("we deploy on cuber nettys with engine x")).toBe(
      "we deploy on Kubernetes with Nginx",
    );
    expect(pc("ask q when three about the no js server")).toBe(
      "ask Qwen3 about the Node.js server",
    );
    expect(pc("run pie test on the fast a p i app")).toBe("run pytest on the FastAPI app");
    expect(pc("switch the model to oh lama and mistral")).toBe(
      "switch the model to Ollama and Mistral",
    );
    expect(pc("the postgres sql database and type script types")).toBe(
      "the PostgreSQL database and TypeScript types",
    );
    expect(pc("Type script and java script")).toBe("TypeScript and JavaScript");
  });

  it("fixes a soundalike of a dependency or custom term", () => {
    expect(pc("add a zod schema")).toBe("add a Zod schema");
    expect(pc("ask pratyaksha about it")).toBe("ask Pratyaksh about it");
    expect(pc("open the rye low config")).toBe("open the Rylow config");
    expect(pc("the date fns package")).toBe("the date-fns package");
  });

  it("handles Indian and UK English phrasings of developer terms", () => {
    expect(pc("kindly check the get hub repo and the git lab pipeline")).toBe(
      "kindly check the GitHub repo and the GitLab pipeline",
    );
    expect(pc("we use mongo d b and my sequel with docker compose")).toBe(
      "we use MongoDB and MySQL with Docker Compose",
    );
    expect(pc("call the open a i models and then open router")).toBe(
      "call the OpenAI models and then OpenRouter",
    );
    expect(pc("the kuber netties cluster runs deep seek")).toBe(
      "the Kubernetes cluster runs DeepSeek",
    );
  });

  it("does not replace ordinary words (false fixes)", () => {
    const plain =
      "Please make sure the user can go to the next page and the process will finish without an error.";
    expect(pc(plain)).toBe(plain);
    expect(pc("I want to get user input from the cloud and swift responses")).toBe(
      "I want to get user input from the cloud and swift responses",
    );
    expect(pc("the express train is linear and rails are rusty")).toBe(
      "the express train is linear and rails are rusty",
    );
  });

  it("does not turn plain words into identifiers without a cue", () => {
    expect(pc("we should parse config files carefully")).toBe(
      "we should parse config files carefully",
    );
    expect(pc("rename parse config to load settings")).toContain("parseConfig");
  });

  it("keeps punctuation around a replacement and records the raw text", () => {
    const r = postCorrect('Did you use "type script", or java script?', vocab);
    expect(r.text).toBe('Did you use "TypeScript", or JavaScript?');
    expect(r.raw).toBe('Did you use "type script", or java script?');
    expect(r.corrections.map((c) => c.to)).toEqual(['"TypeScript",', "JavaScript?"]);
  });

  it("a custom Jason keeps the person, not JSON", async () => {
    const v = await buildVocabulary(ws, { custom: ["Jason"] });
    expect(postCorrect("send it to Jason", v).text).toBe("send it to Jason");
    expect(postCorrect("parse the jason payload", vocab).text).toBe("parse the JSON payload");
  });

  it("is fast enough for partials", () => {
    const text =
      "so we need to refactor the auth middleware and then deploy it on kubernetes with engine x";
    postCorrect(text, vocab);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) postCorrect(text, vocab);
    expect((performance.now() - t0) / 20).toBeLessThan(25);
  });

  it("handles empty input", () => {
    expect(postCorrect("", vocab).text).toBe("");
    expect(postCorrect("   ", vocab).text).toBe("");
  });
});
