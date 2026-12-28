import { isActive, matchesFilter, type RecordFilter } from "../lib/records";
import { useNamedRecords } from "../hooks/useNamedRecords";
import { useRecordSwitch } from "../hooks/useRecordSwitch";
import {
  NotesInput,
  ActiveStatusField,
  DisplayLabelField,
} from "../components/RecordFields";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  RecordStatusConfirmation,
  DirtySwitchDialog,
  RecordFeedback,
  RecordFilterSelect,
  RecordNameField,
  SaveStatusPill,
} from "../RecordControls";
import { DirtyBar } from "../components/DirtyBar";
import {
  RecordStatusTag,
  UnsavedIndicator,
} from "../components/RecordStatusTag";
import type { MutationOptions } from "../hooks/useRecordMutation";
import type { Feedback } from "../lib/recordFeedback";
import {
  defaultPositionLabel,
  positionLabel,
  positionName,
} from "../lib/board";
import { positionHeadings } from "../lib/shiftTemplates";
import {
  archivePosition,
  createPosition,
  getPosition,
  positionData,
  swapPositionOrder,
  updatePosition,
  type Position,
  type PositionData,
} from "../lib/positionsCoverage";

const newPosition: PositionData = {
  name: "",
  display_label: null,
  sort_order: 10,
  active_status: "active",
  notes: null,
};

