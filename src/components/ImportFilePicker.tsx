import { useId, useState, type Ref } from "react";
import { formatFileSize } from "../lib/fileDetails";

function matchesAccept(file: File, accept: string): boolean {
  const tokens = accept
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  return tokens.some((token) => {
    if (token.startsWith(".")) return name.endsWith(token);
    if (token.endsWith("/*")) return mime.startsWith(token.slice(0, -1));
    return mime === token;
  });
}

export function ImportFilePicker({
  ref,
  accept,
  label,
  help,
  busy,
  maxBytes,
  onFile,
}: {
  ref?: Ref<HTMLInputElement>;
  accept: string;
  label: string;
  help: string;
  busy: boolean;
  /** Optional client-side size limit reported immediately before parsing. */
  maxBytes?: number | undefined;
  onFile: (file: File) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const [rejectError, setRejectError] = useState("");
  const labelId = useId();
  const helpId = useId();
  const errorId = useId();

  function pick(file: File | undefined) {
    if (!file || busy) return;
    if (!matchesAccept(file, accept)) {
      setRejectError(
        `“${file.name}” is not a supported file type. Choose ${accept}.`,
      );
      return;
    }
    if (maxBytes && file.size > maxBytes) {
      setRejectError(
        `“${file.name}” is ${formatFileSize(file.size)}, above the ${formatFileSize(maxBytes)} limit.`,
      );
      return;
    }
    setRejectError("");
    onFile(file);
  }

  return (
    <div className="roster-dropzone-wrap">
      <div
        className={`roster-dropzone${dragOver ? " is-dragover" : ""}${busy ? " is-disabled" : ""}`}
        onDragEnter={() => {
          if (!busy) setDragOver(true);
        }}
        onDragLeave={(e) => {
          // Moving onto a child also fires dragleave.
          if (!(
            e.relatedTarget instanceof Node &&
            e.currentTarget.contains(e.relatedTarget)
          ))
            setDragOver(false);
        }}
        onDrop={() => setDragOver(false)}
      >
        <input
          ref={ref}
          type="file"
          className="roster-dropzone-input"
          aria-labelledby={labelId}
          aria-describedby={rejectError ? `${helpId} ${errorId}` : helpId}
          aria-invalid={rejectError ? true : undefined}
          disabled={busy}
          accept={accept}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // The same file can be chosen again after a failed read.
            e.target.value = "";
            setDragOver(false);
            pick(file);
          }}
        />
        <div className="roster-dropzone-copy" aria-hidden="true">
          <strong id={labelId}>{label}</strong>
          <span id={helpId}>{help}</span>
        </div>
      </div>
      {rejectError && (
        <p id={errorId} className="field-error" role="alert">
          {rejectError}
        </p>
      )}
    </div>
  );
}
