import { useEffect, useMemo, useState } from "react";
import { localNow } from "../callOff/absence";
import type { AssignmentIndex } from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { readCommandResult } from "../lib/ipc";
import { getCandidates, type Candidates } from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import {
  findDominoChains,
  removalExceedsPayLimit,
  type CoverDecision,
  type DominoChain,
} from "./dominoSwap";

/** A move of two people, with what the editor says about the second one. */
export interface TwoPersonMove extends DominoChain {
  /** Whoever takes over `shiftA`, checked for that shift. */
  readonly cover: RankedCandidate;
}

export interface TwoPersonMoves {
  readonly list: readonly TwoPersonMove[];
  /** The plan changed since, so these wait for the new check. */
  readonly isOld: boolean;
  /** Somebody could not be checked, so a move can be missing. */
  readonly hasFailed: boolean;
}

const noMoves: TwoPersonMoves = { list: [], isOld: false, hasFailed: false };
/** Bound both the number of people tried and the number of editor reads. */
const MOST_CHECKS = 20;
const MOST_MOVES = 2;
// At most ten retried shifts per search. Keep large staff lists targeted.
const MAX_COVER_LIST = 100;
/** With one of these, the move solves nothing. */
const TOO_MUCH: ReadonlySet<string> = new Set([
  "projected_overtime",
  "maximum_paid_minutes_exceeded",
  "requested_pto_overlap",
  "weekday_availability_missing",
]);

function checkCover(
  { shiftA, empBId }: DominoChain,
  read: Candidates,
  revision: number,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
): RankedCandidate | "stale" | "next-shift" | "details" | null {
  if (
    read.schedule_id !== shiftA.schedule_id ||
    read.assignment_id !== shiftA.id ||
    read.schedule_revision !== revision ||
    read.assignment_revision !== shiftA.revision
  )
    return "stale";
  // The new shift for A cannot overlap any retained shift, so it cannot
  // undo pay restored by giving this one up. Trying another B won't help.
  if (removalExceedsPayLimit(read)) return "next-shift";
  const candidate = read.candidates.find((one) => one.employee_id === empBId);
  if (
    !candidate ||
    candidate.status === "blocked" ||
    candidate.warnings.some((w) => TOO_MUCH.has(w.code))
  )
    return null;
  if (candidate.details_deferred) return "details";
  const [person] = rankCandidates([candidate], shiftA, roster, policy);
  return person && person.tone !== "off" ? person : null;
}

/**
 * Moves of two people that fill `row` without overtime. The plan on screen
 * finds them, but time off, away times and holiday groups are only known to
 * the editor, so nobody is named as cover before it was asked about them.
 * Until a new answer is complete, the last one for the same shift stays.
 */
export function useTwoPersonMoves(
  row: Assignment | null,
  candidateRead: Candidates | null,
  ranked: readonly RankedCandidate[] | null,
  roster: AssignmentIndex | undefined,
  policy: SchedulingPolicy | undefined,
  absentId?: string,
): TwoPersonMoves {
  const [found, setFound] = useState<{
    readonly rowId: string;
    readonly absentId: string | undefined;
    readonly read: Candidates;
    readonly list: readonly TwoPersonMove[];
    readonly hasFailed: boolean;
  } | null>(null);

  // Saving notes keeps the eligibility list, including the checks for the
  // second person. A note on their shift still changes its write revision.
  const sameTarget = found?.rowId === row?.id && found?.absentId === absentId;
  const current =
    sameTarget &&
    !!found &&
    found.read.candidates === candidateRead?.candidates;
  const checked = current && !found.hasFailed;
  const list = useMemo(() => {
    if (!current || !roster || found.read === candidateRead)
      return found?.list ?? [];
    return found.list.map((move) => ({
      ...move,
      shiftA: roster.get(move.shiftA.id) ?? move.shiftA,
    }));
  }, [current, found, candidateRead, roster]);

  useEffect(() => {
    if (checked || !row || !candidateRead || !ranked || !roster || !policy)
      return;
    let isCurrent = true;
    async function check(
      target: Assignment,
      read: Candidates,
      direct: readonly RankedCandidate[],
      index: AssignmentIndex,
      rules: SchedulingPolicy,
    ) {
      const list: TwoPersonMove[] = [];
      let hasFailed = false;
      const chains = findDominoChains(
        target,
        read,
        direct,
        index,
        rules,
        localNow(),
        absentId,
      );
      // The generator tries everyone for a shift before moving to the next.
      // Start with one person. If the first cannot cover, one list can
      // answer the remaining checks without reloading the whole schedule.
      let previous = "";
      // Undefined until tried. A failed list falls back to individual reads.
      let covers: Candidates | null | undefined;
      let reads = 0;
      async function load(shift: Assignment, person?: string) {
        reads++;
        return readCommandResult(
          await getCandidates(shift.schedule_id, shift.id, person),
        );
      }
      let decision: CoverDecision = "next-person";
      for (
        let checks = 0;
        checks < MOST_CHECKS && reads < MOST_CHECKS && list.length < MOST_MOVES;
        checks++
      ) {
        const next = chains.next(decision);
        if (next.done) break;
        const { shiftA, empBId } = next.value;
        const repeat = previous === shiftA.id;
        if (!repeat) covers = undefined;
        previous = shiftA.id;
        if (
          repeat &&
          covers === undefined &&
          index.employeesById.size <= MAX_COVER_LIST &&
          checks + 1 < MOST_CHECKS &&
          reads + 1 < MOST_CHECKS
        ) {
          covers = await load(shiftA).catch(() => null);
          if (!isCurrent) return;
        }
        const assess = (answer: Candidates) =>
          checkCover(next.value, answer, read.schedule_revision, index, rules);
        let cover: ReturnType<typeof checkCover> = null;
        try {
          const answer = covers ?? (await load(shiftA, empBId));
          if (!isCurrent) return;
          cover = assess(answer);
          if (cover === "details" && reads < MOST_CHECKS) {
            const full = await load(shiftA, empBId);
            if (!isCurrent) return;
            cover = assess(full);
          }
        } catch {
          hasFailed = true;
        }
        if (!isCurrent) return;
        if (cover === "stale") {
          // Even earlier answers now describe a different plan.
          list.length = 0;
          hasFailed = true;
          break;
        }
        if (cover === "details") {
          hasFailed = true;
          decision = "next-person";
        } else if (cover === "next-shift") decision = cover;
        else if (cover) {
          decision = "accepted";
          list.push({ ...next.value, cover });
        } else decision = "next-person";
      }
      if (!isCurrent) return;
      setFound({
        rowId: target.id,
        absentId,
        read,
        hasFailed,
        list,
      });
    }
    void check(row, candidateRead, ranked, roster, policy);
    return () => {
      isCurrent = false;
    };
  }, [row, candidateRead, ranked, roster, policy, absentId, checked]);

  if (!row || !candidateRead) return noMoves;
  if (!sameTarget || !found) return { ...noMoves, isOld: true };
  return { list, hasFailed: found.hasFailed, isOld: !current };
}
