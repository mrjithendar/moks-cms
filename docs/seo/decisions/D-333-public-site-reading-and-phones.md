## D-333 Public site: clearer article ending, newsletter higher, search in the phone header (UI and UX plan phase 2, 2026-12-15)

- **Why.** The owner approved the "jithendar.com UI and UX plan" ("Proceed with all phases", "You go with your
  recommendations") and reads the site mostly on an iPhone (~390px). The end of an article mixed boxes in no clear
  order; the newsletter box offered only browser notifications, which iPhone Safari tabs cannot receive; the home page
  put "Get new posts" at the very bottom; list pages hid their title; the phone header had no search; Ask the Blog could
  show twice on one page.
- **What.**
  - Article ending, in this order: body, Sources and Corrections, previous/next, one "Follow and ask" box (new posts by
    email or notification, and the Ask the Blog card where the corner chat does not already offer it), tags, the Hire me
    box, the author, Related reading, then comments. "Sign in to comment" is a plain link.
  - Hire me box after articles: shown only on the categories in Appearance → Hire me → "Hire me box: show on these
    categories" (comma-separated slugs; empty = no article). Default `aws-cloud, kubernetes, devops-sre,
    ai-engineering, ai-agents` (cloud, Kubernetes, DevOps/SRE, AI platform). A stored config without the field gets the
    default (no migration).
  - "Get new posts" is hidden when it has nothing to offer (no email form and no notifications in this browser) and
    drops the leading "Or" without an email form.
  - Home page: the box comes right after "Latest writing". Phones: tighter introduction and section spacing, 4 of the
    latest posts (all from 640px), cards as rows with a small thumbnail, compact topic rows.
  - One compact visible page header (`PageHeader compact`) on Blog, News, Projects, topic, tag, About and Search pages;
    a topic page shows the topic's name. Breadcrumbs stay in the JSON-LD only.
  - Search: a search button in the phone header, `/search?q=` links (kept in the address while typing), suggestions
    (popular tags, topics, recent posts) on an empty box, Ask the Blog when nothing matches, whole result card clickable,
    theme tokens for the placeholder and focus.
  - Ask the Blog once per page: no inline card where the corner button shows; the corner button is icon-only on phones;
    its question box is 16px and its buttons at least 40px.
  - A pinned "On this page" button on phones and tablets (below 1280px) once the reader is past the contents box.
  - Smaller: a visible focus ring round article cards, a 404 page listing recent posts and topics, a shorter Hire me page
    (contact buttons under the headline, skills and experience folded after the enquiry form), user manual diagrams on a
    dark background in dark mode.
- **Not changed.** Structured data, URLs, page cache, the Hire me box's text and other settings, and the admin pages
  apart from the new field and two lines of help text on the Ask the Blog settings.
