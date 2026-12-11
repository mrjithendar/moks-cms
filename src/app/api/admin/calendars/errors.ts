import { ConnectionError } from "@/lib/calendars/store";
import { CalendarProviderError } from "@/lib/calendars/types";
import { SeoApiError } from "@/lib/seo-intel/http";

/** Connection and provider errors are the admin's to read (they never hold credentials); others stay generic. */
export async function calendarCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ConnectionError) throw new SeoApiError(e.message, e.status, e.status === 404 ? "not_found" : "invalid");
    if (e instanceof CalendarProviderError) throw new SeoApiError(e.message, e.code === "auth" ? 409 : e.code === "unavailable" ? 502 : 400, `calendar_${e.code}`);
    throw e;
  }
}
