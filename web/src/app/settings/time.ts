// Times as Ledger writes them: in the user's own time zone (America/New_York), labelled EST or EDT.

import { plural } from '../../ui/format.ts';

const NY = 'America/New_York';
const timeOfDay = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const dayAndTime = new Intl.DateTimeFormat('en-US', { timeZone: NY, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: NY });

/** "2026-11-11", the day in that time zone. */
export const localDay = (at: number | Date): string => dayOf.format(at);

/** "2:28 PM EST" today, "Nov 4, 9:28 AM EST" on another day. */
export function clock(at: number | Date, now: number = Date.now()): string {
  return dayOf.format(at) === dayOf.format(now) ? timeOfDay.format(at) : dayAndTime.format(at);
}

/** "just now", "12 minutes ago", "3 hours ago", "2 days ago". */
export function ago(at: number, now: number = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  if (minutes < 60 * 36) return `${plural(Math.round(minutes / 60), 'hour')} ago`;
  return `${plural(Math.round(minutes / 1440), 'day')} ago`;
}
