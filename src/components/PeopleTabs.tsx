import { NavLink, useLocation, useSearchParams } from "react-router";
import { routeByKey } from "../lib/appManifest";

/** Consistent underline sub-navigation across Staff, Role matrix, and Time off. */
export function PeopleTabs({
  employeeId,
  view,
  onSelectView,
}: {
  /** Active person on the current screen, overriding any stale URL query. */
  employeeId?: string | null | undefined;
  /** When on /employees, distinguishes Staff vs Role matrix. */
  view?: "people" | "matrix" | undefined;
  onSelectView?: ((next: "people" | "matrix") => void) | undefined;
} = {}) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const employee =
    employeeId !== undefined ? employeeId : params.get("employee");
  const suffix = employee ? `?employee=${encodeURIComponent(employee)}` : "";
  const matrixSuffix = employee
    ? `?view=matrix&employee=${encodeURIComponent(employee)}`
    : "?view=matrix";
  const onEmployees = pathname === routeByKey.employees.path;
  const activeStaff = onEmployees && view !== "matrix";
  const activeMatrix = onEmployees && view === "matrix";
  const activeTimeOff = pathname === routeByKey.availability_pto.path;
  return (
    <nav className="people-tabs" aria-label="People sections">
      {onEmployees && onSelectView ? (
        <button
          type="button"
          className={`people-tab${activeStaff ? " is-active" : ""}`}
          aria-current={activeStaff ? "page" : undefined}
          onClick={() => onSelectView("people")}
        >
          Staff
        </button>
      ) : (
        <NavLink
          className={`people-tab${activeStaff ? " is-active" : ""}`}
          to={`${routeByKey.employees.path}${suffix}`}
        >
          Staff
        </NavLink>
      )}
      {onEmployees && onSelectView ? (
        <button
          type="button"
          className={`people-tab${activeMatrix ? " is-active" : ""}`}
          aria-current={activeMatrix ? "page" : undefined}
          onClick={() => onSelectView("matrix")}
        >
          Role matrix
        </button>
      ) : (
        <NavLink
          className={`people-tab${activeMatrix ? " is-active" : ""}`}
          to={`${routeByKey.employees.path}${matrixSuffix}`}
        >
          Role matrix
        </NavLink>
      )}
      <NavLink
        className={`people-tab${activeTimeOff ? " is-active" : ""}`}
        to={`${routeByKey.availability_pto.path}${suffix}`}
      >
        Time off
      </NavLink>
    </nav>
  );
}
