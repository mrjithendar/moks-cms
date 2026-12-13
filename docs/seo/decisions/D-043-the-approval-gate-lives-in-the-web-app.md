## D-43 The approval gate lives in the web app
The brief keeps human approval as the only way to publish. Trusting the agent's `approve` decision wouldn't be
enough, because anything that can call `/runs/{id}/resume` could forge one. So the admin approve route records an
approval (`seo_draft_approvals`: approver, exact accepted change ids, expiry, single use), and the agent's publish
callback goes through `publishWithApproval`, which re-checks all of it plus "approver still admin". The agent's
writes are limited to its own drafts, with every change saved as `pending`. The static no-publish test now also scans
`src/lib/seo-agent`, and `publishNewArticle` was added to the allowed callers of `updatePost`.
