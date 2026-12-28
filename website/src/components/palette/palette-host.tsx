"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { onOpenCommandPalette } from "./palette-bus";

// The palette (cmdk + its index) loads on first use: ⌘K / Ctrl+K, "/" or a Search button.
const CommandPalette = dynamic(() => import("./command-palette").then((m) => m.CommandPalette), {
  ssr: false,
});

export function CommandPaletteHost() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]");
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setLoaded(true);
        setOpen((o) => !o);
      } else if (e.key === "/" && !typing && !open) {
        e.preventDefault();
        setLoaded(true);
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    const off = onOpenCommandPalette((q) => {
      setQuery(q);
      setLoaded(true);
      setOpen(true);
    });
    return () => {
      window.removeEventListener("keydown", onKey);
      off();
    };
  }, [open]);

  if (!loaded) return null;
  return <CommandPalette open={open} onOpenChange={setOpen} initialQuery={query} />;
}
