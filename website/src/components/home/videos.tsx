"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { IconPause, IconPlay } from "@/components/icons";
import { Tabs } from "@/components/install/tabs";
import { Reveal, Words } from "@/components/motion/reveal";
import { asset } from "@/lib/site";

type Id = "trailer" | "quickstart";
const VIDEOS: Record<Id, { label: string; title: string; poster: string; hd: string; sd: string; length: string }> = {
  trailer: {
    label: "Trailer",
    title: "Rylow in 36 seconds",
    poster: "/video/trailer-poster.jpg",
    hd: "/video/trailer-1080.mp4",
    sd: "/video/trailer-720.mp4",
    length: "0:36",
  },
  quickstart: {
    label: "Quick start",
    title: "From the site to a fixed test",
    poster: "/video/quickstart-poster.jpg",
    hd: "/video/quickstart-1080.mp4",
    sd: "/video/quickstart-720.mp4",
    length: "0:38",
  },
};

/**
 * The two films: the trailer and the quick start. Both are silent, so they play muted on their
 * own while on screen and pause when they leave; nothing downloads until the section is near.
 * Phones get the 720p file. Reduced motion shows the poster and waits for a click. Every frame is
 * real: the site, npm's output and the Rylow CLI (with its scripted demo model).
 */
export function Videos() {
  const [id, setId] = useState<Id>("trailer");
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [near, setNear] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const inView = useRef(false);
  const auto = useRef(true);

  // Load only when the section is close; play only while it is actually on screen.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    auto.current = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const nearIo = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), { rootMargin: "600px 0px" });
    const viewIo = new IntersectionObserver(
      ([e]) => {
        inView.current = e.isIntersecting;
        const v = video.current;
        if (!v) return;
        if (e.isIntersecting && auto.current) v.play().catch(() => {});
        else v.pause();
      },
      { threshold: 0.5 },
    );
    nearIo.observe(el);
    viewIo.observe(el);
    return () => {
      nearIo.disconnect();
      viewIo.disconnect();
    };
  }, []);

  // Switching films starts the new one from the top, playing if the section is in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the film changes
  useEffect(() => {
    const v = video.current;
    if (!v || !near) return;
    v.load();
    setProgress(0);
    if (inView.current && auto.current) v.play().catch(() => {});
  }, [id, near]);

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    auto.current = v.paused; // a manual pause sticks until the reader plays again
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, []);

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const v = video.current;
    if (!v || !v.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    v.currentTime = ((e.clientX - r.left) / r.width) * v.duration;
  };

  const film = VIDEOS[id];
  return (
    <section aria-labelledby="videos" className="pt-36 max-sm:pt-24">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <Reveal as="h2" className="reveal-words text-headline leading-[1.05] font-semibold tracking-[-0.035em] text-ink max-sm:text-[2rem]">
          <span id="videos" className="relative -top-24 block" aria-hidden="true" />
          <Words text="Watch it work." />
        </Reveal>
        <Tabs
          items={(Object.keys(VIDEOS) as Id[]).map((k) => ({ id: k, label: VIDEOS[k].label }))}
          value={id}
          onChange={setId}
          label="Choose a film"
          idPrefix="film"
        />
      </div>

      <div ref={frame} className="video-frame group relative mt-8 overflow-hidden rounded-2xl">
        <video
          ref={video}
          key={id}
          className="block aspect-video w-full bg-[#0b0b12]"
          poster={asset(film.poster)}
          muted
          playsInline
          loop
          preload="none"
          aria-label={film.title}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            if (v.duration) setProgress(v.currentTime / v.duration);
          }}
        >
          {near && (
            <>
              <source src={asset(film.sd)} type="video/mp4" media="(max-width: 767px)" />
              <source src={asset(film.hd)} type="video/mp4" />
            </>
          )}
        </video>

        <div className="video-controls">
          <button type="button" onClick={toggle} className="video-play pressable" aria-label={playing ? "Pause" : "Play"}>
            {playing ? <IconPause size={16} /> : <IconPlay size={16} />}
          </button>
          <div
            className="video-track"
            onClick={seek}
            onKeyDown={(e) => {
              const v = video.current;
              if (!v) return;
              if (e.key === "ArrowRight") v.currentTime = Math.min(v.duration, v.currentTime + 2);
              if (e.key === "ArrowLeft") v.currentTime = Math.max(0, v.currentTime - 2);
            }}
            role="slider"
            tabIndex={0}
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <span className="video-fill" style={{ transform: `scaleX(${progress})` }} />
          </div>
          <span className="tabular font-mono text-[12px] text-white/70">{film.length}</span>
        </div>
      </div>
      <p className="mt-3 text-[12.5px] text-ink-3">
        {film.title}. Real Rylow, recorded in the terminal; the model is a scripted demo.
      </p>
    </section>
  );
}
