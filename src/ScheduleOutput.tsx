import { lazy, Suspense } from "react";
import type { AssignmentIndex } from "./lib/board";
import type { Weekday } from "./lib/ipc";
import type { Schedule } from "./lib/schedules";

const PrintDialog = lazy(() =>
  import("./ScheduleDocuments").then((m) => ({ default: m.PrintDialog })),
);

export type OutputDialogKind = "export" | "print" | "phone";

/** Hosts the lazy Output Studio dialog for one explicit schedule. */
export function ScheduleOutputActions({
  schedule,
  roster,
  onReload,
  weekStart,
  open,
  onOpenChange: setOpen,
  unsavedNotes,
}: {
  schedule: Schedule;
  roster: AssignmentIndex;
  onReload: () => void;
  weekStart: Weekday;
  disabled?: boolean;
  open: OutputDialogKind | null;
  onOpenChange: (open: OutputDialogKind | null) => void;
  primary?: "print" | undefined;
  compact?: boolean | undefined;
  dialogsOnly?: boolean | undefined;
  unsavedNotes: number;
}) {
  if (open === null) return null;
  return (
    <Suspense
      fallback={
        <span className="status-line" role="status">
          Preparing document…
        </span>
      }
    >
      <PrintDialog
        onReload={onReload}
        unsavedNotes={unsavedNotes}
        key={JSON.stringify([schedule.id, schedule.revision, open])}
        weekStart={weekStart}
        schedule={schedule}
        roster={roster}
        initialTab={
          open === "export" ? "export" : open === "phone" ? "phone" : "wall"
        }
        onClose={() => setOpen(null)}
      />
    </Suspense>
  );
}
