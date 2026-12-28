// Draws captured Rylow terminal frames (rows of colour runs) as HTML, the same way the website's
// Screen component does: box and block characters are CSS-drawn cells, other non-ASCII glyphs sit
// in fixed 1ch cells. `player(el, frames)` shows the last frame at or before a time in ms; it is a
// pure function of that time, so any timeline seek renders the same picture.
window.RylowTerm = (() => {
  const DRAWN = {
    "─": "h", "━": "h", "│": "v", "┃": "v",
    "╭": "tl", "╮": "tr", "╰": "bl", "╯": "br",
    "┌": "tl sq", "┐": "tr sq", "└": "bl sq", "┘": "br sq",
    "├": "v vr", "┤": "v vl", "┬": "h hd", "┴": "h hu", "┼": "h v",
    "⎿": "elbow", "█": "full", "▀": "top", "▄": "bot", "▌": "left", "▐": "right",
  };
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function cells(text) {
    if (/^[\x20-\x7e]*$/.test(text)) return esc(text);
    let out = "";
    let ascii = "";
    for (const ch of text) {
      const c = ch.codePointAt(0);
      if (c >= 0x20 && c <= 0x7e) {
        ascii += ch;
        continue;
      }
      if (ascii) {
        out += esc(ascii);
        ascii = "";
      }
      const d = DRAWN[ch];
      out += d ? `<span class="tc tc-d ${d}"></span>` : `<span class="tc">${esc(ch)}</span>`;
    }
    return out + (ascii ? esc(ascii) : "");
  }
  function style(r) {
    let s = "";
    if (r.fg && r.fg[0] === "#") s += `color:${r.fg};`;
    if (r.bg && r.bg[0] === "#") s += `background:${r.bg};`;
    if (r.b) s += "font-weight:600;";
    if (r.d) s += "opacity:.62;";
    if (r.i) s += "font-style:italic;";
    if (r.u) s += "text-decoration:underline;";
    return s;
  }
  function html(lines) {
    return lines
      .map((row) => `<div class="term-row">${row.map((r) => {
        const s = style(r);
        return s ? `<span style="${s}">${cells(r.t)}</span>` : cells(r.t);
      }).join("")}</div>`)
      .join("");
  }
  function player(el, frames) {
    let cur = -1;
    return {
      at(ms) {
        let lo = 0;
        let hi = frames.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (frames[mid].t <= ms) lo = mid;
          else hi = mid - 1;
        }
        if (lo !== cur) {
          cur = lo;
          el.innerHTML = html(frames[lo].lines);
        }
      },
    };
  }
  return { html, player };
})();
