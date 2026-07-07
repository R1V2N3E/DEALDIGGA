"use client";

import { useEffect } from "react";

/**
 * Esc closes open evidence/source popovers (ux charter §1.1) and light-
 * dismiss on outside click. The popovers are native <details> elements
 * (lazy, server-renderable); this shim adds the two dismissal behaviors
 * the charter requires without client-ifying the popover components.
 */
export function PopoverEscape() {
  useEffect(() => {
    function openDetails(): HTMLDetailsElement[] {
      // Only floating popovers ([data-popover]) — structural details
      // (pillar disclosures) keep their expand state.
      return [...document.querySelectorAll<HTMLDetailsElement>("details[data-popover][open]")];
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      const open = openDetails();
      if (open.length === 0) return;
      for (const d of open) d.open = false;
      e.stopPropagation(); // first Esc closes popovers; a second one may clear selection etc.
    }
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Element | null;
      for (const d of openDetails()) {
        if (!target || !d.contains(target)) d.open = false;
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);
  return null;
}
