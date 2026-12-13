## D-187 Newsletter through Mailchimp and browser notifications through standard Web Push (2026-12-11)

- **Decision.** Email marketing goes through Mailchimp (the owner's choice): readers join a Mailchimp audience with
  double opt-in, and a new blog or news post gets a Mailchimp campaign, prepared as a draft unless an admin chooses to
  send at once. Browser notifications use standard Web Push with the site's own VAPID keys and no third-party push
  service. Both are off until switched on (runtime settings `mailchimp`, `newsletter`, `web-push`).
- **No subscriber list here.** Email addresses stay in Mailchimp; the site keeps only anonymous browser push
  subscriptions (`push_subscription`: endpoint and keys, no account, no IP). Nothing new to export or erase per person.
- **No new dependency.** RFC 8291 encryption and RFC 8292 VAPID are ~150 lines on `node:crypto`; a test checks the
  RFC's worked example byte for byte. The `web-push` package would have added a dependency tree for the same thing.
- **Once per post.** `post_announcement` (one row per post) is written when a post first goes live and the job is
  deduplicated by post id, so edits, republishing, retries and several replicas announce nothing twice. A post dated
  more than 48 hours back is not announced, and a post that went live with both channels off is recorded as skipped so
  switching a channel on never announces old posts.
- **Draft by default.** A sent campaign reaches every subscriber and cannot be called back; a draft lets the owner
  check it in Mailchimp first.
- **Safety.** Push endpoints are accepted only on the known push services' hosts (https, no port): the site POSTs to
  them, so an arbitrary endpoint would be a request forgery path. The signup answers the same whether or not an
  address is already subscribed.
- **Not done.** Announcements for posts that only exist in the content repository (Mailchimp's RSS-to-email covers
  them), segments, and an admin test send.
