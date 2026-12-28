"use client";

import dynamic from "next/dynamic";

// Agentation (design review annotations) in development only. The import sits behind a build-time
// NODE_ENV check, so production bundles never include it.
export const DevAgentation =
  process.env.NODE_ENV === "development"
    ? dynamic(() => import("agentation").then((m) => m.Agentation), { ssr: false })
    : () => null;
