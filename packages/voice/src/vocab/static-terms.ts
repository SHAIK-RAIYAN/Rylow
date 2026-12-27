/**
 * Curated developer vocabulary shipped with the package. One string per term:
 * `Written|spoken alias|another alias`. Aliases are spoken spellings the speech
 * engines commonly produce. Terms that are also everyday words (Go, Swift, Ruby,
 * Rust) are listed but the corrector never re-cases them on its own.
 */
const RAW = `
TypeScript|type script
JavaScript|java script
Node.js|node js|no js|node jay s
Deno
Bun
React|re act
Next.js|next js|next jay s
Vue|view js
Vue.js|view js
Nuxt
Svelte|sfelt|svelt
SvelteKit|svelte kit
Angular
Astro
Remix
Solid.js|solid js
Vite|veet
Webpack|web pack
esbuild|e s build
Rollup
tsdown
Turborepo|turbo repo
Vitest|vi test|v test
Jest
Playwright|play wright
Cypress
Storybook|story book
Tailwind CSS|tailwind c s s
Tailwind
Express
Fastify
NestJS|nest js
Koa
Hono
tRPC|t r p c
Prisma
Drizzle
Zod|zod
Redux
useEffect
useState
useRef
useMemo
useCallback
useContext
useReducer
useLayoutEffect
Zustand
Biome
ESLint|e s lint
Prettier
npm|n p m
pnpm|p n p m
Yarn
npx|n p x
pytest|pie test|pi test
Python|pie thon
Django
Flask
FastAPI|fast a p i|fast api
Pydantic|pie dantic
NumPy|num pie|numpy
pandas
PyTorch|pie torch
TensorFlow|tensor flow
scikit-learn|sci kit learn|psychic learn
Jupyter
Poetry
uv
Ruff
Rust
Cargo
Tokio
Serde
Golang|go lang
Go
Kotlin
Swift
SwiftUI|swift u i
Java
Spring Boot|spring boot
Gradle
Maven
Scala
Elixir
Phoenix
Erlang
Haskell
OCaml|o camel
Clojure
Zig
Lua
Perl
PHP|p h p
Laravel
Ruby
Rails
Dart
Flutter
C++|c plus plus|see plus plus
C#|c sharp
.NET|dot net
Blazor
Unity
Docker
Docker Compose|docker compose
Kubernetes|cuber nettys|kuber netties|cooper netties|kubernetties
kubectl|cube control|cube cuddle|cube c t l
Helm
Terraform|terra form
Pulumi
Ansible
Nginx|engine x|engine ex
Caddy
Redis|red is
PostgreSQL|postgres sql|postgres q l|postgres|postgress
SQLite|sequel lite|s q lite
MySQL|my sequel|my s q l
MongoDB|mongo d b|mongo db
DynamoDB|dynamo d b
Elasticsearch|elastic search
ClickHouse|click house
Supabase|supa base
Firebase|fire base
Vercel
Netlify
Cloudflare|cloud flare
AWS|a w s|amazon web services
GCP|g c p
Azure
Lambda
S3
EC2
GitHub|git hub|get hub
GitLab|git lab|get lab
Bitbucket|bit bucket
Git
Jira
Linear
Slack
Sentry
Datadog|data dog
Grafana
Prometheus
OpenTelemetry|open telemetry
Kafka
RabbitMQ|rabbit m q
GraphQL|graph q l|graph ql
gRPC|g r p c|g rpc
Protobuf|proto buff|protocol buffers
WebSocket|web socket
WebSockets|web sockets
WebRTC|web r t c
WebAssembly|web assembly
WASM|wasm|wazum
REST
OpenAPI|open a p i|open api
Swagger
JSON|jason|j son
YAML|yammel|yamel
TOML|tommel|tom l
XML
CSV
Markdown|mark down
HTML
CSS
SQL|sequel|s q l
NoSQL|no sequel|no s q l
ORM
API|a p i
APIs|a p is
SDK|s d k
CLI|c l i
TUI|t u i
GUI
IDE|i d e
LLM|l l m|l l ms
LLMs|l l ms
RAG|rag
MCP|m c p
ACP|a c p
LSP|l s p
OAuth|o auth|oh auth
OIDC|o i d c
SSO
SAML|sam l
JWT|j w t
HTTP|h t t p
HTTPS|h t t p s
TLS|t l s
SSL|s s l
SSH|s s h
DNS|d n s
TCP|t c p
UDP|u d p
CORS|cors
CSRF|c s r f
XSS|x s s
CDN|c d n
CI/CD|c i c d|ci cd
CI|c i
CD
PR|p r
URL|u r l
URI|u r i
UUID|u u i d
UI|u i
UX|u x
CPU|c p u
GPU|g p u
RAM
SSD
IO
stdin|standard in|s t d in
stdout|standard out|s t d out
stderr|standard error|s t d err
regex|reg ex
localhost|local host
dotenv|dot env
.env|dot env
.gitignore|dot git ignore|dot get ignore
package.json|package dot json|package jason
tsconfig.json|t s config dot json|ts config dot json
tsconfig|t s config|ts config
package-lock.json
README.md
AGENTS.md
CLAUDE.md
Dockerfile|docker file
Makefile|make file
monorepo|mono repo
middleware|middle ware
webhook|web hook
backoff|back off
timeout|time out
async|a sync
await|a wait
boolean|bool
enum|e num
uint8|u int eight
int64|int sixty four
nullable
refactor|re factor
rebase|re base
changelog|change log
Anthropic|anthropic|and tropic
Claude|clod
Claude Opus|claude opus
Claude Sonnet|claude sonnet
Claude Haiku|claude haiku
OpenAI|open a i|open ai
GPT|g p t
GPT-4o|g p t four o|gpt four o
GPT-5|g p t five|gpt five
ChatGPT|chat g p t|chat gpt
Gemini|gem and i
Gemma
Llama|lama|llama
Meta Llama|meta llama
Mistral
Mixtral
Qwen|kwen|q when|chwen|kwan
Qwen3|kwen three|q when three
DeepSeek|deep seek|deep sick
Kimi
Grok
Cohere|co here
Perplexity
Ollama|oh lama|o llama|ollama
LM Studio|l m studio|lm studio
llama.cpp|llama c p p|llama dot c p p|lama cpp
vLLM|v l l m|v llm
OpenRouter|open router
Hugging Face|hugging face
Groq
Together AI|together a i
Fireworks AI
Moonshine
Whisper
Parakeet
Deepgram|deep gram
ElevenLabs|eleven labs
Soniox
sherpa-onnx|sherpa onyx|sherpa onyx
ONNX|onyx|o n n x
PyTorch
Transformers
LoRA|lo r a
tokenizer|token izer
fine-tune|fine tune
Rylow|rye low|riley low|rylo|ry low
Terralogic|terra logic
`;

