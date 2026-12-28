import { MacWindow } from "@/components/terminal/mac-window";
import { type Frame, Screen } from "@/components/terminal/screen";
import heroDark from "@/data/frames/hero-dark.json";
import heroLight from "@/data/frames/hero-light.json";
import models from "@/data/frames/models.json";
import pickers from "@/data/frames/pickers.json";
import undoDark from "@/data/frames/undo-dark.json";
import undoLight from "@/data/frames/undo-light.json";

type Pair = { dark: Frame; light?: Frame };
const F = <T,>(x: T) => x as unknown as Record<string, Frame>;
const hd = F(heroDark);
const hl = F(heroLight);
const ud = F(undoDark);
const ul = F(undoLight);
const pk = F(pickers);
const md = F(models);

// Every screen the docs show, by name. All are real captures of the Rylow CLI.
const SHOTS: Record<string, Pair> = {
  welcome: { dark: hd.welcome, light: hl.welcome },
  working: { dark: hd.working, light: hl.working },
  "approval-edit": { dark: hd["approval-edit"], light: hl["approval-edit"] },
  "approval-shell": { dark: hd["approval-shell"], light: hl["approval-shell"] },
  done: { dark: hd.done, light: hl.done },
  "undo-confirm": { dark: ud["undo-confirm"], light: ul["undo-confirm"] },
  undone: { dark: ud.undone, light: ul.undone },
  "model-picker": { dark: pk.model },
  "theme-picker": { dark: pk.theme },
  "slash-menu": { dark: pk.slash },
  "model-free": { dark: md.free },
  "model-local": { dark: md.local },
};

export type ShotName = keyof typeof SHOTS;

/**
 * A captured Rylow screen in a terminal window, for the docs. Shows the light capture in the
 * light site theme when one exists (CSS swaps them, so there is no hydration flash).
 */
export function Shot({
  name,
  caption,
  fromRow = 0,
  rows,
}: {
  name: ShotName;
  caption?: string;
  fromRow?: number;
  rows?: number;
}) {
  const pair = SHOTS[name];
  if (!pair) throw new Error(`Unknown shot "${name}"`);
  const screen = (frame: Frame, theme: "dark" | "light", cls: string) => (
    <div className={`term-fit ${cls}`}>
      <Screen frame={frame} theme={theme} fromRow={fromRow} rows={rows} />
    </div>
  );
  return (
    <figure className="my-8">
      {pair.light ? (
        <>
          <MacWindow title="rylow" className="only-dark">
            {screen(pair.dark, "dark", "")}
          </MacWindow>
          <MacWindow title="rylow" className="only-light">
            {screen(pair.light, "light", "")}
          </MacWindow>
        </>
      ) : (
        <MacWindow title="rylow" className="mac-window-dark">
          {screen(pair.dark, "dark", "")}
        </MacWindow>
      )}
      {caption && <figcaption className="mt-3 text-[13px] text-ink-3">{caption}</figcaption>}
    </figure>
  );
}
