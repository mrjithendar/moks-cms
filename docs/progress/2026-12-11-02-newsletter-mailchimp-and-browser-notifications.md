## Newsletter (Mailchimp) and browser notifications (2026-12-11, owner request)

The owner asked for email marketing and web notifications with Mailchimp, "no headache". D-187.

- Readers: a **Get new posts** box at the end of every article and on the homepage: email signup into a Mailchimp audience (double
  opt-in, Turnstile, rate limited, addresses never stored here) and a browser notification button that turns on and
  off again. Each part shows only while its switch is on.
- On a blog or news post's first publication, job `post_announce` prepares a Mailchimp campaign (draft by default,
  or sent, or nothing) and sends Web Push to subscribed browsers. Once per post; never for back-dated posts.
- Web Push is written on `node:crypto` (RFC 8291/8292), no new dependency; the encryption matches the RFC's worked
  example in the tests. VAPID keys are made and stored sealed when not configured.
- Admin: Settings → Integrations → Mailchimp (key, audience, connection check); Email & notifications → Newsletter
  (switches, reply-to, latest campaigns with status and link) and Browser notifications (switch, keys, subscriber
  count). Integrations directory and health include Mailchimp.
- Migration `0084_newsletter_web_push.sql` (+ rollback): `push_subscription`, `post_announcement`.
- Docs: `docs/NEWSLETTER_PUSH.md`, `.env.example`, `docs/settings/environment.md`, user guide "Newsletter and browser
  notifications", `docs/PRIVACY.md`.
- Tests: `tests/web-push.test.ts` (8), `tests/newsletter.test.ts` (11). **Not tried against a real Mailchimp account
  or in a real browser.** Requires manual configuration (Mailchimp API key, audience ID, reply-to).
