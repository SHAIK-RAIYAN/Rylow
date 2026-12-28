import { ogImage, ogSize } from "@/lib/og";

export const dynamic = "force-static";
export const alt = "Rylow, the AI coding agent for your terminal";
export const size = ogSize;
export const contentType = "image/png";

export default function Image() {
  return ogImage({
    title: "Tell your terminal what to build.",
    subtitle: "The open-source AI coding agent. Any model: free, local, or your own key.",
  });
}
