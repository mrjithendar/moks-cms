## D-331 Admin on a phone: tables as cards, a sticky menu bar, compact stats, confirmations (UI plan phase 1a, 2026-12-15)

**Asked.** The owner approved the site-wide UI and UX plan ("jithendar.com UI and UX plan", phase 1 first) and asked
for the shared fixes that make every admin page usable on a phone (about 390px wide) before the page-by-page work.

**Found.** Every admin table was a wide table that scrolled sideways on a phone, so the action column was off screen.
The phone menu bar scrolled away with the page and did not say which page was open. Stat tiles stacked one per row at
a large size, so a dashboard was four screens of numbers. Inputs at 14px made iPhone Safari zoom in on every tap.
Seven removals ran on one tap with no question (tags, categories, messages, bookings, users, API keys, payments).
Some status pills said the wrong word (a banned user read "Spam", an expired key "Archived", a revoked key
"Rejected"). The models page showed "experiment running" for an A/B rate that is not measured anywhere.

**Done.**

- `Table` marks its table `data-stack` (opt out with `stack={false}`). Below 640px globals.css draws each row as a
  card: the first cell as its title, every other cell under its column's name. `TableLabels` (mounted once in the
  admin layout) copies each column's visible header text onto the body cells as `data-label`, so no page had to
  change. Empty cells are hidden on a phone.
- The admin menu bar is sticky under the site header at every width, shows "Menu · current page", and its rows are
  44px tall on a phone. Pinning stays a desktop action.
- `Stat`, the dashboard widgets and the SEO `KpiCard` are marked `data-stat`; on a phone any grid of two or more
  goes two to a row, with smaller padding and numbers. The duplicate `Stat` in the CrewAI page uses the shared one.
- On a phone every text input, select and textarea is 16px, so Safari no longer zooms in.
- `ConfirmForm` asks before a removal (window.confirm); the question names what goes. A form with several buttons
  asks only for the button that carries `data-confirm`.
- `StatusPill` takes a `label`, so the colour and the words can differ: Banned, Verified, Unverified, Active,
  Expired, Revoked.
- Muted text in headers, pills and stat labels uses `text-fg-muted` (slate-600) instead of slate-500 for contrast.
- The models page shows "Not measured yet" for the A/B rate (no fake metrics).

**Not done here.** Overlays that should open in place, the last tabs, folding filters, sticky save bars and the
worst pages one by one are later PRs of the same plan.
