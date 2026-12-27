import { type LogoId, LOGOS } from "@/data/logos";

// Every provider Rylow ships (packages/ai/src/providers). Marks where simple-icons has one;
// the rest as plain text names, never a lookalike mark.
const PROVIDERS: ({ logo: LogoId } | { name: string })[] = [
  { logo: "ollama" },
  { logo: "openrouter" },
  { name: "OpenAI" },
  { logo: "anthropic" },
  { logo: "gemini" },
  { name: "Groq" },
  { logo: "deepseek" },
  { logo: "mistral" },
  { logo: "lmstudio" },
  { name: "xAI" },
  { logo: "qwen" },
  { logo: "vllm" },
  { name: "llama.cpp" },
  { name: "Together" },
  { name: "Fireworks" },
  { name: "Cerebras" },
  { name: "Moonshot" },
  { name: "Z.ai" },
  { name: "Jan" },
];

function Item({ p }: { p: (typeof PROVIDERS)[number] }) {
  if ("logo" in p) {
    const l = LOGOS[p.logo];
    return (
      <span className="flex shrink-0 items-center gap-2 text-[15px] font-medium text-ink-3">
        <svg viewBox="0 0 24 24" className="size-[18px]" aria-hidden="true">
          <path fill="currentColor" d={l.path} />
        </svg>
        {l.title === "QWen" ? "Qwen" : l.title}
      </span>
    );
  }
  return <span className="shrink-0 text-[15px] font-medium text-ink-3">{p.name}</span>;
}

/**
 * A slow moving strip of the providers Rylow works with (owner brief: "moving tiny featured
 * works"). Pure CSS: one track rendered twice, translated by half its width on a linear loop,
 * 60s per pass, paused on hover and under reduced motion. Edges fade with a mask.
 */
export function LogoStrip() {
  return (
    <div
      className="marquee group relative overflow-hidden py-2"
      style={{
        maskImage: "linear-gradient(to right, transparent, #000 12%, #000 88%, transparent)",
        WebkitMaskImage: "linear-gradient(to right, transparent, #000 12%, #000 88%, transparent)",
      }}
      aria-label="Providers Rylow works with"
      role="img"
    >
      <div className="marquee-track flex w-max items-center gap-10">
        {[0, 1].map((copy) => (
          <div key={copy} className="flex items-center gap-10" aria-hidden={copy === 1}>
            {PROVIDERS.map((p) => (
              <Item key={"logo" in p ? p.logo : p.name} p={p} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
