## Newsletter signup and browser notifications on by default (D-187, 2026-12-15)

**Before:** the newsletter signup and browser notifications (D-187) stayed off until an admin ticked them in
Settings → Email & notifications. The owner asked to enable both fully now and add the Mailchimp keys later.

**After:** both are on unless switched off. Browser notifications work at once: readers see *Notify me in this browser*
after every article and on the homepage, and new blog and news posts notify subscribed browsers, with the VAPID keys the
site makes and stores itself. The email form and the draft campaigns start by themselves once the Mailchimp API key and
audience ID are saved (Integrations → Mailchimp); until then the form is hidden and nothing calls Mailchimp. Campaigns
still default to drafts.

- `src/lib/runtime-settings.ts`: the two switches are now inverted `NEWSLETTER_SIGNUP_DISABLED` / `WEB_PUSH_DISABLED`
  (the checkbox still asks the positive question, ticked by default). Nothing was ever stored for the old names.
- `src/lib/follow/config.ts`: `signup` and `enabled` default to true.
- `tests/newsletter.test.ts`: the defaults, and a post published with no Mailchimp keys notifies browsers only.
- Docs: `docs/NEWSLETTER_PUSH.md`, `docs/settings/environment.md`, `.env.example`, user guide.
