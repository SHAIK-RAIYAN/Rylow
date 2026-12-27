"use client";

// Placeholder until step 8 (the full cmdk palette). Kept minimal so the shell builds.
export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialQuery?: string;
}) {
  if (!open) return null;
  return (
    <button type="button" className="fixed inset-0 z-50 bg-black/40" onClick={() => onOpenChange(false)}>
      <span className="sr-only">Close</span>
    </button>
  );
}
