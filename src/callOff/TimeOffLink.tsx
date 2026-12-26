import { Link } from "react-router";
import { calendarHref } from "../lib/availabilityPto";

/** Links to Time off pre-filled with the absent employee and optional dates. */
export function TimeOffLink({
  employeeId,
  name,
  startDate,
  endDate,
}: {
  employeeId: string;
  name: string;
  startDate?: string | undefined;
  endDate?: string | undefined;
}) {
  return (
    <Link
      to={calendarHref({
        employee_id: employeeId,
        start_date: startDate,
        end_date: endDate,
      })}
    >
      {startDate && !endDate ? "View" : "Add"} time off for {name}
    </Link>
  );
}
