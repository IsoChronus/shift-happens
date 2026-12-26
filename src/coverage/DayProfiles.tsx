import { memo } from "react";
import { weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import {
  dayProfile,
  profileClock,
  type Stretch,
  type WeeklyStaffing,
} from "./weeklyNeeds";

const span = (stretch: Stretch) =>
  `${profileClock(stretch.from)}–${profileClock(stretch.to)}: ${stretch.people}`;

/** Daily staffing stretches in words, respecting the workplace workweek start. */
export const ProfileList = memo(function ProfileList({
  week,
  orderedDays,
}: {
  week: WeeklyStaffing;
  orderedDays: readonly Weekday[];
}) {
  return (
    <dl className="wn-profile-list">
      {orderedDays.map((day) => (
        <div key={day}>
          <dt>{weekdayLabels[day]}</dt>
          <dd>{dayProfile(week, day).map(span).join(", ")}</dd>
        </div>
      ))}
    </dl>
  );
});