export interface StaticTerm {
  text: string;
  aliases: string[];
}

function parse(): StaticTerm[] {
  const out: StaticTerm[] = [];
  const seen = new Map<string, StaticTerm>();
  for (const line of RAW.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    const [text, ...aliases] = s.split("|") as [string, ...string[]];
    const key = text.toLowerCase();
    const prev = seen.get(key);
    if (prev) {
      for (const a of aliases) if (!prev.aliases.includes(a)) prev.aliases.push(a);
      continue;
    }
    const t = { text, aliases: aliases.filter((a) => a.toLowerCase() !== key) };
    seen.set(key, t);
    out.push(t);
  }
  return out;
}

export const STATIC_TERMS: readonly StaticTerm[] = parse();

/** File extensions that make a spoken "dot" unambiguous ("config dot ts"). */
export const FILE_EXTENSIONS: ReadonlySet<string> = new Set(
  (
    "ts tsx js jsx mjs cjs mts cts json jsonc md mdx py pyi go rs toml yaml yml css scss html htm sh bash zsh " +
    "txt lock env log sql java kt kts swift c cc cpp h hpp rb php cs vue svelte astro xml csv ini cfg conf " +
    "gradle properties proto graphql gql wasm onnx ort png jpg jpeg svg gif webp pdf zip tar gz exe dll"
  ).split(" "),
);

/** Names that follow a leading spoken "dot" ("dot env", "dot github"). */
export const DOT_NAMES: ReadonlySet<string> = new Set(
  "env gitignore github gitlab vscode npmrc nvmrc editorconfig eslintrc prettierrc dockerignore claude rylow husky config local cache".split(
    " ",
  ),
);
