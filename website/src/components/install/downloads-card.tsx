"use client";

import { SubtleNumber } from "@/components/motion/subtle-number";
import { useDownloads } from "@/lib/use-downloads";
import { DownloadCurve } from "./download-curve";

/**
 * Real npm numbers as their own card: last week's downloads, large, and the running total since
 * the package was created as a curve that draws in once the install box beside it is built.
 * Nothing shows until a real number exists (build time or live); nothing is ever invented.
 */
export function DownloadsCard({ show }: { show: boolean }) {
  const { weekly, daily, live } = useDownloads();
  if (weekly === null) return null;
  return (
    <div className="downloads-card" data-show={show}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[2rem] leading-none font-semibold tracking-[-0.02em] text-ink">
          <SubtleNumber value={weekly} />
        </p>
        <span
          className={`inline-flex size-1.5 rounded-full bg-teal ${live ? "" : "opacity-50"}`}
          title={live ? "Live from the npm registry" : "From the npm registry at build time"}
          aria-hidden="true"
        />
      </div>
      <p className="mt-1.5 text-[13px] text-ink-3">downloads last week</p>
      {daily && daily.length > 1 && (
        <div className="mt-4">
          <DownloadCurve daily={daily} show={show} width={260} height={48} />
        </div>
      )}
    </div>
  );
}
