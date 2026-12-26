import type { ReactNode } from "react";
import type { AppError } from "../lib/ipc";
import { CopyPath } from "./CopyPath";

function WarningLines({ warnings }: { warnings: readonly AppError[] }) {
  return warnings.map((warning, index) => (
    <p key={index}>
      {warning.message}
      {warning.context.destination_path && (
        <>
          {" "}
          <span className="literal">{warning.context.destination_path}</span>
        </>
      )}
    </p>
  ));
}

/** Show recovery advice once, alongside any other warnings about the copy. */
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
    <>
      {hasForeignKeyWarning && (
        <div className="notice notice-error" role="alert">
          <p>
            This copy was saved, but the database has broken links between some
            records. Keep this file for recovery.
          </p>
          {children}
        </div>
      )}
      {other.length > 0 && (
        <div className="notice notice-warn" role="status">
          <WarningLines warnings={other} />
          {!hasForeignKeyWarning && children}
        </div>
      )}
    </>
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
    <div className="notice notice-error" role="alert">
      <p>{failure.message}</p>
      {destination_path && (
        <div className="cluster">
          <span className="literal">{destination_path}</span>
          <CopyPath path={destination_path} />
        </div>
      )}
      {recovery_path && (
        <div className="cluster">
          <span>Previous file saved at:</span>
          <span className="literal">{recovery_path}</span>
          <CopyPath path={recovery_path} />
        </div>
      )}
      <WarningLines warnings={cleanup_warnings ?? []} />
      {children}
    </div>
  );
}
