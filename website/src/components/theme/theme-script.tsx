// Runs before first paint so the page never flashes the wrong theme. The choice is stored as
// "light" | "dark" | "system"; "system" follows prefers-color-scheme.
const script = `(()=>{try{var s=localStorage.getItem("theme");var d=s==="dark"||(s!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light"}catch(e){document.documentElement.dataset.theme="dark"}document.documentElement.classList.add("js")})()`;

export function ThemeScript() {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: static inline script, no user input
  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}
