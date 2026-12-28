"use client";

import { Command } from "cmdk";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { IconArrowUpRight, IconBook, IconCheck, IconCopy, IconGitHub, IconSearch, IconTerminal } from "@/components/icons";
import { useTheme } from "@/components/theme/use-theme";
import { COMMAND_GROUPS } from "@/data/commands";
import { DOCS, docHref } from "@/data/docs";
import { installCommands, site } from "@/lib/site";
import "./palette.css";

// Every search word must start a word in the item (so "undo" never matches "Security").
// Earlier hits score higher; cmdk then sorts groups by their best item.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function filter(value: string, search: string, keywords?: string[]) {
  // Text after " · " only keeps values unique (the parent page); it is not searched.
  const hay = `${value.split(" · ")[0]} ${keywords?.join(" ") ?? ""}`.toLowerCase();
  let score = 1;
  for (const w of search.toLowerCase().trim().split(/\s+/).filter(Boolean)) {
    const at = hay.search(new RegExp(`(^|[\\s/@-])${escape(w)}`));
    if (at < 0) return 0;
    score -= at / 1000;
  }
  return score;
}

const HOME_SECTIONS = [
  { id: "models", title: "Bring any model" },
  { id: "asks-first", title: "It asks before it acts" },
  { id: "voice", title: "Voice input" },
  { id: "themes", title: "Themes" },
  { id: "more", title: "Sub-agents, MCP, sessions, CI" },
  { id: "open-source", title: "Open source" },
];

function Item({
  value,
  keywords,
  onSelect,
  icon,
  children,
  hint,
}: {
  value: string;
  keywords?: string[];
  onSelect: () => void;
  icon: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <Command.Item value={value} keywords={keywords} onSelect={onSelect} className="cmdk-item">
      <span className="cmdk-icon">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="cmdk-hint">{hint}</span>}
    </Command.Item>
  );
}

/**
 * ⌘K / Ctrl+K palette for the whole site (owner brief K7): pages, every docs section, every
 * Rylow slash command, and site actions. Opened often, so it opens and closes instantly
 * (Emil Kowalski: no animation on keyboard-triggered, high-frequency UI).
 */
export function CommandPalette({
  open,
  onOpenChange,
  initialQuery = "",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialQuery?: string;
}) {
  const router = useRouter();
  const { toggle } = useTheme();
  const [query, setQuery] = useState(initialQuery);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setCopied(null);
    }
  }, [open, initialQuery]);

  const close = () => onOpenChange(false);
  const go = (href: string) => {
    close();
    if (href.startsWith("http")) window.open(href, "_blank", "noopener");
    else router.push(href);
  };
  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {}
    setCopied(id);
    window.setTimeout(close, 650);
  };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Search Rylow"
      className="cmdk-dialog"
      overlayClassName="cmdk-overlay"
      filter={filter}
      loop
    >
      <div className="flex items-center gap-2.5 border-b border-line px-4">
        <IconSearch size={16} className="shrink-0 text-ink-3" />
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Search docs, commands and actions"
          className="h-12 w-full bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
        />
        <kbd className="shrink-0 rounded-[5px] border border-line px-1.5 py-px font-mono text-[11px] text-ink-3">Esc</kbd>
      </div>

      <Command.List className="cmdk-list" data-lenis-prevent>
        <Command.Empty className="px-4 py-10 text-center text-[14px] text-ink-3">
          Nothing found. Try “install”, “/undo” or “voice”.
        </Command.Empty>

        <Command.Group heading="Actions">
          {installCommands.map((c) => (
            <Item
              key={c.id}
              value={`copy install ${c.label}`}
              keywords={["install", "copy", c.label, "command"]}
              onSelect={() => copy(c.id, c.command)}
              icon={copied === c.id ? <IconCheck size={15} className="text-teal" data-drawn="true" /> : <IconCopy size={15} />}
              hint={<code className="font-mono">{c.command}</code>}
            >
              {copied === c.id ? "Copied" : `Copy the ${c.label} install command`}
            </Item>
          ))}
          <Item value="switch theme" keywords={["dark", "light", "theme", "mode"]} onSelect={() => { toggle(); close(); }} icon={<IconTerminal size={15} />}>
            Switch between light and dark
          </Item>
          <Item value="github" keywords={["source", "code", "repository"]} onSelect={() => go(site.repo)} icon={<IconGitHub size={15} />} hint={<IconArrowUpRight size={12} />}>
            Open the code on GitHub
          </Item>
          <Item value="npm package" keywords={["npm", "package", "registry"]} onSelect={() => go(site.npm)} icon={<IconArrowUpRight size={15} />}>
            Open the npm package
          </Item>
        </Command.Group>

        <Command.Group heading="On this site">
          <Item value="home" onSelect={() => go("/")} icon={<IconArrowUpRight size={15} />}>Home</Item>
          <Item value="about" onSelect={() => go("/about/")} icon={<IconArrowUpRight size={15} />}>About</Item>
          {HOME_SECTIONS.map((s) => (
            <Item key={s.id} value={`${s.title} · home`} onSelect={() => go(`/#${s.id}`)} icon={<IconArrowUpRight size={15} />} hint="Home">
              {s.title}
            </Item>
          ))}
        </Command.Group>

        <Command.Group heading="Docs">
          {DOCS.map((d) => (
            <Item key={d.slug} value={`${d.title} · docs`} keywords={[d.summary]} onSelect={() => go(docHref(d.slug))} icon={<IconBook size={15} />} hint={d.group}>
              {d.title}
            </Item>
          ))}
          {DOCS.flatMap((d) =>
            d.sections.map((s) => (
              <Item
                key={`${d.slug}-${s.id}`}
                value={`${s.title} · ${d.title}`}
                onSelect={() => go(docHref(d.slug, s.id))}
                icon={<span className="block size-[15px]" />}
                hint={d.title}
              >
                {s.title}
              </Item>
            )),
          )}
        </Command.Group>

        <Command.Group heading="Rylow commands">
          {COMMAND_GROUPS.flatMap((g) =>
            g.commands.map((c) => (
              <Item
                key={c.cmd}
                value={`${c.cmd} ${c.what} · cmd`}
                keywords={c.alias ? [c.alias] : undefined}
                onSelect={() => go(docHref("commands", g.id))}
                icon={<IconTerminal size={15} />}
                hint={c.what}
              >
                <code className="font-mono text-[13.5px]">{c.cmd}</code>
                {c.args && <code className="ml-1.5 font-mono text-[12.5px] text-ink-3">{c.args}</code>}
              </Item>
            )),
          )}
        </Command.Group>
      </Command.List>

      <div className="flex items-center gap-4 border-t border-line px-4 py-2.5 text-[12px] text-ink-3">
        <span><kbd className="cmdk-kbd">↑</kbd><kbd className="cmdk-kbd">↓</kbd> to move</span>
        <span><kbd className="cmdk-kbd">↵</kbd> to open</span>
        <span className="ml-auto">Rylow</span>
      </div>
    </Command.Dialog>
  );
}
