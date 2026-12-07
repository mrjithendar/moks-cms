/** A settings section inside the calendar (Settings → Content settings), so its links do not leave the calendar. */
export const calendarSettingsHref = (section: string) => `/admin/calendar/settings?section=${encodeURIComponent(section)}`;
