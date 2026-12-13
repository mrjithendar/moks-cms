## D-61 Report PDFs: ReportLab in the agent, stored in R2 by the web app (owner request, 2026-11-10)
The owner asked for weekly/monthly reports as rich PDFs saved in R2 (v1 D-09 had chosen print-to-PDF). ReportLab is pure
Python (no Cairo/Pango system libraries, unlike WeasyPrint), so the CPU-only slim image stays slim. `report_flow`
renders the PDF (cover, KPI cards with direction-aware deltas, daily-clicks chart vs. the previous period, top-articles
chart, the checked summary, styled tables) and hands it to the web callback, which stores it with the site's existing R2
client under a private, unguessable key; admins get a 5-minute presigned link. The legacy path (SEO_ORCHESTRATOR=legacy)
still produces CSV + printable HTML only.