export function PositionsSection({
  positions,
  formDirty,
  setFormDirty,
  onSavingChange,
  reloadPositions,
  positionsPending,
}: {
  positions: readonly Position[];
  formDirty: boolean;
  setFormDirty: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  reloadPositions: () => void;
  /** True while the list reloads after a change: its revisions are stale, so
   * a reorder would only be rejected as a conflict. */
  positionsPending: boolean;
}) {
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const movingRef = useRef(false);
  const [draft, setDraft] = useState<{
    row: Position | null;
    data: PositionData;
  } | null>(() => {
    const first = positions.find(isActive) ?? positions[0];
    return first ? { row: first, data: positionData(first) } : null;
  });
  // A fresh form for every opened or saved record.
  const [epoch, setEpoch] = useState(0);
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; row: Position }
    | {
        kind: "inactive";
        row: Position;
        data: PositionData;
        options: MutationOptions<Position>;
      }
    | null
  >(null);
  const {
    busy,
    feedback,
    setFeedback,
    run,
    listHeading,
    detailHeading,
    formRef,
    switchDialog,
    requestSwitch,
    saveOptions,
    archiveOptions,
  } = useRecordSwitch<Position>({
    subject: "this position",
    onBusyChange: onSavingChange,
    current: draft?.row,
    dirty: formDirty,
    open: (row) => {
      setDraft({ row, data: row ? positionData(row) : newPosition });
      setFormDirty(false);
      setEpoch((v) => v + 1);
    },
    close: () => {
      setDraft(null);
      setFormDirty(false);
    },
    refresh: reloadPositions,
    added: (row) => {
      setFilter((f) => (matchesFilter(row, f) ? f : "current"));
      setSearch("");
    },
  });
  // Another window can move a position while this editor is hidden.
  // Only advance a dirty draft's revision if no other field changed.
  const current = draft?.row;
  const latest = current && positions.find((p) => p.id === current.id);
  if (
    current &&
    latest &&
    latest.revision > current.revision &&
    !busy &&
    !confirmation
  ) {
    const orderOnly =
      current.name === latest.name &&
      current.display_label === latest.display_label &&
      current.active_status === latest.active_status &&
      current.archived_at === latest.archived_at &&
      current.notes === latest.notes;
    if (orderOnly || !formDirty) {
      setDraft({ row: latest, data: positionData(latest) });
      if (!orderOnly) setEpoch((v) => v + 1);
      setFeedback((prev) => (prev?.failed && !prev.stale ? prev : null));
    }
  }

  function save(data: PositionData) {
    const row = draft?.row ?? null;
    if (row?.active_status === "active" && data.active_status === "inactive") {
      setConfirmation({
        kind: "inactive",
        row,
        data,
        options: saveOptions("Position made inactive."),
      });
      return;
    }
    void run(
      () => (row ? updatePosition(row, data) : createPosition(data)),
      saveOptions("Position saved."),
    );
  }
  async function confirm() {
    if (!confirmation) return;
    const { row } = confirmation;
    if (confirmation.kind === "archive")
      await run(
        () => archivePosition(row),
        archiveOptions("Position archived."),
      );
    else
      await run(
        () => updatePosition(row, confirmation.data),
        confirmation.options,
      );
    setConfirmation(null);
  }
  function reload() {
    const row = draft?.row;
    if (row)
      void run(
        () => getPosition(row.id),
        saveOptions("Loaded the latest saved version."),
      );
  }

  const visible = useNamedRecords(positions, filter, search) ?? [];
  const { labels, titles, activeOrdered, ranks } = useMemo(() => {
    const activeOrdered = positions.filter(isActive);
    return {
      ...positionHeadings(positions),
      activeOrdered,
      ranks: new Map(activeOrdered.map((row, index) => [row.id, index])),
    };
  }, [positions]);
  const canReorder =
    (filter === "current" || filter === "active") && search.trim() === "";

  function describe(row: Position) {
    const label = labels.get(row.id)!;
    // A shared code already includes the position's name and status.
    const qualified = label !== positionLabel(row);
    const full = positionName(row);
    return {
      label,
      qualified,
      title: qualified ? label : full,
      detail: !qualified && label !== full && full,
    };
  }

  async function movePosition(row: Position, direction: -1 | 1) {
    const idx = ranks.get(row.id) ?? -1;
    const neighbor = activeOrdered[idx + direction];
    if (movingRef.current || idx < 0 || !neighbor || busy || positionsPending)
      return;
    movingRef.current = true;
    try {
      const result = await run(
        () =>
          direction < 0
            ? swapPositionOrder(neighbor, row)
            : swapPositionOrder(row, neighbor),
        {
          success: `Moved ${titles.get(row.id)} ${direction < 0 ? "up" : "down"}.`,
          onSuccess: reloadPositions,
        },
      );
      if (result?.status === "stale_revision") {
        // Either neighbor may have changed. Reload the list without replacing
        // an unrelated edit or a new position in the detail pane.
        setFeedback({
          message: `The list changed before ${titles.get(row.id)} could move. Check the new order and try again.`,
          stale: false,
          failed: true,
        });
        reloadPositions();
      }
    } finally {
      movingRef.current = false;
    }
  }
  return (
    <section className="section" aria-label="Positions">
      <div className="toolbar">
        <label>
          Search
          <input
            ref={searchInput}
            type="search"
            placeholder="Filter positions…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <RecordFilterSelect
          label="Status"
          value={filter}
          disabled={busy}
          onChange={setFilter}
        />
        {(filter !== "current" || search.trim() !== "") && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => {
              setFilter("current");
              setSearch("");
              searchInput.current?.focus();
            }}
          >
            Reset filters
          </button>
        )}
        <div className="toolbar-end">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => requestSwitch({ kind: "new" })}
          >
            Add position
          </button>
        </div>
      </div>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly
        onReload={reload}
      />
      <div className="split">
        <div className="split-list">
          <p ref={listHeading} tabIndex={-1} className="split-list-header">
            <span>
              {visible.length === 0
                ? "No positions match this filter"
                : visible.length === 1
                  ? "1 position"
                  : `${visible.length} positions`}
            </span>
          </p>
          {visible.length > 0 && (
            <ul className="record-list" aria-label="Positions">
              {visible.map((row) => {
                const { label, qualified, title, detail } = describe(row);
                const name = titles.get(row.id)!;
                const selected = draft?.row?.id === row.id;
                const rankIdx = ranks.get(row.id) ?? -1;
                const activeIdx = canReorder ? rankIdx : -1;
                return (
                  <li key={row.id} className="pc-pos-li">
                    <button
                      type="button"
                      className={`record-item${selected ? " is-selected" : ""}`}
                      aria-current={selected ? "true" : undefined}
                      disabled={busy}
                      onClick={() => requestSwitch({ kind: "row", row })}
                    >
                      <span className="record-title">
                        {rankIdx >= 0 && (
                          <span className="pc-pos-rank">{rankIdx + 1}</span>
                        )}
                        <span className="display" title={title}>
                          {label}
                        </span>
                        {selected && formDirty && <UnsavedIndicator />}
                        {!qualified && <RecordStatusTag record={row} />}
                      </span>
                      {detail && <span className="record-meta">{detail}</span>}
                    </button>
                    {rankIdx >= 0 && activeOrdered.length > 1 && (
                      <span className="pc-pos-arrows">
                        <button
                          type="button"
                          className="btn btn-sm btn-quiet pc-order-btn"
                          // Stays focusable while it waits and at the top, so
                          // focus is not lost between moves.
                          aria-disabled={
                            !canReorder ||
                            busy ||
                            positionsPending ||
                            activeIdx === 0
                          }
                          aria-label={`Move ${name} up`}
                          title={
                            !canReorder
                              ? "Clear search or status filter to reorder"
                              : `Move ${name} up in board order`
                          }
                          onClick={() => {
                            if (canReorder) void movePosition(row, -1);
                          }}
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-quiet pc-order-btn"
                          aria-disabled={
                            !canReorder ||
                            busy ||
                            positionsPending ||
                            activeIdx === activeOrdered.length - 1
                          }
                          aria-label={`Move ${name} down`}
                          title={
                            !canReorder
                              ? "Clear search or status filter to reorder"
                              : `Move ${name} down in board order`
                          }
                          onClick={() => {
                            if (canReorder) void movePosition(row, 1);
                          }}
                        >
                          ▼
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="split-detail">
          {draft ? (
            <PositionForm
              key={epoch}
              headingRef={detailHeading}
              row={draft.row}
              initial={draft.data}
              busy={busy}
              feedback={feedback}
              onDirtyChange={setFormDirty}
              formRef={formRef}
              onSave={save}
              onCancel={() => requestSwitch({ kind: "close" })}
              onArchive={() => {
                if (draft.row)
                  setConfirmation({ kind: "archive", row: draft.row });
              }}
            />
          ) : (
            <div className="split-empty">
              <div className="cluster">
                <h3 className="pc-title">Positions</h3>
                <SaveStatusPill dirty={false} feedback={feedback} />
                <span className="tag">{activeOrdered.length} active</span>
              </div>
              <p>
                Choose a position on the left to edit its name, short code, or
                status, or use the ▲ / ▼ arrows to change board order.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => requestSwitch({ kind: "new" })}
              >
                Add position
              </button>
            </div>
          )}
        </div>
      </div>
      {confirmation && (
        <RecordStatusConfirmation
          kind={confirmation.kind}
          subject="position"
          dirty={formDirty}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            {confirmation.kind === "archive"
              ? "Archive or move this position’s active coverage first. Archiving can’t be undone."
              : "You can make it active again later."}
          </p>
        </RecordStatusConfirmation>
      )}
      {switchDialog && (
        <DirtySwitchDialog
          subject={draft?.row?.name ?? "this new position"}
          busy={busy}
          {...switchDialog}
        />
      )}
    </section>
  );
}

function PositionForm({
  row,
  initial,
  busy,
  feedback,
  headingRef,
  onSave,
  onCancel,
  onArchive,
  onDirtyChange,
  formRef,
}: {
  row: Position | null;
  initial: PositionData;
  busy: boolean;
  feedback?: Feedback | null | undefined;
  /** The form's heading, which takes focus after a save. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  onSave: (data: PositionData) => void;
  onCancel: () => void;
  onArchive: () => void;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  formRef: RefObject<HTMLFormElement | null>;
}) {
  const [data, setData] = useState(initial);
  const [savedOrder, setSavedOrder] = useState(initial.sort_order);
  if (savedOrder !== initial.sort_order) {
    setSavedOrder(initial.sort_order);
    setData({ ...data, sort_order: initial.sort_order });
  }
  const statusHelp = useId();
  const archived = row !== null && row.archived_at !== null;
  const dirty = !archived && JSON.stringify(data) !== JSON.stringify(initial);
  useEffect(() => {
    onDirtyChange?.(dirty);
    // Hiding a tab suspends effects but preserves the edit.
  }, [dirty, onDirtyChange]);
  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="pc-title">
            {row ? row.name : "New position"}
            {row && <RecordStatusTag record={row} />}
          </h3>
        </div>
        <div className="cluster">
          <SaveStatusPill dirty={dirty} feedback={feedback ?? null} />
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={busy}
            onClick={onCancel}
          >
            {row ? "Close" : "Cancel"}
          </button>
        </div>
      </div>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Position details</legend>
        <div className="fields">
          <RecordNameField
            value={data.name}
            onChange={(name) => setData((d) => ({ ...d, name }))}
          />
          <DisplayLabelField
            value={data.display_label}
            placeholder={defaultPositionLabel(
              row?.seed_key ?? null,
              data.name.trim(),
            )}
            onChange={(label) =>
              setData((d) => ({ ...d, display_label: label }))
            }
          />
          <div>
            <ActiveStatusField
              describedBy={statusHelp}
              value={data.active_status}
              onChange={(status) =>
                setData((d) => ({ ...d, active_status: status }))
              }
            />
            <p className="field-help" id={statusHelp}>
              A position with active coverage can&rsquo;t be made inactive or
              archived. Use the ▲ / ▼ arrows in the list to change board order.
            </p>
          </div>
          <label className="span-all">
            Notes
            <NotesInput
              value={data.notes}
              onChange={(text) =>
                setData((d) => ({ ...d, notes: text || null }))
              }
            />
          </label>
        </div>
      </fieldset>
      {row && !archived && (
        <div className="form-actions">
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={onArchive}
          >
            Archive position
          </button>
        </div>
      )}
      {!archived && (
        <DirtyBar
          dirty={dirty}
          busy={busy}
          saveLabel="Save position"
          saveDisabled={!data.name.trim()}
          onDiscard={() => setData(initial)}
        />
      )}
    </form>
  );
}
