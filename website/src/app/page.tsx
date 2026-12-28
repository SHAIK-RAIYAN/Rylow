import { Close } from "@/components/home/close";
import { Hero } from "@/components/home/hero";
import { LogoStrip } from "@/components/home/logo-strip";
import { MoreSection } from "@/components/home/more";
import { Session } from "@/components/home/session";
import { Videos } from "@/components/home/videos";
import { VoiceSection } from "@/components/home/voice";
import { Page } from "@/components/motion/page";
import { World } from "@/components/world/world";
import { Suspense } from "react";

// One subject carried down the page: the hero hands its window to the session stage, which plays
// one real task from ask to /undo. The rest of the page adds what the session can't show: talking
// to it, the deeper features, and the way in. The world is the background behind all of it.
export default function Home() {
  return (
    <Page className="pb-32">
      <World />
      <Hero />
      <Session />
      {/* Each boundary hydrates on its own, so below-the-fold sections never block the first screen. */}
      <div className="container-page">
        <Suspense>
          <LogoStrip />
        </Suspense>
        <Suspense>
          <Videos />
        </Suspense>
        <Suspense>
          <VoiceSection />
        </Suspense>
        <Suspense>
          <MoreSection />
        </Suspense>
        <Suspense>
          <Close />
        </Suspense>
      </div>
    </Page>
  );
}
