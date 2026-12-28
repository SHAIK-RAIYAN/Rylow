"use client";

import { useEffect, useState } from "react";
import stats from "@/data/stats.json";
import { site } from "./site";

const KEY = "rylow:downloads";
const MAX_AGE = 60 * 60 * 1000; // an hour: the registry updates daily

/**
 * Weekly npm downloads for the package. Starts from the number fetched at build time
 * (scripts/stats.mjs), then refreshes live from api.npmjs.org (CORS-enabled), cached for an hour
 * in localStorage. `count` is null when neither is available: callers hide the line, never guess.
 */
export function useWeeklyDownloads() {
  const [count, setCount] = useState<number | null>(stats.weekly);
  const [live, setLive] = useState(false);

  useEffect(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(KEY) ?? "null") as { n: number; t: number } | null;
      if (cached && Date.now() - cached.t < MAX_AGE) {
        setCount(cached.n);
        setLive(true);
        return;
      }
    } catch {}
    const ctrl = new AbortController();
    fetch(`https://api.npmjs.org/downloads/point/last-week/${site.pkg}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { downloads?: number }) => {
        if (typeof d.downloads !== "number") return;
        setCount(d.downloads);
        setLive(true);
        try {
          localStorage.setItem(KEY, JSON.stringify({ n: d.downloads, t: Date.now() }));
        } catch {}
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

  return { count, live };
}
