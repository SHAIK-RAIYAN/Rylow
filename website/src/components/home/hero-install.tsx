"use client";

import { useState } from "react";
import { DownloadsCard } from "@/components/install/downloads-card";
import { InstallBox } from "@/components/install/install-box";

/** The hero's two cards: the install box (with the one-line description inside it) and the real
 *  npm numbers beside it, which draw in once the box has finished building. */
export function HeroInstall() {
  const [phase, setPhase] = useState<"idle" | "draft" | "fill" | "done">("idle");
  return (
    <div className="hero-row">
      <InstallBox
        onPhase={setPhase}
        lead={
          <>
            An open-source coding agent for your terminal. <span className="text-ink">Free, local, or your own key.</span>
          </>
        }
      />
      <DownloadsCard show={phase === "done"} />
    </div>
  );
}
