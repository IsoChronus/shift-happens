import { NavLink, useSearchParams } from "react-router";
import { routeByKey } from "../lib/appManifest";

/** Staff and Time off, the two pages behind "People" in the navigation rail. */
export function PeopleTabs({
  employeeId,
}: {
  /** Active person on the current screen, overriding any stale URL query. */
  employeeId?: string | null | undefined;
} = {}) {
  const [params] = useSearchParams();
  const employee =
    employeeId !== undefined ? employeeId : params.get("employee");
  const suffix = employee ? `?employee=${encodeURIComponent(employee)}` : "";
  return (
    <nav className="segmented people-tabs" aria-label="People pages">
      <NavLink to={`${routeByKey.employees.path}${suffix}`}>Staff</NavLink>
      <NavLink to={`${routeByKey.availability_pto.path}${suffix}`}>
        Time off
      </NavLink>
    </nav>
  );
}
