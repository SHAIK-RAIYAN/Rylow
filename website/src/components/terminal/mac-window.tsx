import type { ReactNode } from "react";

/**
 * A macOS-style terminal window: traffic lights, centred title, the Rylow theme ground.
 * Geometry follows macOS Terminal (12px corners, 30px title bar, 12px lights 8px apart).
 * Colours come from html[data-theme] in CSS (terminal.css), so it needs no theme prop.
 */
export function MacWindow({
  title,
  children,
  className = "",
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`mac-window ${className}`}>
      <div className="mac-titlebar">
        <span className="flex gap-2" aria-hidden="true">
          <span className="mac-light bg-[#ff5f57]" />
          <span className="mac-light bg-[#febc2e]" />
          <span className="mac-light bg-[#28c840]" />
        </span>
        <span className="mac-title">{title}</span>
      </div>
      {children}
    </div>
  );
}
