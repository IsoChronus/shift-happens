import { NavLink, useSearchParams } from "react-router";
import { routeByKey } from "../lib/appManifest";

/** Staff and Time off, the two pages behind "People" in the navigation rail. */
export function PeopleTabs() {
  const [params] = useSearchParams();
  const employee = params.get("employee");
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
