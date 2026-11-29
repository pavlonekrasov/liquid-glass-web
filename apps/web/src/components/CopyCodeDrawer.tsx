"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  exportFilename,
  generateLabCode,
  generateLabPrompt,
  type ExportableLabConfig,
  type ExportFormat,
  type ExportScope,
} from "../lib/labExport";
import "./CopyCodeDrawer.css";

export type { ExportableLabConfig } from "../lib/labExport";

interface Option<T extends string> {
  readonly id: T;
  readonly label: string;
}

const EXPORT_FORMATS: readonly Option<ExportFormat>[] = [
  { id: "tsx", label: "TSX" },
  { id: "jsx", label: "JSX" },
  { id: "prompt", label: "Prompt" },
];

const EXPORT_SCOPES: readonly Option<ExportScope>[] = [
  { id: "material", label: "Material only" },
  { id: "scene", label: "Full scene" },
];

/** Arrow, Home and End keys move through a row (or radio group) of options; returns the next index or null. */
function rovingIndex(key: string, index: number, count: number, includeVertical = false): number | null {
  if (key === "ArrowRight" || (includeVertical && key === "ArrowDown")) return (index + 1) % count;
  if (key === "ArrowLeft" || (includeVertical && key === "ArrowUp")) return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Writes text to the clipboard, falling back to an off-screen textarea when navigator.clipboard is blocked. */
async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback (non-HTTPS origins, restricted permissions).
  }
  const active = document.activeElement as HTMLElement | null;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  active?.focus?.();
  return ok;
}

export function CopyCodeDrawer({
  open,
  config,
  onClose,
}: {
  open: boolean;
  config: ExportableLabConfig;
  onClose: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [format, setFormat] = useState<ExportFormat>("tsx");
  const [scope, setScope] = useState<ExportScope>("material");
  const dialogRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLPreElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const formatRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const scopeRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const isPrompt = format === "prompt";
  const output = isPrompt ? generateLabPrompt(config, scope) : generateLabCode(config, format, scope);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  // Reset copy feedback whenever the dialog opens/closes or the exported text changes.
  useEffect(() => {
    setCopyStatus("idle");
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [open, output]);

  // Reset code scroll to top whenever the user switches format/scope or reopens the dialog.
  useEffect(() => {
    if (!open || !codeRef.current) return;
    codeRef.current.scrollTop = 0;
    codeRef.current.scrollLeft = 0;
  }, [open, format, scope]);

  // The lab passes a new onClose on every render, and it re-renders while the dialog is open. Reading it from a
  // ref keeps the effect below tied to `open` alone, so focus isn't pulled back to the dialog on each render.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // Move focus into the dialog, keep Tab inside it, isolate underlying shortcuts, close on Escape, and restore focus.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      // Prevent global single-key lab/DialKit shortcuts (h, p, m) from firing behind the modal.
      if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.stopPropagation();
        return;
      }
      const dialog = dialogRef.current;
      if (e.key !== "Tab" || !dialog) return;
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]), [tabindex="0"]'),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const outside = !dialog.contains(active);
      if (e.shiftKey && (active === first || active === dialog || outside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || outside)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const resetCopied = () => {
    setCopyStatus("idle");
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  const selectFormat = (next: ExportFormat) => {
    setFormat(next);
    resetCopied();
  };

  const selectScope = (next: ExportScope) => {
    setScope(next);
    resetCopied();
  };

  const handleFormatKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = rovingIndex(e.key, index, EXPORT_FORMATS.length, false);
    if (next === null) return;
    e.preventDefault();
    selectFormat(EXPORT_FORMATS[next].id);
    formatRefs.current[next]?.focus();
  };

  const handleScopeKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = rovingIndex(e.key, index, EXPORT_SCOPES.length, true);
    if (next === null) return;
    e.preventDefault();
    selectScope(EXPORT_SCOPES[next].id);
    scopeRefs.current[next]?.focus();
  };

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(output);
    setCopyStatus(ok ? "copied" : "failed");
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyStatus("idle");
      copyTimerRef.current = null;
    }, 1800);
  };

  return (
    <div className="lab-drawer-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="lab-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lab-export-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lab-drawer__head">
          <div className="lab-drawer__title">
            <h2 id="lab-export-title">Export</h2>
            <span className="lab-drawer__filename">{exportFilename(scope, format)}</span>
          </div>
          <div className="lab-drawer__actions">
            <button
              type="button"
              className="lab-drawer__btn lab-drawer__btn--primary"
              onClick={handleCopy}
            >
              {copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Copy failed" : "Copy"}
            </button>
            <button type="button" className="lab-drawer__btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        <div className="lab-drawer__bar">
          <div className="lab-drawer__tabs" role="tablist" aria-label="Format">
            {EXPORT_FORMATS.map((option, idx) => {
              const isSelected = option.id === format;
              return (
                <button
                  key={option.id}
                  ref={(el) => {
                    formatRefs.current[idx] = el;
                  }}
                  id={`lab-export-tab-${option.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls="lab-export-code"
                  tabIndex={isSelected ? 0 : -1}
                  className={`lab-drawer__tab${isSelected ? " is-active" : ""}`}
                  onClick={() => selectFormat(option.id)}
                  onKeyDown={(e) => handleFormatKeyDown(e, idx)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <div className="lab-drawer__tabs" role="radiogroup" aria-label="What to export">
            {EXPORT_SCOPES.map((option, idx) => {
              const isSelected = option.id === scope;
              return (
                <button
                  key={option.id}
                  ref={(el) => {
                    scopeRefs.current[idx] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  className={`lab-drawer__tab lab-drawer__tab--scope${isSelected ? " is-active" : ""}`}
                  onClick={() => selectScope(option.id)}
                  onKeyDown={(e) => handleScopeKeyDown(e, idx)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        <pre
          ref={codeRef}
          id="lab-export-code"
          className={`lab-drawer__code${isPrompt ? " lab-drawer__code--prose" : ""}`}
          role="tabpanel"
          tabIndex={0}
          aria-labelledby={`lab-export-tab-${format}`}
        >
          <code>{output}</code>
        </pre>
        <span className="sr-only" role="status" aria-live="polite">
          {copyStatus === "copied"
            ? "Copied to clipboard."
            : copyStatus === "failed"
              ? "Could not copy to clipboard."
              : ""}
        </span>
      </div>
    </div>
  );
}
