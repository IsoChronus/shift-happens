import { Link } from "react-router";
import { calendarHref } from "../lib/availabilityPto";

/** Links to Time off pre-filled with the absent employee and optional dates. */
export function TimeOffLink({
  employeeId,
  name,
  startDate,
  endDate,
  className,
}: {
  employeeId: string;
  name: string;
  startDate?: string | undefined;
  endDate?: string | undefined;
  className?: string | undefined;
}) {
  return (
    <Link
      className={className}
      to={calendarHref({
        employee_id: employeeId,
        start_date: startDate,
        end_date: endDate,
      })}
    >
      {startDate && !endDate ? "View" : "Open"} time off for {name}{" "}
      <span aria-hidden="true">→</span>
    </Link>
  );
}
