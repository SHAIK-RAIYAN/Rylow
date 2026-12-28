import { COMMAND_GROUPS, KEYS } from "@/data/commands";
import { slugify } from "@/data/docs";

/** The slash commands, one table per group; each group heading is an h2 for the TOC. */
export function CommandTable() {
  return (
    <>
      {COMMAND_GROUPS.map((g) => (
        <section key={g.id}>
          <h2 id={slugify(g.title)}>
            {g.title}
            <a href={`#${slugify(g.title)}`} className="heading-anchor" aria-label="Link to this section">
              #
            </a>
          </h2>
          <div className="docs-scroll my-6 overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Command</th>
                  <th>What it does</th>
                </tr>
              </thead>
              <tbody>
                {g.commands.map((c) => (
                  <tr key={c.cmd}>
                    <td>
                      <code>{c.cmd}</code>
                      {c.args && <span className="ml-1.5 font-mono text-[13px] text-ink-3">{c.args}</span>}
                    </td>
                    <td>
                      {c.what}
                      {c.alias && (
                        <span className="text-ink-3">
                          {" "}
                          (also <code>{c.alias}</code>)
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

/** Keyboard shortcuts for one situation. */
export function KeyTable({ when }: { when: "prompt" | "working" }) {
  return (
    <div className="docs-scroll my-6 overflow-x-auto">
      <table>
        <thead>
          <tr>
            <th>Keys</th>
            <th>What they do</th>
          </tr>
        </thead>
        <tbody>
          {KEYS.filter((k) => k.when === when).map((k) => (
            <tr key={k.keys.join("+") + k.what}>
              <td>
                <span className="inline-flex gap-1">
                  {k.keys.map((key, i) => (
                    <kbd
                      // biome-ignore lint/suspicious/noArrayIndexKey: keys of one fixed shortcut
                      key={i}
                      className="inline-grid min-w-[1.6em] place-items-center rounded-[5px] border border-line-strong px-1.5 font-mono text-[12px] leading-[1.6] text-ink"
                    >
                      {key}
                    </kbd>
                  ))}
                </span>
              </td>
              <td>{k.what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
