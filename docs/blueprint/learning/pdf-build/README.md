# Regenerating LEARNING_GUIDE.pdf

Everything here is free and local. It needs Node ≥ 22 and Microsoft Edge or Google Chrome (version 131 or later, for page-number margin boxes).

```bash
cd learning/pdf-build
npm init -y && npm i marked@18.2.0 mermaid@12.3.0      # mermaid is used from node_modules, offline
node build-pdf.mjs ../LEARNING_GUIDE.md guide.html ../LEARNING_PATH.md ../GLOSSARY.md
# Windows (Edge):
"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --headless=new --disable-gpu --no-pdf-header-footer --virtual-time-budget=90000 --allow-file-access-from-files --print-to-pdf=..\LEARNING_GUIDE.pdf guide.html
# macOS/Linux (Chrome/Chromium): same flags with the chrome/chromium binary
```

To check every Mermaid diagram in the blueprint: run `node check-mermaid.mjs ../.. mm.html`, then open `mm.html` (or run it headless with `--dump-dom`). It prints `ALL OK` or one `FAIL` line per broken diagram.

Generated on 2026-11-15 with Edge 157: 87 pages, a "page N of 87" footer on every page, and 9/9 diagrams rendered.
