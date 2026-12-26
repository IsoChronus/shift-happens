import { useEffect, useRef, useState } from "react";
import { useAnnouncement } from "../lib/announce";
import { describeError } from "../lib/errors";
import {
  applyDatabaseRestore,
  beginBackupTask,
  chooseRestoreSource,
  discardRestorePreview,
  stageDatabaseRestore,
  type RestorePreview,
} from "../lib/backup";
import { unreachableResult, type AppError } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { useWriteGuard } from "./useWindowDraft";

/** Choosing, checking and confirming a backup to restore. The backend checks a
 * copy first, and the next startup installs that copy. */
export function useRestore() {
  const [phase, setPhase] = useState<
    "idle" | "checking" | "confirm" | "restoring" | "restarting"
  >("idle");
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [failure, setFailure] = useState<AppError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useWriteGuard(
    phase === "checking" || phase === "restoring" || phase === "restarting",
    phase === "checking" ? "the backup check" : "the restore",
    !!failure || !!notice,
  );
  const mounted = useRef(false);
  const staged = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (staged.current) discardRestorePreview(staged.current);
      staged.current = null;
    };
  }, []);
  useAnnouncement(failure && describeError(failure), "assertive", failure);
  useAnnouncement(notice);
  async function choose() {
    const finish = beginBackupTask("checking");
    if (!finish) return;
    setFailure(null);
    setNotice(null);
    try {
      const path = await chooseRestoreSource();
      if (!path || !mounted.current) return;
      setPhase("checking");
      const result = await stageDatabaseRestore(path);
      switch (result.status) {
        case "requires_confirmation":
          if (!mounted.current) {
            discardRestorePreview(result.data.staged_id);
            return;
          }
          staged.current = result.data.staged_id;
          setPreview(result.data);
          setPhase("confirm");
          return;
        case "canceled":
          break;
        case "failure":
        case "blocked":
        case "validation_error":
        case "stale_revision":
          setFailure(result.error);
          break;
        case "success":
        case "no_change":
        case "requires_overwrite":
          setNotice(
            "Something unexpected happened while checking the backup. Nothing was changed.",
          );
          break;
        default:
          unreachableResult(result);
      }
      setPhase("idle");
    } catch (error) {
      setNotice(errorText(error));
      setPhase("idle");
    } finally {
      finish();
    }
  }
  async function confirm() {
    if (!preview || staged.current !== preview.staged_id) return;
    const finish = beginBackupTask("restoring");
    if (!finish) return;
    staged.current = null;
    setPhase("restoring");
    try {
      const result = await applyDatabaseRestore(preview.staged_id);
      // Success keeps the restoring state; the backend restarts the app.
      if (result.status === "success") return;
      // A busy backup can block apply before it consumes the preview.
      if (result.status === "blocked") discardRestorePreview(preview.staged_id);
      setPreview(null);
      if ("error" in result) {
        setFailure(result.error);
        // The data is already closed, so the page stays blocked until the
        // backend restarts the app.
        if (result.error.context.stage === "restarting") {
          setPhase("restarting");
          return;
        }
      } else
        setNotice(
          "Something unexpected happened while restoring. Nothing was changed.",
        );
    } catch (error) {
      discardRestorePreview(preview.staged_id);
      setPreview(null);
      setNotice(errorText(error));
    }
    // Both restart paths above keep the native lock until the process exits.
    setPhase("idle");
    finish();
  }
  function cancel() {
    if (!staged.current) return;
    discardRestorePreview(staged.current);
    staged.current = null;
    setPreview(null);
    setPhase("idle");
  }
  return { phase, preview, failure, notice, choose, confirm, cancel };
}
