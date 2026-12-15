# Newsletter (Mailchimp) and browser notifications (D-187)

Readers can follow the site two ways, from a **Get new posts** box at the end of every article (blog, news and projects) and on the homepage:

- **Email newsletter, through Mailchimp.** The reader types an address; Mailchimp emails a confirmation link (double
  opt-in) and only confirmed addresses get campaigns. Addresses live in Mailchimp only: this site never stores them
  and never logs them. Unsubscribing is Mailchimp's own link in every email.
- **Browser notifications (Web Push).** The reader presses *Notify me in this browser* and allows notifications. The
  same button turns them off again (or the browser's site settings). Standard Web Push with the site's own VAPID keys:
  no third-party push service or library; the browser's own push service (Google for Chrome and Edge, Mozilla for
  Firefox, Apple for Safari) carries an encrypted message it cannot read.

When a blog or news post goes live for the first time, a background job (`post_announce`) prepares the Mailchimp
campaign and sends the browser notification. Each part has its own switch. Both are on by default (since 2026-12-15):
browser notifications work at once with the site's own keys, and the signup form and campaigns start by themselves once
the Mailchimp key and audience ID are saved. Until then readers see only the notification button, and nothing calls
Mailchimp.

## Setup (requires manual configuration)

1. **Mailchimp account.** In Mailchimp: Profile → Extras → API keys → Create a key. Copy the audience ID from
   Audience → Settings → Audience name and defaults. Verify the domain you will send from (Website → Domains), so
   campaigns are not marked as sent on Mailchimp's behalf.
2. **Admin → Settings → Integrations → Mailchimp:** paste the API key and the audience ID and save. The page shows the
   audience's name and member count when they work.
3. **Admin → Settings → Email & notifications → Newsletter:**
   - *Show the newsletter signup after articles and on the homepage*: on by default. The signup uses the same Turnstile human check as the contact
     form, so Turnstile must be set up (it is on jithendar.com).
   - *When a new post goes live*: **Prepare a draft campaign** (default: you review and press Send in Mailchimp),
     **Send the campaign to all subscribers at once**, or **Do nothing in Mailchimp**.
   - *Reply-to address*: required for campaigns; an address on the domain you verified. *From name*: empty = the site's
     name.
4. **Admin → Settings → Email & notifications → Browser notifications:** on by default. Optional: *Contact for push
   services* (`mailto:` or `https:`; empty = `mailto:` the newsletter reply-to). The VAPID keys are made and stored
   (sealed) automatically; to use your own pair, set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in the deployment.
5. **Deploy** the release that has migration `0084_newsletter_web_push.sql` (two new tables). Nothing else changes in
   Kubernetes.

Instead of the admin, every value can come from the deployment (for jithendar.com, the `jithendar-com-env` Secret):
`MAILCHIMP_API_KEY`, `MAILCHIMP_AUDIENCE_ID`, `NEWSLETTER_SIGNUP_DISABLED=true` (to switch it off), `NEWSLETTER_CAMPAIGNS=draft|send|off`,
`NEWSLETTER_FROM_NAME`, `NEWSLETTER_REPLY_TO`, `WEB_PUSH_DISABLED=true` (to switch it off), `WEB_PUSH_SUBJECT`, `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`. A value saved in the admin wins (the VAPID keys can only come from the deployment). To generate a VAPID pair yourself:

```sh
node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log('VAPID_PUBLIC_KEY='+c.getPublicKey('base64url'));console.log('VAPID_PRIVATE_KEY='+c.getPrivateKey('base64url'))"
```

Changing the VAPID keys later makes every existing browser subscription stop working (browsers must subscribe again).

## What is announced, and when

- Blog and news posts only (not projects), not marked noindex, the **first** time they go live: published now, a
  scheduled post whose time came, or a post published from the editorial calendar or an approved SEO draft.
- Once per post, ever (`post_announcement` primary key). Editing a live post, or unpublishing and publishing it again,
  announces nothing. A post dated more than 48 hours back when it goes live (restored, imported, back-dated) is not
  announced.
- When both channels are off at that moment, the post is recorded as skipped: turning a channel on later never
  announces older posts.
- Posts that reach the site only from the content repository's image (never published in Admin → Posts) are not seen
  by this. Mailchimp's own RSS-to-email campaign on the site's feed (`/feed.xml`) is an alternative for those.

## How it works

| Part | Where |
| --- | --- |
| Settings | `src/lib/runtime-settings.ts` groups `mailchimp`, `newsletter`, `web-push`; pages in `src/app/admin/settings/sections/follow.tsx` |
| Signup and push actions | `src/app/_actions/follow.ts` (rate limited per IP; Turnstile for signed-out readers; a hidden field catches bots) |
| Reader box | `src/components/follow/FollowBox.tsx` (server gate) and `FollowForm.tsx`; Turnstile loads only once the email box is focused |
| Service worker | `public/sw.js`: shows the notification, opens only same-site links; registered only when a reader turns notifications on |
| Mailchimp client | `src/lib/follow/mailchimp.ts` (Marketing API v3; errors carry Mailchimp's title and status only) |
| Web Push | `src/lib/web-push/crypto.ts` (RFC 8291 aes128gcm, RFC 8292 VAPID ES256, `node:crypto` only), `service.ts` (subscriptions, sending) |
| Announcement job | `src/lib/follow/announce.ts`, queued from `afterChange` in `src/lib/posts.ts` |
| Tables | `push_subscription` (endpoint and its two keys, no account or IP), `post_announcement` (one row per post: campaign id, statuses, counts) |

- **Campaign retries.** A transient Mailchimp failure (5xx, 429, network) retries the job (up to 6 attempts). The
  campaign id is saved as soon as it exists, so a retry fills the same campaign instead of creating a second one. A 4xx
  (bad key, unverified sender) is recorded as failed and shown on the Newsletter page.
- **Push delivery.** 10 at a time; a subscription the push service reports gone (404/410) is deleted at once, one that
  fails 10 times in a row is deleted too. Messages live 24 hours at the push service.
- **Safety.** A browser's endpoint is accepted only on the known push services' hosts (https, no port), so the site
  never posts to an arbitrary or internal address. Logs hold counts and Mailchimp's error titles, never addresses or
  endpoints.

## Not covered

- Segments, tags beyond `website`, and per-category newsletters.
- A test send of a campaign from the admin (use Mailchimp's own test send on the draft).
- Notifications for projects, or for posts only in the content repository.
