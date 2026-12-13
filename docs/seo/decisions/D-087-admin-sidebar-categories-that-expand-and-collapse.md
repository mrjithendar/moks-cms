## D-87 Admin sidebar: categories that expand and collapse (owner request 2026-11-11)

"Make admin sidebar menu category wise and can be expand collapse." Same 37 links, regrouped by job: Overview
(Dashboard); Content (posts, pages, media, categories, tags, Python practice); Editorial & AI (editorial calendar,
review queue, news desk); Insights (search, analytics, keywords, reports…); Community (comments, messages, bookings);
Site settings; Operations; Account. Every category is a disclosure button (`aria-expanded`/`aria-controls`). Overview
and the current page's category are open by default; the current page's category is always open; choices are kept in
the browser (`localStorage`, key `admin-nav-open-v1`). A collapsed category shows the sum of its badges (pending
reviews, unread messages) as a pill, otherwise its item count. Expand all / Collapse all. Authors see only the
categories they have pages in. `components/admin/AdminNav.tsx`, `app/admin/layout.tsx`, `tests/admin-nav.test.tsx`.
