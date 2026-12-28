"use client";

import { useEffect, useState } from "react";
import stats from "@/data/stats.json";
import { site } from "./site";

const KEY = "rylow:downloads:v2";
const MAX_AGE = 60 * 60 * 1000; // an hour: the registry updates daily

export type Day = [day: string, downloads: number];
type Cached = { weekly: number; daily: Day[]; t: number };

/**
 * The package's real npm numbers: last week's downloads and every day since it was created.
 * Starts from what the build fetched (scripts/stats.mjs), then refreshes live from api.npmjs.org
 * (CORS-enabled), cached for an hour in localStorage. Null means unknown: callers hide the value,
 * they never guess.
 */
export function useDownloads() {
  const [weekly, setWeekly] = useState<number | null>(stats.weekly);
  const [daily, setDaily] = useState<Day[] | null>((stats.daily as Day[] | null) ?? null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    try {
      const c = JSON.parse(localStorage.getItem(KEY) ?? "null") as Cached | null;
      if (c && Date.now() - c.t < MAX_AGE) {
        setWeekly(c.weekly);
        setDaily(c.daily);
        setLive(true);
        return;
      }
    } catch {}
    const ctrl = new AbortController();
    const get = (url: string) => fetch(url, { signal: ctrl.signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));
    (async () => {
      const w = (await get(`https://api.npmjs.org/downloads/point/last-week/${site.pkg}`)) as { downloads?: number; end?: string };
      if (typeof w.downloads !== "number" || !w.end) return;
      setWeekly(w.downloads);
      setLive(true);
      const first = (stats.daily as Day[] | null)?.[0]?.[0] ?? "2026-11-22";
      const d = (await get(`https://api.npmjs.org/downloads/range/${first}:${w.end}/${site.pkg}`)) as { downloads?: { day: string; downloads: number }[] };
      if (!Array.isArray(d.downloads)) return;
      const days = d.downloads.map((x) => [x.day, x.downloads] as Day);
      setDaily(days);
      try {
        localStorage.setItem(KEY, JSON.stringify({ weekly: w.downloads, daily: days, t: Date.now() } satisfies Cached));
      } catch {}
    })().catch(() => {});
    return () => ctrl.abort();
  }, []);

  return { weekly, daily, live };
}
