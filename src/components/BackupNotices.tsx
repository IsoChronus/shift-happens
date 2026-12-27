import type { ReactNode } from "react";
import type { AppError } from "../lib/ipc";
import { CopyPath } from "./CopyPath";

function WarningLines({ warnings }: { warnings: readonly AppError[] }) {
  return warnings.map((warning, index) => (
    <div key={index} className="cluster">
      <p style={{ margin: 0 }}>
        {warning.message}
        {warning.context.destination_path && (
          <>
            {" "}
            <span className="literal">{warning.context.destination_path}</span>
          </>
        )}
      </p>
      {warning.context.destination_path && (
        <CopyPath
          path={warning.context.destination_path}
          label="Copy file path"
        />
      )}
    </div>
  ));
}

/** Show recovery advice once, alongside any other warnings about the copy.
 * Callers announce via useAnnouncement, so notices stay out of live alert roles. */
export function BackupWarnings({
  warnings,
  children,
}: {
  warnings: readonly AppError[];
  children?: ReactNode;
}) {
  if (!warnings.length) return null;
  const other = warnings.filter(
    (warning) => warning.code !== "foreign_key_violations_preserved",
  );
  const hasForeignKeyWarning = other.length !== warnings.length;
  return (
    <div className="stack">
      {hasForeignKeyWarning && (
        <div className="notice notice-error">
          <p>
            This copy was saved, but the database has broken links between some
            records. Keep this file for recovery.
          </p>
          {other.length === 0 && children}
        </div>
      )}
      {other.length > 0 && (
        <div className="notice notice-warn">
          <WarningLines warnings={other} />
          {children}
        </div>
      )}
    </div>
  );
}

/** Why a backup failed, and where the files it left are. */
export function BackupFailure({
  failure,
  children,
}: {
  failure: AppError;
  children?: ReactNode;
}) {
  const { destination_path, recovery_path, cleanup_warnings } = failure.context;
  return (
    <div className="notice notice-error">
      <p>{failure.message}</p>
      {destination_path && (
        <div className="cluster">
          <span>Destination:</span>
          <span className="literal">{destination_path}</span>
          <CopyPath path={destination_path} label="Copy destination path" />
        </div>
      )}
      {recovery_path && (
        <div className="cluster">
          <span>Previous file saved at:</span>
          <span className="literal">{recovery_path}</span>
          <CopyPath path={recovery_path} label="Copy previous file path" />
        </div>
      )}
      <WarningLines warnings={cleanup_warnings ?? []} />
      {children}
    </div>
  );
}
