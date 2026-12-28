import { useState } from "react";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { hasPendingWrite } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";
import { getSettings } from "./lib/ipc";
import { DirtyPageGuard, LoadError } from "./RecordControls";
import {
  openRules,
  ruleRows,
  type RuleDrafts,
  type RuleRows,
} from "./rules/ruleDrafts";
import { useCurrentRoster } from "./rules/useCurrentRoster";
import { usePeriodCheck } from "./rules/usePeriodCheck";
import { RulesPage } from "./RulesPage";

export function RulesScreen() {
  const [drafts, setDrafts] = useState<RuleDrafts>(new Map());
  const [savedRows, setSavedRows] = useState<RuleRows>(new Map());

  const settings = useCommandQuery("settings", getSettings);
  useOtherScreenChanges(settings.reload);

  const data = settings.data;
  const rows = ruleRows(data ?? [], savedRows);
  const open = openRules(rows, drafts);
  const current = useCurrentRoster(data !== null);
  const hours = usePeriodCheck(
    settings.loading ? null : (current.currentData?.roster?.schedule ?? null),
    rows,
    drafts,
    open,
  );
  useAnnouncement(
    data === null && !settings.error ? "Loading the rules…" : null,
  );

  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard
        dirty={open.length > 0}
        subject="scheduling rules"
        guardSearch={hasPendingWrite}
      />
      {settings.error && (
        <LoadError message={settings.error} onRetry={settings.reload} />
      )}
      {data ? (
        <RulesPage
          loaded={data}
          rows={rows}
          drafts={drafts}
          open={open}
          current={current}
          hours={hours}
          onDrafts={setDrafts}
          onSaved={(changes) =>
            setSavedRows((previous) => new Map([...previous, ...changes]))
          }
          onReload={settings.reload}
          heading="h1"
          headingId="page-title"
        />
      ) : (
        <>
          <header className="view-head">
            <h1 id="page-title">Rules</h1>
          </header>
          {!settings.error && <p className="status-line">Loading the rules…</p>}
        </>
      )}
    </section>
  );
}
