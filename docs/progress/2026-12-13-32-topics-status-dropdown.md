## Topics: the status filter is one dropdown (KAN-103, 2026-12-13)

The two rows of status chips on Editorial → Topics ("All … Published", then "More" with Held, Validation failed,
Rejected, Sent to update an article, Expired, Archived) are now a single **Status** dropdown in the filter form. Each
option shows its count, and the "More" statuses are grouped under that heading. Changing it applies the filter at
once (`TopicStatusSelect`, a client component that submits the form); without JavaScript, Apply does the same.
`?status=` links are unchanged. Test: `tests/editorial-views.test.ts`.
