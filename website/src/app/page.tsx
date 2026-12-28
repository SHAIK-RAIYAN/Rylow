import { HomeBackdrop } from "@/components/backdrop/home-backdrop";
import { Close } from "@/components/home/close";
import { Hero } from "@/components/home/hero";
import { LogoStrip } from "@/components/home/logo-strip";
import { MoreSection } from "@/components/home/more";
import { Session } from "@/components/home/session";
import { Videos } from "@/components/home/videos";
import { VoiceSection } from "@/components/home/voice";
import { Page } from "@/components/motion/page";
import { Suspense } from "react";

// One subject, carried down the page (see DIRECTION.md): the hero hands its window to the session
// stage, which plays one real task from ask to /undo and then makes it yours. The rest of the page
// adds what the session can't show: talking to it, the deeper features, and the way in.
export default function Home() {
  return (
    <Page className="pb-32">
      <HomeBackdrop />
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
