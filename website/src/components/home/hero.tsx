import { HeroInstall } from "./hero-install";
import { Words } from "@/components/motion/reveal";

/**
 * The opening (three seconds: what it is, why it matters, how to get it). The headline rises word
 * by word across the full width; under it the install card (with the description) and the npm card;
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
      <HeroInstall />
    </section>
  );
}
