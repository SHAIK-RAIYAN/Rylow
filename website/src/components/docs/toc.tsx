"use client";

import { useEffect, useState } from "react";

/**
 * "On this page": the page's h2s, with the one being read marked. It is pinned beside the article
 * (self-start, so the grid does not stretch it and sticky has room to work). A heading becomes
 * current once it rises above the middle of the screen (45%); at the bottom of the page the last one
 * wins.
 */
export function Toc({ sections }: { sections: { id: string; title: string }[] }) {
  const [active, setActive] = useState<string | undefined>(sections[0]?.id);

  useEffect(() => {
    const update = () => {
      const line = window.innerHeight * 0.45;
      let current: string | undefined = sections[0]?.id;
      for (const s of sections) {
        const el = document.getElementById(s.id);
        if (el && el.getBoundingClientRect().top <= line) current = s.id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        current = sections.at(-1)?.id;
      }
      setActive(current);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [sections]);

  if (sections.length < 2) return null;
  return (
    <nav aria-label="On this page" className="sticky top-[88px] hidden self-start xl:block">
      <p className="text-[12.5px] font-medium text-ink-3">On this page</p>
      <ul className="mt-3 flex flex-col border-l border-line">
        {sections.map((s) => (
          <li key={s.id}>
            <a
              href={`#${s.id}`}
              aria-current={active === s.id ? "location" : undefined}
              className={`-ml-px block border-l py-1.5 pl-3 text-[13px] transition-colors duration-200 ${
                active === s.id ? "border-ink text-ink" : "border-transparent text-ink-3 hover:text-ink-2"
              }`}
            >
              {s.title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
