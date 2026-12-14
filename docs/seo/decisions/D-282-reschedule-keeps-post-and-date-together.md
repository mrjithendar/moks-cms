## D-282 A reschedule that cannot move the post keeps the old date (KAN-104 D, 2026-12-14)

- **Context.** Scheduling an item by hand saved the new date first and then moved the post. When the post was already
  scheduled and could not be moved (a fact-check error, a failed publication requirement, an error), the calendar
  showed the new date while the post still went out at the old time.
- **Decision (default; the owner had not decided, KAN-104 option D).** Keep the calendar and the post together. When a
  scheduled post cannot be moved, the item keeps its old date, time and schedule origin, and the note says why and
  that the post stays scheduled for its old time. The result returns the post's actual publish time. If the move only
  has to wait (D-192 queued request), the post is taken off its old time so it goes out once, at the new time.
- **Not changed.** An item whose post is not scheduled yet keeps the new date with a note, as before (nothing is
  published at a stale time there).
