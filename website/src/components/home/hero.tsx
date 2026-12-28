import { InstallBox } from "@/components/install/install-box";
import { Reveal, Words } from "@/components/motion/reveal";

/**
 * The opening (three seconds: what it is, why it matters, how to get it). The headline rises word
 * by word across the full width, the line and the install box sit under it, and the window below
 * is the session stage, already typing its first prompt.
 */
export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative z-10 container-page pt-24 max-md:pt-16">
      <Reveal as="h1" className="reveal-words hero-title" id="hero-title">
        <Words text="Tell your terminal" />
        <br />
        <Words text="what to build." />
      </Reveal>
      <div className="hero-row">
        <InstallBox />
        <Reveal as="p" className="reveal max-w-xs pt-3 text-[1.0625rem] leading-relaxed text-ink-2" delay={260}>
          An open-source coding agent that <span className="text-ink">asks before anything risky</span>. Free, local, or
          your own key.
        </Reveal>
      </div>
    </section>
  );
}
