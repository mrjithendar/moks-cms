## D-212 The Calendar opens with the automation overview, what needs attention and this week (2026-12-13, KAN-61)

- **Problem.** Editorial → Calendar opened with three banners stacked one above the other (publishing policy and
  pause, stuck items, items past their date) and a one-line cadence. What the automation did (D-155's automation
  overview) was only on Pipeline. The owner asked (KAN-61, subtasks KAN-68–71) to keep the calendar page as it is
  and add, on top, an overview of the automation and what needs a person.
- **Decision.**
  - **Automation overview** (`components/editorial/AutomationOverview.tsx`) moves from Pipeline to the top of the
    Calendar, with its 7 / 30-day switch (`?days=30`, kept across the filters). Every number links to the list it
    counts (`OVERVIEW_LINKS`): topics to Topics with the matching filter (`?status=all`, `?status=scheduled`, the
    filter ids Topics uses since KAN-63), articles to the Pipeline group holding them (`#progress`, `#scheduled`,
    `#attention`), published to the calendar's Published view. Its header also says which publishing policy is in
    force (with Change), and has the Pause button while the policy is automatic.
  - **Needs attention** (`components/editorial/NeedsAttention.tsx`) replaces the three banners: one row per kind,
    in this order, each with its count and one action: automatic publishing paused (Resume), no publishing policy
    (Choose one), items at a failed step (Show them, Pipeline), items stuck past the threshold (the list, as before,
    and the threshold link), items past their date (Show them, the calendar's past-date filter) and drafts ready for
    review (Review them, Pipeline). The card is not drawn when no row applies. `AutomationBanner` is removed.
  - **This week** (`components/editorial/ThisWeek.tsx`): scheduled this week, drafts ready to schedule, overdue, the
    next five dated items that are not published (soonest first, each linking to its item), and where the dates live
    (the connected calendar's line, D-186). It replaces the "Calendar" section that held that line.
  - **Quick actions**: Run discovery, Run validation, Run scheduling (the same buttons as Topics) and Add an item
    (jumps to the form).
  - Everything below (filters, items, bulk bar, Add an item) is unchanged.
  - **Pipeline** keeps its groups and the stuck-items banner; in place of the overview it links to the Calendar's
    (`?days=30` carries the window). Its groups now have ids (`attention`, `progress`, `review`, `ready`,
    `scheduled`, `published`) so the Calendar can link to them.
- **Cost.** One more read on the Calendar (the overview's queries), run in the same `Promise.all` as the page's own.
- **Not changed.** No setting, flow, state or migration; the numbers are the same functions as before
  (`automationOverview`, `stuckItems`, `listCalendar`).
