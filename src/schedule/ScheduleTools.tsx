import { lazy, Suspense, useState, type ReactNode } from "react";
import { LoadError } from "../RecordControls";
import { LoadingLine } from "../components/LoadingLine";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useAnnouncement } from "../lib/announce";
import { listSchedules, type Schedule } from "../lib/schedules";
import type { SavedEdit } from "./editSentence";
import type { ComparisonSource } from "./usePlanData";
import { ReviewDialog } from "./ReviewDialog";

const CompareDrafts = lazy(() =>
  import("./CompareDrafts").then((m) => ({ default: m.CompareDrafts })),
);
const CopyWeek = lazy(() =>
  import("./CopyWeek").then((m) => ({ default: m.CopyWeek })),
);
const ImportSchedule = lazy(() =>
  import("./ImportSchedule").then((m) => ({ default: m.ImportSchedule })),
);

export type ScheduleTool = "import" | "copy" | "compare";

const TOOL_TITLES: Record<ScheduleTool, string> = {
  import: "Import schedule",
  copy: "Copy a week",
  compare: "Compare drafts",
};

/** The tools that work on more than the open schedule, each in a dialog. */
export function ScheduleTools({
  tool,
  available,
  openId,
  openReady,
  currentScheduleId,
  comparisonSource,
  onCreated,
  onChanged,
  onReloadPlans,
  onReviewSaved,
  onOpenKeptDraft,
  onClose,
}: {
  tool: ScheduleTool;
  /** Copy needs all schedules. Compare only needs unarchived drafts. */
  available?: readonly Schedule[] | undefined;
  comparisonSource?: ComparisonSource | undefined;
  /** The schedule open behind the dialog. */
  openId?: string | undefined;
  openReady?: boolean | undefined;
  currentScheduleId?: string | null | undefined;
  onChanged: (edit: SavedEdit) => void;
  onReloadPlans: (outdatedId?: string) => void;
  onReviewSaved?: ((draft: Schedule) => void) | undefined;
  onOpenKeptDraft?:
    | ((winner: Schedule, archivedOther?: Schedule) => Promise<void> | void)
    | undefined;
  /** A draft was added, and its page opens next. */
  onCreated?: (() => void) | undefined;
  onClose: () => void;
}) {
  // A week copy keeps its choice of source until it closes. Compare follows changes.
  const [copySources] = useState(available);
  let content: ReactNode;
  switch (tool) {
    case "import":
      content = <ImportSchedule onCreated={onCreated} onClose={onClose} />;
      break;
    case "copy":
      content = (
        <WithSchedules
          title="Copy a week"
          filter="all"
          available={copySources}
          onClose={onClose}
        >
          {(plans) => (
            <CopyWeek
              plans={plans}
              openId={openId}
              onCreated={onCreated}
              onClose={onClose}
            />
          )}
        </WithSchedules>
      );
      break;
    case "compare":
      content = (
        <WithSchedules
          title="Compare drafts"
          filter="draft"
          available={available}
          onClose={onClose}
        >
          {(plans, reload) => (
            <CompareDrafts
              source={comparisonSource}
              currentScheduleId={currentScheduleId}
              openReady={openReady}
              onChanged={onChanged}
              onReloadPlans={(outdatedId) => {
                // An unavailable dashboard leaves Compare on its own list.
                // The board may still have cached shifts for this draft.
                if (!available) reload();
                if (available || (openId && outdatedId))
                  onReloadPlans(outdatedId);
              }}
              onReviewSaved={onReviewSaved}
              onOpenKeptDraft={onOpenKeptDraft}
              plans={plans}
              openId={openId}
              onClose={onClose}
            />
          )}
        </WithSchedules>
      );
      break;
  }
  return (
    <Suspense
      fallback={
        <ReviewDialog title={TOOL_TITLES[tool]} onClose={onClose}>
          <LoadingLine text="Loading schedule tools…" />
        </ReviewDialog>
      }
    >
      {content}
    </Suspense>
  );
}

function WithSchedules({
  title,
  available,
  filter,
  onClose,
  children,
}: {
  title: string;
  available: readonly Schedule[] | undefined;
  filter: "all" | "draft";
  onClose: () => void;
  children: (plans: readonly Schedule[], reload: () => void) => ReactNode;
}) {
  const plans = useCommandQuery(available ? null : filter, () =>
    listSchedules(filter),
  );
  // Copying keeps the choices made so far; its preview is checked again.
  useOtherScreenChanges(() => {
    if (!available && filter === "draft") plans.reload();
  });
  const { error } = plans;
  // The dashboard can stop supplying schedules if a refresh fails. Keep the
  // pair and its error mounted while switching to the independent list.
  const current = available ?? plans.currentData;
  const [previous, setPrevious] = useState(current);
  if (current && current !== previous) setPrevious(current);
  const data = current ?? previous;
  useAnnouncement(!data && !error ? "Loading schedules…" : null);
  // A later read keeps the dialog open, with what was chosen in it.
  if (data) return children(data, plans.reload);
  return (
    <ReviewDialog title={title} onClose={onClose}>
      {error ? (
        <LoadError message={error} onRetry={plans.reload} />
      ) : (
        <LoadingLine text="Loading schedules…" />
      )}
    </ReviewDialog>
  );
}
