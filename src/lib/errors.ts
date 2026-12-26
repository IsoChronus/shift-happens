import type { AppError } from "./ipc";

/** A backend error in plain words. Codes and record IDs stay out of the text;
 * records that block the change are named. */
export function describeError(error: AppError): string {
  const names = error.context.dependency_names ?? [];
  let message = error.message;
  if (names.length) {
    const total = Math.max(
      error.context.dependency_count ?? names.length,
      names.length,
    );
    const shown = names.slice(0, 3);
    const more = total - shown.length;
    message += ` Used by: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
  }
  // Text exports and late notifications have no separate file details panel.
  const { destination_path, recovery_path, cleanup_warnings } = error.context;
  if (destination_path) message += `\n${destination_path}`;
  if (recovery_path) message += `\nRecovery location · ${recovery_path}`;
  for (const warning of cleanup_warnings ?? [])
    message += `\n${describeError(warning)}`;
  return message;
}

export function describeWarnings(warnings?: readonly AppError[]): string {
  return (warnings ?? []).map(describeError).join(" ");
}
