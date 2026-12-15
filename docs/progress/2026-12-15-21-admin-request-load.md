## Admin → System → Request load: what each request costs the server (feature, 2026-12-15)

**Before:** "the admin is slow" could only be guessed at from outside: the request metrics went to Prometheus and the
traces to a collector that answered 503, and neither showed how many requests one click set off or how many database
queries each ran.

**After:** /admin/system/load (linked from System status) lists the last 5, 15 or 60 minutes of requests on the web pod
that answers: per route and kind (page load, click or preload, form or API) the count, total, average, p95 and slowest
server time, database queries per request and time spent waiting on other services; plus the pod's CPU, event-loop
delay and memory per minute.

**How:** `src/lib/request-stats.ts` keeps the last 5,000 requests per process from the `BaseServer.handleRequest` spans,
counts queries through the Drizzle logger against the active trace, and adds up outgoing `fetch`/`http` spans per
trace. In memory only; each pod has its own numbers. Tests: tests/request-stats.test.ts.
