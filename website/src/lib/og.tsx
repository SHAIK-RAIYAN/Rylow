import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { LETTERS } from "@/components/brand/logo";

export const ogSize = { width: 1200, height: 630 };

const font = (dir: string, file: string) =>
  readFile(path.join(process.cwd(), "node_modules/geist/dist/fonts", dir, file));

/**
 * The share card, rendered at build time: the pixel wordmark, one line of what Rylow is, and
 * the command to try it. Docs pages pass their own title and summary.
 */
export async function ogImage({ title, subtitle }: { title: string; subtitle: string }) {
  const [sans, sansRegular, mono] = await Promise.all([
    font("geist-sans", "Geist-SemiBold.ttf"),
    font("geist-sans", "Geist-Regular.ttf"),
    font("geist-mono", "GeistMono-Regular.ttf"),
  ]);
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "72px 80px",
        background: "#09090b",
        color: "#fafafa",
        fontFamily: "Geist",
      }}
    >
      <svg width="336" height="60" viewBox="0 0 112 20" shapeRendering="crispEdges">
        <path fill="#fafafa" d={LETTERS} />
        <path fill="#9d7cff" d="M108 16h4v4h-4z" />
      </svg>
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div style={{ fontSize: 68, fontWeight: 600, lineHeight: 1.05, letterSpacing: "-0.035em", maxWidth: 960 }}>{title}</div>
        <div style={{ fontSize: 30, fontWeight: 400, color: "#a1a1aa", maxWidth: 900 }}>{subtitle}</div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 16, fontFamily: "Geist Mono", fontSize: 26, color: "#a1a1aa" }}>
        <span style={{ color: "#71717a" }}>$</span>
        <span style={{ color: "#fafafa" }}>npx</span>
        <span style={{ color: "#9d7cff" }}>@rylow-ai/cli</span>
      </div>
    </div>,
    {
      ...ogSize,
      fonts: [
        { name: "Geist", data: sans, weight: 600, style: "normal" },
        { name: "Geist", data: sansRegular, weight: 400, style: "normal" },
        { name: "Geist Mono", data: mono, weight: 400, style: "normal" },
      ],
    },
  );
}
