import { InstallBox } from "@/components/install/install-box";
import { Words } from "@/components/motion/reveal";

/**
 * The opening (three seconds: what it is, why it matters, how to get it). The headline rises word
 * by word across the full width, the line and the install box sit under it, and the window below
 * is the session stage, already typing its first prompt. The entrance is CSS keyframes that start
 * at first paint, so the largest text never waits for JavaScript.
 */
export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative z-10 container-page pt-24 max-md:pt-16">
      <h1 className="hero-title hero-load" id="hero-title">
        <Words text="Tell your terminal" />
        <br />
        <Words text="what to build." start={3} />
      </h1>
      <div className="hero-row">
        <InstallBox />
        <p className="hero-load-fade max-w-xs pt-3 text-[1.0625rem] leading-relaxed text-ink-2">
          An open-source coding agent that <span className="text-ink">asks before anything risky</span>. Free, local, or
          your own key.
        </p>
      </div>
    </section>
  );
}
