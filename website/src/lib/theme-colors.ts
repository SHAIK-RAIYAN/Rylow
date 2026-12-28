export type Rgb = [number, number, number];
export type Palette = { ink: Rgb; violet: Rgb; bg: Rgb; dark: boolean };

/** Reads the live theme's --ink, --violet and --bg as RGB. */
export function readPalette(): Palette {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const rgb = (v: string): Rgb => {
    probe.style.color = `var(${v})`;
    const color = getComputedStyle(probe).color;
    // oklch() and color() values are resolved to RGB through a 1 x 1 canvas.
    if (!color.startsWith("rgb")) {
      const c = document.createElement("canvas").getContext("2d");
      if (c) {
        c.fillStyle = color;
        c.fillRect(0, 0, 1, 1);
        const d = c.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2]];
      }
    }
    const m = color.match(/[\d.]+/g) ?? ["0", "0", "0"];
    return [Number(m[0]), Number(m[1]), Number(m[2])];
  };
  const ink = rgb("--ink");
  const violet = rgb("--violet");
  const bg = rgb("--bg");
  probe.remove();
  return { ink, violet, bg, dark: ink[0] > 128 };
}

/** Calls back when the theme changes (class or data-theme on <html>, or the OS preference). */
export function onThemeChange(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", cb);
  return () => {
    mo.disconnect();
    mq.removeEventListener("change", cb);
  };
}
