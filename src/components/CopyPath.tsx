import { useEffect, useState } from "react";
import { CheckIcon, CloseIcon } from "./icons";
import { useAnnouncement } from "../lib/announce";

const COPY_FAILED = "Couldn’t copy. Select the text and press Ctrl+C.";

function CopyIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </svg>
  );
}

export function CopyPath({
  path,
  label = "Copy path",
}: {
  path: string;
  label?: string;
}) {
  return (
    <CopyButton key={path} text={path} label={label} copied="Path copied" />
  );
}

export function CopyButton({
  text,
  label,
  copied,
  announcement = copied,
  className = "btn btn-sm",
  title,
  iconOnly = false,
  ariaLabel,
}: {
  text: string;
  label: string;
  copied: string;
  announcement?: string;
  className?: string;
  title?: string;
  iconOnly?: boolean;
  ariaLabel?: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [attempt, setAttempt] = useState(0);
  const [held, setHeld] = useState(false);
  const [prevText, setPrevText] = useState(text);

  if (text !== prevText) {
    setPrevText(text);
    setStatus("idle");
  }

  useEffect(() => {
    if (status !== "copied" || held) return;
    const timer = window.setTimeout(() => setStatus("idle"), 4000);
    return () => window.clearTimeout(timer);
  }, [status, attempt, held]);

  useAnnouncement(
    status === "copied" ? announcement : status === "failed" ? COPY_FAILED : "",
    "polite",
    attempt,
  );

  async function copy() {
    setAttempt((n) => n + 1);
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  const fallbackRows = Math.min(6, Math.max(2, text.split("\n").length));

  return (
    <>
      <button
        type="button"
        className={className}
        title={status === "copied" ? copied : (title ?? label)}
        aria-label={iconOnly ? (ariaLabel ?? title ?? label) : ariaLabel}
        onMouseEnter={() => setHeld(true)}
        onMouseLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)}
        onBlur={() => setHeld(false)}
        onClick={() => void copy()}
      >
        {iconOnly ? (
          status === "copied" ? (
            <CheckIcon />
          ) : (
            <CopyIcon />
          )
        ) : status === "copied" ? (
          copied
        ) : (
          label
        )}
      </button>
      {status === "failed" && (
        <div className="copy-fallback">
          <div className="copy-fallback-head">
            <span>{COPY_FAILED}</span>
            <button
              type="button"
              className="btn btn-sm btn-quiet modal-close-btn"
              aria-label="Dismiss copy box"
              title="Dismiss"
              onClick={() => setStatus("idle")}
            >
              <CloseIcon />
            </button>
          </div>
          <textarea
            readOnly
            aria-label={label}
            value={text}
            rows={fallbackRows}
            onFocus={(event) => event.target.select()}
          />
        </div>
      )}
    </>
  );
}
