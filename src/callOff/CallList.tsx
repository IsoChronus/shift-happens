import { useMemo, useRef, useState } from "react";
import { CopyButton } from "../components/CopyPath";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce, useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { hoursChange, type RankedCandidate } from "../lib/candidateRanking";
import { firstEscape } from "../lib/dialogFocus";
import { capitalize, plural } from "../lib/text";
import type { Reply } from "./calls";

const PAGE_SIZE = 50;
const replyLabel: Record<Reply, string> = {
  no_answer: "No answer",
  no: "No",
};
const replies: readonly Reply[] = ["no_answer", "no"];

type Answer = "yes" | Reply;

/** Everyone to call for one shift, best choice first. */
export function CallList({
  ranked,
  names,
  position,
  shiftWhen,
  contacts,
  answers,
  busy,
  checking,
  findStaffIds,
  onReply,
  onYes,
}: {
  ranked: readonly RankedCandidate[];
  names: ReadonlyMap<string, string>;
  position: string;
  shiftWhen: string;
  contacts: ReadonlyMap<string, string> | null;
  answers: ReadonlyMap<string, Reply>;
  /** A change is saving. */
  busy: boolean;
  /** The list is from before the last change and is being read again. */
  checking: boolean;
  findStaffIds: AssignmentIndex["findStaffIds"];
  onReply: (employeeId: string, reply: Reply | null) => void;
  onYes: (person: RankedCandidate) => void;
}) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [showsOff, setShowsOff] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const focusAfterRender = useFocusAfterRender();

  const whenPart = ` on ${shiftWhen}`;

  const [open, off] = useMemo(
    () => [
      ranked.filter((r) => r.tone !== "off"),
      ranked.filter((r) => r.tone === "off"),
    ],
    [ranked],
  );
  const matches = useMemo(() => findStaffIds(search), [findStaffIds, search]);
  const visible = useMemo(
    () =>
      (showsOff ? [...open, ...off] : open).filter(
        (r) => !matches || matches.has(r.employeeId),
      ),
    [open, off, showsOff, matches],
  );
  const shown = visible.slice(0, limit);
  const upNext = (without: string | null) =>
    shown.find(
      (r) =>
        r.assignable && r.employeeId !== without && !answers.has(r.employeeId),
    );
  const next = upNext(null);
  const waiting = busy || checking;
  let noAnswerCount = 0;
  let declinedCount = 0;
  for (const r of open) {
    const a = answers.get(r.employeeId);
    if (a === "no_answer") noAnswerCount += 1;
    else if (a === "no") declinedCount += 1;
  }
  const calledCount = noAnswerCount + declinedCount;
  // Progress covers the whole list. A message should only name people
  // shown by the current search, excluding anyone already working.
  const topUncalled: RankedCandidate[] = [];
  for (const person of shown) {
    if (person.tone !== "off" && !answers.has(person.employeeId))
      topUncalled.push(person);
    if (topUncalled.length === 3) break;
  }

  const recipients = topUncalled
    .map((person) => names.get(person.employeeId) ?? person.name)
    .join(", ");

  const emptyText = !ranked.length
    ? "No other employees are available."
    : !open.length
      ? "Everyone else is blocked or already working then."
      : null;
  // Reads out once per list. The search is left silent, so it does not speak
  // over each keystroke.
  useAnnouncement(emptyText);
  // With the ones left out on the list, only a search can empty it.
  const emptyNote = showsOff && off.length > 0 ? null : emptyText;
  const showsEveryone = !search.trim() && shown.length === visible.length;
  const allCalled = !next && showsEveryone && !emptyText;

  function focusAnswer(employeeId: string, answer: Answer) {
    focusAfterRender(() => {
      const row = list.current?.querySelector(
        `[data-person="${CSS.escape(employeeId)}"]`,
      );
      row?.scrollIntoView({ block: "nearest" });
      return row?.querySelector<HTMLElement>(`[data-answer="${answer}"]`);
    });
  }
  function reply({ employeeId, name }: RankedCandidate, value: Reply) {
    if (answers.get(employeeId) === value) {
      onReply(employeeId, null);
      announce(`${name} is no longer marked ${replyLabel[value]}.`);
      return;
    }
    const first = !answers.has(employeeId);
    const following = upNext(employeeId);
    onReply(employeeId, value);
    announce(`${name} marked ${replyLabel[value]}.`);
    if (following) announce(`Next: ${following.name}.`);
    // A search or a long list can hide someone who is still to be called.
    else if (showsEveryone) announce("Nobody is left to call.");
    // Correcting an earlier answer keeps the place in the list.
    if (first && following) focusAnswer(following.employeeId, value);
  }

  return (
    <>
      <div className="co-list-controls">
        <div className="co-find">
          <input
            ref={searchBox}
            type="search"
            placeholder="Find a name"
            aria-label="Find someone to call"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setLimit(PAGE_SIZE);
            }}
            onKeyDown={(e) => {
              // Escape clears the search first, and closes the view after that.
              if (!firstEscape(e.nativeEvent) || !search) return;
              e.preventDefault();
              setSearch("");
            }}
          />
        </div>
        {open.length > 0 && (
          <div
            className="co-progress-box"
            role="region"
            aria-label="Outreach progress"
          >
            <div className="co-progress-top">
              <span className="fine-print">
                <strong>
                  {calledCount}/{open.length} called
                </strong>
                {noAnswerCount > 0 ? ` · ${noAnswerCount} no answer` : ""}
                {declinedCount > 0 ? ` · ${declinedCount} declined` : ""}
              </span>
              {topUncalled.length > 1 && (
                <CopyButton
                  key={topUncalled.map((p) => p.employeeId).join(",")}
                  className="btn btn-sm btn-quiet"
                  title={`Copy one text message for ${topUncalled.map((p) => p.name).join(", ")}`}
                  label={`Copy top ${topUncalled.length} text`}
                  copied={`Copied top ${topUncalled.length}`}
                  announcement={`Copied outreach message for ${topUncalled.length} staff.`}
                  text={`Hi ${recipients}, we have an open ${position} shift${whenPart}. Reply if you are able to pick it up.`}
                />
              )}
            </div>
          </div>
        )}
      </div>
      <ol ref={list} className="co-list" aria-busy={checking || undefined}>
        {shown.map((r) => {
          const { employeeId, name, assignable } = r;
          const answer = answers.get(employeeId);
          const isNext = r === next;
          const contact = contacts?.get(employeeId);
          return (
            <li
              key={employeeId}
              data-person={employeeId}
              tabIndex={assignable ? undefined : -1}
              className={
                isNext ? "is-next" : answer || !assignable ? "is-done" : ""
              }
            >
              <div className="co-person-main">
                <div className="co-person-head">
                  <b>{name}</b>
                  {contact &&
                    (() => {
                      const trimmed = contact.trim();
                      const digits = trimmed.replace(/[^+\d]/g, "");
                      const href = trimmed.includes("@")
                        ? `mailto:${trimmed}`
                        : digits.length >= 3
                          ? `tel:${digits}`
                          : null;
                      return (
                        <span className="co-contact-group">
                          {href ? (
                            <a
                              className="co-contact-link"
                              href={href}
                              title={
                                trimmed.includes("@")
                                  ? `Email ${name}: ${trimmed}`
                                  : `Call ${name}: ${trimmed}`
                              }
                            >
                              {trimmed}
                            </a>
                          ) : (
                            <span className="co-contact">{trimmed}</span>
                          )}
                          <CopyButton
                            className="btn btn-sm btn-quiet co-contact-copy"
                            iconOnly
                            label="Copy"
                            copied="Copied"
                            ariaLabel={`Copy contact for ${name}: ${trimmed}`}
                            title={`Copy contact for ${name}: ${trimmed}`}
                            announcement={`Copied contact for ${name}.`}
                            text={trimmed}
                          />
                        </span>
                      );
                    })()}
                  {r.clash ? (
                    <span className="tag tag-danger">Double shift</span>
                  ) : r.tone === "ready" ? (
                    <span className="tag tag-ok">Clean</span>
                  ) : r.tone === "caution" && r.reasons[0] ? (
                    <span
                      className="tag tag-warn"
                      title={r.reasons.map((x) => x.text).join(" · ")}
                    >
                      {r.reasons[0].tag}
                      {r.reasons.length > 1 ? ` +${r.reasons.length - 1}` : ""}
                    </span>
                  ) : null}
                </div>
                <small>{capitalize(r.summary)}</small>
              </div>
              <span
                className="co-hours"
                title="Paid hours that week, before and after"
              >
                {hoursChange(r)}
              </span>
              {assignable && (
                <div
                  className="co-answers"
                  role="group"
                  aria-label={`What did ${name} say?`}
                >
                  <button
                    type="button"
                    className={`btn${isNext ? " btn-primary" : ""}`}
                    data-answer="yes"
                    aria-label={`Yes, ${name} takes ${position}`}
                    aria-disabled={waiting || undefined}
                    title={
                      r.clash
                        ? `Give ${name} ${position} as well, as a double shift`
                        : undefined
                    }
                    onClick={(e) => {
                      if (!waiting && e.detail < 2) onYes(r);
                    }}
                  >
                    Yes
                  </button>
                  {replies.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="btn"
                      data-answer={value}
                      aria-pressed={answer === value}
                      aria-label={`${replyLabel[value]}, ${name}`}
                      title={
                        answer === value
                          ? `Take back ${replyLabel[value]}`
                          : undefined
                      }
                      onClick={(e) => {
                        // The second half of a double click would take it back.
                        if (e.detail < 2) reply(r, value);
                      }}
                    >
                      {replyLabel[value]}
                    </button>
                  ))}
                  <CopyButton
                    className="btn btn-quiet co-copy-btn"
                    title={`Copy outreach text message for ${name}`}
                    label="Copy text"
                    copied="Copied"
                    announcement={`Copied outreach message for ${name}.`}
                    text={`Hi ${names.get(employeeId) ?? name}, could you cover ${position}${whenPart}? Please let me know if that works.`}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {emptyNote && <p className="co-note">{emptyNote}</p>}
      {!emptyNote && !visible.length && (
        <p className="co-note">
          Nobody here matches this search.
          {!showsOff && off.length > 0 && " Look at the ones left out, below."}
        </p>
      )}
      {allCalled && (
        <p className="co-note">
          Nobody is left to call. Press an answer again to take it back.
        </p>
      )}
      {visible.length > shown.length && (
        <div className="co-more">
          <button
            type="button"
            className="btn btn-sm"
            onClick={(event) => {
              const first = visible[limit];
              setLimit(limit + PAGE_SIZE);
              if (first)
                focusAfterRender(() => {
                  const row = list.current?.querySelector<HTMLElement>(
                    `[data-person="${CSS.escape(first.employeeId)}"]`,
                  );
                  return (
                    row?.querySelector("button") ?? row ?? searchBox.current
                  );
                }, event.detail > 0);
            }}
          >
            Show more ({shown.length} of {visible.length} shown)
          </button>
        </div>
      )}
      {off.length > 0 && (
        <div className="co-more">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-expanded={showsOff}
            onClick={() => setShowsOff(!showsOff)}
          >
            {showsOff
              ? "Hide who cannot take it"
              : `Show ${plural(off.length, "person", "people")} blocked or already working`}
          </button>
        </div>
      )}
    </>
  );
}
