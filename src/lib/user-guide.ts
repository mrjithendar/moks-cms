/**
 * The in-app user guide (Admin → User manual): how the CMS works, page by page, plus an FAQ. Plain data so the home
 * page can search and filter it in the browser, and so every entry can be a page of its own (the helpers at the end of
 * this file: contents, reading order, related entries). `adminOnly` entries describe pages that only admins (and
 * read-only demo accounts, which see what an admin sees) can open; authors do not get them.
 *
 * Keep entries short and factual, and update them when a page changes: the page descriptions in each admin route are
 * the source these were written from.
 */

export const GUIDE_SECTIONS = [
  "Getting started",
  "Content",
  "Editorial & AI",
  "SEO agent, AI & ML",
  "Insights",
  "Community",
  "Site settings",
  "Operations",
  "Account",
] as const;
export type GuideSection = (typeof GUIDE_SECTIONS)[number];

export type GuideEntry = {
  id: string;
  kind: "guide" | "faq";
  section: GuideSection;
  title: string;
  /** One line, shown in the list. */
  summary: string;
  /** Paragraphs; a line starting with "- " is a list item. */
  body: string[];
  /** The admin page this is about, when there is one. */
  href?: string;
  /** Extra words people search for (synonyms). */
  keywords?: string[];
  adminOnly?: boolean;
  /** A draw.io diagram (public/guide/<name>.drawio.svg; source in docs/guide/diagrams/<name>.drawio). */
  diagram?: { name: string; alt: string };
};

const guides: GuideEntry[] = [
  // Getting started
  {
    id: "tour",
    kind: "guide",
    section: "Getting started",
    title: "A tour of the admin",
    summary: "How the admin is organised and where to find things.",
    href: "/admin",
    keywords: ["overview", "navigation", "menu", "sidebar", "dashboard", "start", "help", "architecture", "filter", "pin", "favourite", "collapse", "icons", "admin settings", "editorial calendar", "sections"],
    diagram: { name: "cms-architecture", alt: "Readers and staff reach the Moks CMS web app through the edge. The web app stores content in PostgreSQL, sessions in Redis and media in Cloudflare R2, and sends email. The SEO agent syncs Google data, drafts through LiteLLM and writes drafts and metrics to PostgreSQL." },
    body: [
      "Moks CMS runs the whole publication from one admin: writing and publishing, search and audience data, AI drafting, comments and enquiries, site design and operations.",
      "The menu on the left has two parts, each a heading you open and close: Editorial calendar, where content is planned, written and measured, and Admin settings, how the site and the admin are run. Editorial calendar is open and Admin settings closed until you open it; the browser remembers what you opened or closed, and the part holding the page you are on is always open. A closed part shows the total of its badges. Every entry inside opens a submenu with its pages. On a computer or tablet, point at an entry (or click it) and its pages open in a panel beside the menu. On a phone, an entry opens in place, the one you are working in is open, and the browser remembers which entries you opened. An entry shows the total of its badges (pending reviews, unread messages, comments to moderate), so nothing that needs attention is hidden.",
      "- Editorial calendar → Calendar: the calendar and its Pipeline, Topics and Results, then the Review queue and Promotion, then Content settings. Every content setting is there and only there (the editorial workflow from topic discovery to promotion, and content types, comments and title and meta templates), with Content sources, Content topics and Profiles & playground beside them in its list of groups.",
      "- Editorial calendar → Posts (All posts, Add new post, Categories, Tags), Keywords (Keyword opportunities, Striking distance, Content gaps, Cannibalization, Tracked keywords), Media, Pages (All pages, Add new page, Hire me page) and Comments (All comments, Messages, Bookings).",
      "- Editorial calendar → SEO tools, in three parts: Content (Recommendations, Content audit, Internal linking, Content analytics), Traffic (Search performance, Visitor analytics, Page insights, SEO-AI reports) and Authority & health (Technical health, Backlinks, AI visibility, Redirects). Keywords and SEO tools are drawn while the SEO agent is set up.",
      "- Admin settings → Dashboard, Users (All users, Privacy requests, Profile, API keys), Billing, Appearance (Customise, Menus, Homepage, Typography & colours), Tools (Site health, Cache, Backups, Export & import, Data sync, Database, Audit log), AI & automation, Settings and Practice. Nothing there creates or edits content.",
      "- AI & automation (while the SEO agent is set up): Flows & crews (CrewAI console, Flows, Runs, Crews, CrewAI reports, Categories, Skills, Configuration; Schedules is part of Flows) and Models & data (ML models, Article index). It was called AI & SEO until December 2026, when its SEO pages moved to the Editorial calendar.",
      "- Settings: one entry per group of Admin settings, under three headings: Site & people (General, Users & access, Billing & payments, Appearance & theme), Connections & AI (Integrations, Email & notifications, AI & SEO, Media & storage) and Security & operations (Security & privacy, System & operations, Python practice). The content settings are not there: they are the Editorial calendar's.",
      "Filter menu, at the top, finds a page by name: type a few letters and press Enter to open the first match.",
      "The star beside a page pins it: pinned pages are listed first, under Pinned. Collapse menu, at the bottom, narrows the menu to icons. Help, above it, opens this manual.",
      "The Dashboard greets you with the number of items that need attention across the publication.",
      "On a phone, the Menu button at the top shows the current page and opens the same list.",
    ],
  },
  {
    id: "roles",
    kind: "guide",
    section: "Getting started",
    title: "Roles: admin, author, reader and demo",
    summary: "What each kind of account can see and do.",
    href: "/admin/users",
    keywords: ["permissions", "access", "role", "rights", "read-only", "demo"],
    diagram: { name: "roles-and-access", alt: "Admins and demo users can open every page. Changes from admins and authors pass the role check; changes from demo users are refused with a read-only notice." },
    body: [
      "- Admin: every page, every setting.",
      "- Author: writes and publishes their own posts, manages their author profile and API keys, and moderates comments.",
      "- Reader: a public account for commenting; no admin access.",
      "- Demo (read-only): sees every admin page an admin sees, with real data, but cannot save, publish, delete, send or run anything, and cannot download backups. A banner at the top of each page says so.",
      "Admins change roles in Admin → Users. A role change or ban signs the person out straight away.",
    ],
  },
  {
    id: "demo-mode",
    kind: "guide",
    section: "Getting started",
    title: "Exploring with a demo account",
    summary: "What you can try while signed in as a read-only demo user.",
    keywords: ["demo", "read-only", "trial", "evaluate", "explore", "presentation"],
    body: [
      "A demo account shows the CMS exactly as the site owner uses it. Open any page, use filters, date ranges and search, open articles in the editor and read reports.",
      "Anything that would change something (Save, Publish, Delete, Send, Sync, Generate, Approve) is refused with a read-only notice and nothing is stored. AI and paid external calls are never made, so exploring costs nothing.",
      "Good places to start: Dashboard, Posts (open one in the editor), Search performance, Content audit, Review queue, Appearance (look at the previews), Settings, System status and this guide's FAQ.",
    ],
  },
  {
    id: "find",
    kind: "guide",
    section: "Getting started",
    title: "Using this manual",
    summary: "Browse the contents, search, read a guide on its own page and print the manual.",
    keywords: ["search", "filter", "manual", "documentation", "docs", "faq", "contents", "print", "pdf", "navigation", "breadcrumbs"],
    body: [
      "The manual's home lists every guide by category, the FAQ and the settings reference. The contents on the left (under Contents on a phone) list every guide and question; each opens on its own page, which has its own address to bookmark or share.",
      "A guide's page shows where you are (User manual, the category, the guide), who the page is for, an On this page list, the text and its diagram, where the page is in the admin, the settings of that page with their defaults, related guides, and links to the previous and next page in reading order.",
      "Print / Save as PDF on a guide prints that guide without the menus. Printable manual on the home opens the whole manual on one page, with a contents list, for printing or saving as a PDF.",
      "Type in the search box to match titles, summaries, text and common synonyms (for example “publish”, “backup” or “password”); a suggestion opens that guide. Choose an area to narrow the list, or switch between Guides, FAQ and Settings.",
      "Settings lists every setting and option of the CMS with what it does and its default value, from Appearance to the SEO agent and MCP scopes, each under the page that holds it.",
      "Each article links to the admin page it describes. The address bar keeps your search and filters, so you can bookmark or share a view of the guide.",
    ],
  },

  // Content
  {
    id: "posts",
    kind: "guide",
    section: "Content",
    title: "Writing and publishing posts",
    summary: "Create, review, schedule and publish articles, news and projects.",
    href: "/admin/posts",
    keywords: ["article", "blog", "write", "draft", "publish", "schedule", "news", "project", "status", "workflow"],
    diagram: { name: "publishing-workflow", alt: "An idea becomes a draft, goes to review and is published by a person. AI drafts wait in the review queue; approving publishes and submits them, rejecting changes nothing." },
    body: [
      "Posts lists every article, news item and project with its status: draft, review, published or archived. Filter and search the list, then open a post in the editor.",
      "A post needs a title, a slug (its address), a description used for listings and search results, a category and a content type. News and curated posts also need at least one source.",
      "Publish or schedule from the editor's own buttons, or schedule an item from the Editorial calendar. A calendar item becomes published when its linked post is published.",
      "Publishing or scheduling is refused when another published or scheduled post already has the same title or meta description (letter case, accents and punctuation aside); the message names that post, so update it instead of adding a second copy. An admin can press Publish this copy anyway. Files pushed from the site's repository and the API get the same refusal (HTTP 409), also for a new draft, and a file pushed to an address that now redirects to a post is refused with that post's address.",
      "Each published post has an Insights view with its search and visitor data.",
    ],
  },
  {
    id: "bulk-seo",
    kind: "guide",
    section: "Content",
    title: "Bulk SEO editing",
    summary: "Edit the SEO title, meta description and noindex of many posts in one table.",
    href: "/admin/posts/seo",
    keywords: ["seo", "meta description", "search title", "noindex", "bulk", "many posts", "snippet"],
    body: [
      "Posts → Bulk SEO editing lists posts with their SEO title, meta description and noindex as fields you can change in place. The counters are the editor's: the SEO title shows its length (at most 110), the meta description its length out of 160 (50–160). An empty field uses the post title or the summary, shown greyed in the field.",
      "Filter by section and category, and show only posts with a missing SEO title, a missing or short meta description (under 70 characters, what the SEO checks flag), or noindex. Authors see their own posts only.",
      "Save changes saves the changed rows only. Each row is saved like Update in the editor: the same checks, a new revision and an entry in the audit log. A row that fails keeps your edit and says why: an invalid value (a published post's SEO title needs at least 10 characters, its meta description at least 50), a post you may not edit, or a newer save of that post elsewhere. For the last one, Load latest takes the newer version, and Overwrite with mine replaces only its SEO fields on the next Save.",
      "Unsaved edits stay in the page until you save them; leaving the page asks first.",
    ],
  },
  {
    id: "editor",
    kind: "guide",
    section: "Content",
    title: "The editor",
    summary: "Visual and Markdown editing, blocks, images and keyboard shortcuts.",
    href: "/admin/posts",
    keywords: ["tiptap", "markdown", "blocks", "shortcuts", "keyboard", "format", "image", "embed", "callout", "table"],
    body: [
      "Markdown is the stored format. The visual editor is a view over it, so switching between Visual and Markdown never loses anything. If a document contains something the visual editor cannot show exactly, it opens in Markdown mode and says why.",
      "Insert blocks with + (searchable) or by typing / in an empty paragraph. Callouts, figures, galleries, buttons, embeds (YouTube and Vimeo), video, audio, details, an FAQ (questions and answers) and a table of contents are available as blocks.",
      "- Save: Ctrl/⌘ S",
      "- Undo / redo: Ctrl/⌘ Z / Ctrl/⌘ Shift Z",
      "- Move a block: Alt Shift ↑ / ↓",
      "- Duplicate a block: Ctrl/⌘ Shift D",
      "- Delete a block: Alt Shift Backspace",
      "Images come from the media library or are uploaded by choosing, dropping or pasting. Alt text is required. The featured image can be chosen, uploaded or generated, with a focal point.",
    ],
  },
  {
    id: "pinned-posts",
    kind: "guide",
    section: "Content",
    title: "Pinned (sticky) posts",
    summary: "Keep chosen posts at the top of the homepage and their section and topic pages, for good or until a date.",
    href: "/admin/posts",
    keywords: ["pin", "pinned", "sticky", "stick", "top", "featured", "front page", "homepage", "order", "unpin", "expire"],
    body: [
      "An admin pins a post in the post editor: Status & publishing → Pin to the top, optionally with Pinned until (India Standard Time), then saves. The pin is saved like every other change (version check, revision, audit log). Authors see the pin but cannot change it.",
      "Pinned posts come first on the homepage lists (Latest and Projects) and on the post's section page (Articles, News, Projects) and topic page, most recently pinned first, then every other post by date. A post is listed once: page 2 continues where page 1 stopped.",
      "Pinned until is optional. Once that time has passed the post is listed by date again, with nothing to run; Posts shows Pin ended. Leave it empty to keep the post pinned until you untick Pin to the top. Duplicating a post does not copy its pin.",
      "Appearance → Blog & articles → Pinned posts: Pinned posts at the top (at most) caps how many pinned posts go first (empty = no limit; the rest are listed by date; 0 turns pinning off without unpinning anything), and “Pinned” label on cards adds a label to them (off by default).",
      "Feeds, sitemaps, the news sitemap, llms.txt, search, tag and author pages always keep date order: pinning never changes what is new.",
    ],
  },
  {
    id: "seo-analysis",
    kind: "guide",
    section: "Content",
    title: "SEO & readability in the editor",
    summary: "Live checks while you write: focus keyphrase, search title and description, headings, links, images and readability.",
    href: "/admin/posts",
    keywords: ["seo", "readability", "keyphrase", "keyword", "focus keyword", "flesch", "passive voice", "checklist", "yoast", "pre-publish", "analysis"],
    body: [
      "The post editor's SEO & readability panel checks the post as you write. It updates when you pause typing (about half a second), so typing stays smooth on long articles. It uses the same rules as the content audit that runs after publishing, so the editor and Content audit agree.",
      "Focus keyphrase (optional): the words you want the post to be found for. It is saved with the post and readers never see it. The panel checks that it appears in the title, the SEO title (or the title it defaults to), the meta description (or the summary), the URL slug, the first paragraph and at least one subheading. Matching ignores capitals and treats hyphens as spaces, so \"kubernetes ingress\" matches \"Kubernetes-Ingress\" and the slug kubernetes-ingress. Keyword density is not scored: repeating a phrase does not help.",
      "SEO checks: search title length (20–60 characters), meta description length (70–160), one H1 (the title; use H2 and below in the text), heading order (no skipped levels), alt text on every image, internal and external links, and a cover image.",
      "Readability checks, on the running text only (code, tables, HTML and blocks such as callouts are left out): sentences over 20 words (more than a quarter is flagged), paragraphs over 150 words, more than 300 words without a subheading, passive voice (more than one sentence in ten) and the Flesch reading ease (below 25 is flagged). They are English heuristics: treat them as hints, not rules.",
      "Publish and Schedule first show this checklist with what needs attention. It is advice only: Publish anyway (or Schedule anyway) always goes ahead, and Update on a published post saves straight away.",
    ],
  },
  {
    id: "pages",
    kind: "guide",
    section: "Content",
    title: "Pages",
    summary: "About, contact, policies and other standalone pages.",
    href: "/admin/pages",
    keywords: ["about", "contact", "privacy", "terms", "policy", "static page"],
    body: ["Pages are standalone pages that are not part of a feed: About, Contact, privacy policy, terms and so on. They use the same editor as posts."],
  },
  {
    id: "seo-suggest",
    kind: "guide",
    section: "Content",
    title: "Suggest an SEO title or meta description",
    summary: "Let AI offer three search titles or meta descriptions from the text you wrote; you pick one or edit it.",
    href: "/admin/posts",
    keywords: ["seo title", "meta description", "suggest", "ai", "search appearance", "snippet", "search title", "style guide", "llm", "litellm"],
    body: [
      "In the post and page editors, open Search appearance in the sidebar. Under the SEO title and Meta description fields, ✨ Suggest title and ✨ Suggest description ask a model for up to three options, written from the title, summary and text in the editor (your unsaved changes included) and, once the post or page is saved, the searches it already appears for in Google (Search Console, last 28 days).",
      "The options follow the site's style guide, the same one the SEO agent writes with. The model is told to use only facts in the article; an option that is too long or too short for the field, or that names a number or year the article does not state, is left out.",
      "Use puts an option in the field, where you can edit it. Nothing is saved until you click Save draft, Update or Publish as usual. Check every option against the article before you save.",
      "The buttons are switched off, with the reason next to them, when no model is set up (LiteLLM) or the site's LiteLLM budget is used up. Each suggestion is one model call on the site's key and counts against that budget; a person can ask for 30 suggestions in 10 minutes.",
      "Who can use it: whoever can edit the post or page (admins; authors on their own posts and on pages).",
    ],
  },
  {
    id: "media",
    kind: "guide",
    section: "Content",
    title: "Media library",
    summary: "Upload images, video, audio and PDFs; see where each file is used.",
    href: "/admin/media",
    keywords: ["images", "upload", "files", "video", "audio", "pdf", "r2", "storage", "generate image", "ai image", "generate video", "image generation", "unused", "bulk delete", "select", "alt text", "suggest alt text", "accessibility", "vision"],
    body: [
      "Media keeps every uploaded file. Images are served in modern formats (AVIF/WebP) at the right size for each screen.",
      "Images up to 10 MB upload through the site; video, audio and PDFs up to 200 MB upload directly to storage.",
      "A file shows where it is used, and cannot be deleted while a post still uses it. Removing an image from a post never deletes the file.",
      "Filter by usage to find Unused files (not named by any post, page or site setting); a notice at the top says how many there are and how much space they take. Press Bulk select, then Select all on page, or Select all matching to take every unused file across pages (up to 200 at a time), and Delete permanently. Files still in use are always kept.",
      "Media → Generate makes images and short video clips with AI, through LiteLLM. Choose what it is for (featured image, illustration, diagram, social graphic, thumbnail, avatar, product, infographic, clip or your own), a style preset and the options the model offers, optionally start from an article's title, summary or whole text, and press Generate. The job runs in the background: you can leave the page. History shows every job with its prompt, state, time and results; open one to download, set as the featured image, generate again or reuse the request.",
      "With the SEO agent, the Visual crew plans the image, writes the model prompt, checks each image against the brief and writes the title, alt text, caption and tags from the finished picture. Without it, or with “Let the Visual crew write the prompt” unticked, your words are sent with the style preset and you write the alt text.",
      "Every kept image is in this library with its tags; Attachment details show how it was generated.",
      "AI alt text: in an image's Attachment details, ✨ Suggest alt text asks a vision model to describe what is visible, in at most 125 characters, without “image of” and without naming anyone. The suggestion is shown for review: edit it if needed, then Accept and save (it goes into the Alt text field and is saved, keeping the title, caption, description and tags) or Reject. Nothing is saved until you accept.",
      "For every public image missing alt text at once, an admin presses ✨ Suggest alt text for N images on the library page. It runs in the background in small batches (you can leave the page; Stop ends it after the image it is on) and its suggestions go to Media → Alt text suggestions, where each is accepted, edited or rejected. Private images are left out: suggest them one by one.",
      "The model is the LiteLLM alias in Editorial calendar → Settings → AI alt text (empty: the web app's default alias). It is used only when LiteLLM's model info says it reads images (supports_vision); otherwise the button says so and sends nothing. Each call is counted against this site's LiteLLM key and its budget; when the budget is used up, nothing is suggested and the message says so.",
    ],
  },
  {
    id: "media-generate",
    kind: "guide",
    section: "Content",
    title: "Generate images and video",
    summary: "Make featured images, illustrations, social graphics and short clips with AI, in the background, and follow every job.",
    href: "/admin/media/generate",
    keywords: ["ai image", "generate image", "generate video", "featured image", "cover image", "thumbnail", "linkedin", "infographic", "avatar", "style preset", "visual crew", "litellm", "image job", "history", "variations", "plan images", "news illustration", "ai-generated label"],
    body: [
      "Create: choose image or video, optionally an article to start from (its title, summary or whole text), what the image is for, a style preset, the shape and size, how many alternatives, and the options the model offers (a reference image, transparent background, quality). Only options the model takes are shown. Press Generate: the request returns at once and the job runs in the background.",
      "A job is Pending, Queued, Running, Reviewing, then Completed, Failed or Cancelled. You can cancel it while it runs, and leave the page: it keeps going. If the server restarts mid-job, it is started again.",
      "Results go to the media library with a file name, title, alt text, caption and tags. Choose one to download, edit its details, set it as the article's featured image, generate again or reuse the request.",
      "History lists every job (an admin sees everyone's) with its prompt, crew run, state, time, number of results and errors; open one to see the brief, the prompt sent to the model, the parameters and what LiteLLM charged.",
      "In the post and page editors there are three things, each one click and made in the background: under Featured image, ✨ Generate featured image makes one 16:9 image from the title, summary, category and tags; in the toolbar, ✨ AI image → Article image makes one 3:2 image of the selected text or the section you are in, and ✨ AI image → Infographic drafts an infographic from it. A small card shows where the job is (Queued, Preparing content, Generating image, Validating result, Saving image, Completed), how long it has run and why it failed; you can cancel it and keep writing. When it is done, check the image and its alt text, then Use as cover or Insert image (it goes where your cursor was, even if you wrote more meanwhile), Regenerate or Dismiss. Nothing in the post changes until you approve it and save. Every other option (styles, image types, several images, shapes, video) is in Media → Generate.",
      "News illustration is the image type for news stories: an editorial illustration that must never pass for a photograph of a real event or person (the Photorealistic and Cinematic looks are refused for it).",
      "Images an image model made carry a small “AI-generated” label for readers in articles, and a compact “AI” mark on listing cards. Drawn infographics and diagrams and your own uploads are never labelled. An admin can switch the label off in Editorial calendar → Settings → AI image labels.",
    ],
  },
  {
    id: "infographics",
    kind: "guide",
    section: "Content",
    title: "Infographics",
    summary: "Key numbers, steps, comparisons, timelines and checklists from your article, drawn with exact words and numbers.",
    keywords: ["infographic", "chart", "key numbers", "statistics", "process", "steps", "comparison", "timeline", "checklist", "takeaways", "figure", "data visual", "architecture diagram", "flow diagram", "pipeline"],
    body: [
      "In the post and page editors, ✨ AI image → Infographic in the toolbar (or Insert → Infographic) makes an infographic for the article or page you are writing; it starts drafting from the selected text or your section at once.",
      "Choose a layout (Key numbers, Process or steps, Comparison, Timeline, Checklist or takeaways, Architecture or flow, or Choose for me), a shape (Landscape 16:9, Portrait 4:5 or Square 1:1) and light or dark colours.",
      "Architecture or flow draws stages joined by arrows (side by side on a wide shape, stacked on a tall one): each stage has a name, its components (separated by commas, up to four, each drawn as a box) and an optional note. A drafted diagram keeps only components the article names; the others are left out and listed.",
      "✨ Draft from the text fills it in from the article's current text, around the Focus you give (the selected text or the section you are in, if any). With the SEO agent, the Visual crew drafts it as a run of the Image generation flow (AI & automation → Runs shows it; it takes a little longer while the run starts); without it, one text-model call does. It may only use what the article says: an item with a number the article does not contain is left out, and you are told which. Or press Start blank and write it yourself; that needs no AI.",
      "Edit every field, press Preview, check the alt text (written from the items), then Insert infographic or Use as cover. The site draws the picture itself, so every word and number is exactly as you wrote it. The image is kept in the media library with its alt text, its full text in the description and the tag infographic.",
      "Drafting counts against this site's LiteLLM budget (at most 20 drafts per author every 10 minutes). Write in Latin script: other scripts and emoji may not render.",
    ],
  },
  {
    id: "taxonomy",
    kind: "guide",
    section: "Content",
    title: "Categories and tags",
    summary: "Organise posts by topic; fix or merge tags in one place.",
    href: "/admin/categories",
    keywords: ["category", "tag", "topic", "merge", "rename", "rss", "feed"],
    body: [
      "Categories are the topics that organise posts. Each has its own page and RSS feed.",
      "Tags are free-form labels. Renaming a tag (Admin → Tags) fixes it on every post; renaming it onto an existing tag merges the two.",
    ],
  },
  {
    id: "practice",
    kind: "guide",
    section: "Content",
    title: "Python practice",
    summary: "Problems, roles, the code runner and the AI tutor for /python-practice.",
    href: "/admin/practice",
    keywords: ["python", "exercises", "problems", "coding", "tutor", "challenge", "executor"],
    body: [
      "Python practice manages the interactive coding exercises on the public site: problems, engineering roles and topics, the daily challenge, the sandboxed code runner, the AI tutor and abuse signals.",
      "Its settings (execution, quotas, the AI tutor, the leaderboard, retention) are in Settings → Python practice; the page links there.",
      "A new problem is saved as a draft; quality checks and duplicate detection run on save, and you publish it once it validates. Every save creates a new version, and old submissions keep pointing at the version they were graded against.",
    ],
  },

  // Editorial & AI
  {
    id: "calendar",
    kind: "guide",
    section: "Editorial & AI",
    title: "Editorial calendar",
    summary: "Plan articles, generate and improve their drafts, and schedule them to publish.",
    href: "/admin/calendar",
    adminOnly: true,
    keywords: ["plan", "schedule", "pipeline", "ideas", "workflow", "generate draft", "improve", "unscheduled", "delete", "overdue", "past date", "reschedule", "publishing policy", "pause", "automatic publishing", "target keyword", "day view", "week", "month", "content settings", "settings groups"],
    body: [
      "One row of tabs at the top: Scheduled, Unscheduled, Published and All filter the list below by phase, each with its count (the calendar opens on Scheduled; Unscheduled items have no date, so that tab has no month or week grid), and Pipeline, Topics, Results, SEO and Settings open those pages. SEO is one place for the keyword views and the content SEO tools: a list on the left (All queries, Striking distance, Low CTR, Rising, New, Lost / declining, Cannibalization, Content gaps and Tracked keywords under Keywords; Recommendations, Content audit, Internal linking and Content analytics under Content), the open one on the right with its filters above its list. Settings is one place for every content setting (only there since December 2026): a list of groups on the left (Topic discovery, Editorial planning, Article generation, Publishing & scheduling, Promotion and Reports & history for the editorial workflow; Content & publishing, Content sources, Content topics and Profiles & playground for content), and the open group on the right with all its settings one after the other. The open group lists its sections under it, to jump to one. On a phone the groups are a drop-down instead. A saved form opens its group again at that form, with the message there. Every item is Unscheduled, Scheduled or Published. The filters narrow the list by source, draft state, date, category and cluster, search titles, and sort by date, priority, title or newest. Month, Week and Day open on today in the site's time zone; a day's number in the month or week opens that day.",
      "The bar at the top says which publishing policy is in force (Settings, top right, to change it) and whether automatic publishing is paused, with the Pause / Resume button. With no policy chosen nothing is scheduled or published by itself. Each item also shows where it is in the pipeline when that matters (Researching and writing, Drafted with images pending, Validated, Scheduled, or a failed step with the reason): see Editorial automation.",
      "An item whose date has passed while its post is not scheduled says \"date passed\" next to its date, and a note at the top counts them: Show them (the Date filter, Past their date) lists those items, each saying what it needs. Choose a new date with Schedule, finish the draft, or delete the idea. System status counts them under Editorial calendar.",
      "Each item has an arrow before its title: expand it to edit the brief and act on it, collapse it to scan the list.",
      "The draft is checked first: an item linked to a post shows that draft; a post with the same title (a draft you wrote, or an article already published) is linked by itself; a link to a deleted or trashed post is cleared, and the item is planned again (no longer in review). With no draft and nothing published, the item offers Generate draft.",
      "- Generate draft: creates the draft post and, when the SEO agent is set up, writes the article into it (Writing… while it works).",
      "- Improve (once a draft exists): the SEO agent reads the current draft, checks it against fresh research and replaces it with a revised version, unless you edit the post meanwhile. Add instructions if you want something specific.",
      "- Schedule: pick a date and time (the site's time zone; 09:00 when empty). If the draft is written and ready to publish, its post is scheduled and publishes by itself then. Otherwise the date is kept and a note says what is missing (no draft yet, outline only, fact-check errors, fields the post still needs); fix it and press Schedule again. Unschedule returns the post to draft. An item you schedule or unschedule is yours: the automation never schedules it by itself afterwards.",
      "- Delete: removes the item from the calendar; its post is kept, and a scheduled post goes back to draft.",
      "Ideas are added automatically every week, each with its source (the Source filter): Search Console (queries with demand and no article), ML query clusters (groups of related searches with at least 100 impressions in 28 days that no article covers), Google Analytics (the next topic for readers of your most engaging articles), AI (questions readers asked Ask the Blog at least twice that no article answered, and the Promotion crew's best ideas) and editorial ideas. At most two per source a week, and none while twelve automatic ideas are still waiting without a draft or a date. Delete an idea you do not want: it is not suggested again.",
      "Add your own ideas with Add an item: a title, and optionally a category, a planned date and time, a target keyword (the search query the article should rank for) and notes. The target keyword is part of the brief: the writer aims at it, the publishing checks warn when the title, description or text leave it out, and the item shows it with a link to its numbers in Keywords. Set or change it later under the item's Brief.",
      "From Keywords, Plan in calendar on a query opens Add an item with that query as the target keyword; Draft new article adds the item at once (with the query as its target keyword) and starts its draft.",
    ],
  },
  {
    id: "editorial-automation",
    kind: "guide",
    section: "Editorial & AI",
    title: "Editorial automation",
    summary: "What happens to a calendar item after its draft is written: images, checks, and your publishing policy.",
    href: "/admin/calendar/settings",
    adminOnly: true,
    keywords: ["publishing policy", "fully automated", "approval", "drafts only", "pause", "emergency stop", "resume", "limits", "per day", "per week", "publishing times", "preparation", "pipeline", "validation failed", "image failed", "publish failed", "news"],
    body: [
      "Editorial calendar → Settings → Publishing and scheduling decides what the automation may do. Nothing is decided for you: until you choose a policy, nothing is scheduled or published automatically, and every limit starts empty (no limit).",
      "Each item moves through: Planned → Researching and writing (the SEO agent's Editorial Crew) → Drafted, images pending (its cover is generated) → Images ready, checking → Validated → Scheduled → Published. The checks are the same as publishing (fields, images, links), plus no fact-check errors and a cover image. A failed step stops the item with its reason: Writing failed (Generate again), Image failed (set or generate a cover in the editor), Validation failed (fix the post: it is checked again after you save), Publishing failed.",
      "- Fully automated publishing: a validated item with a planned date is scheduled for that time, or the next free slot your limits and publishing times allow, and published then by itself. Time-sensitive news is scheduled at once and may move an evergreen item the automation scheduled to its next free slot (never one you scheduled). An undated evergreen item waits for a date.",
      "- Generate and schedule, but require editorial approval: a validated item gets a proposed date and time; it is published only after you review it and press Schedule.",
      "- Generate drafts only: items stop at Validated; you schedule each one.",
      "Pause all automatic publishing (in Settings or on the calendar) stops it at once: nothing is scheduled automatically, and posts the automation scheduled stay scheduled but are not published when due. After Resume they are checked again and go out. Posts you scheduled yourself are not affected.",
      "Just before publishing, a post the automation scheduled is checked again; if it no longer passes (say its cover was removed), it goes back to draft with Validation failed instead of going out. A publishing error is retried with growing waits; after five failures the post goes back to draft with Publishing failed.",
      "Start writing this many hours before publication delays a dated item's draft until then (news is always written at once). Every step is recorded in the item's history and in the audit log as editorial-automation.",
      "Three flows feed the calendar. Find content topics runs on its schedule and asks each source only when it is due (Editorial calendar → Settings → Topic discovery: X trends and searches, DataForSEO keyword ideas for your seed keywords, the content sources' stories, Search Console gaps and content ideas; default intervals are 60 minutes for content sources and content ideas, 360 for X, 1440 for Search Console gaps, and empty for DataForSEO; leaving an interval empty skips that source on scheduled runs, while Run now still checks enabled non-paid sources). The same story found in several places becomes one topic with all its sources, times and measurements; a topic or content idea it already imported, or one that repeats an article published or on the calendar, is not stored again. A source that fails waits a little longer each time, while the others carry on. Discovery never validates, ranks, schedules or writes. Check X access first: discovery only calls the X endpoints your account may use, and X requests count towards the monthly request cap.",
      "Validate calendar topics starts when new topics wait. The Editorial Strategist judges each one (relevance, freshness, search intent, SEO opportunity, originality, plausibility, and overlap with your articles from Search Console and the site's own articles) and stores an improved title, description, angle, audience and keywords beside the original words, with a score, an explanation and the sources it relied on. Each topic becomes valid, invalid (rejected, or a suggestion in Content audit when an article should answer it), held (not enough to decide; looked at again after a day) or failed (tried again later, at most three times). With Topic validation's rules on, a valid topic one of your articles already ranks for becomes a Content audit or Technical SEO suggestion instead. Nothing is scheduled here.",
      "Schedule topics starts when valid topics wait. It ranks them with fixed weights (Editorial calendar → Settings → Topic ranking shows them) and gives the best, at most five a run, calendar dates within your publishing limits and times (Source: Topic discovery), never two topics in one slot and never one topic twice. The rest stay valid for the next run. Each topic keeps its score and the sentence that explains it. Nothing is written or published here: writing starts as Publishing and scheduling says.",
      "Before an article is written, its research is checked (Editorial calendar → Settings → Research checks): the researcher marks every fact as confirmed, reported or unconfirmed with its date, and must have read enough independent sources. When it has not, nothing is written: the item shows Research failed with what was missing (add the documentation site under Agent limits, or sources to the brief, and generate again). The writer states confirmed facts plainly, attributes reported ones, leaves out or marks unconfirmed claims, keeps analysis recognisably its own and never copies a source's wording. A draft that misses its planned primary keyword in the title, meta description or text gets a warning, and a draft that was never published takes a clean address (slug) from its final title.",
      "Images in drafts (Editorial calendar → Settings → Images in drafts): besides its cover, a calendar draft can get article images (each from one section's own text, at the end of that section) and infographics (drafted by the Visual crew from the section richest in figures and drawn by the site with the article's own words and numbers). They are added to the draft, never to a published post; the item waits for them before its checks, a failed one is noted but never holds publishing back, and the publishing checks validate every image (alt text, stored on the site).",
    ],
  },
  {
    id: "editorial-pipeline",
    kind: "guide",
    section: "Editorial & AI",
    title: "Editorial pipeline",
    summary: "Where every calendar item is, what the automation did, and what needs you.",
    href: "/admin/calendar/pipeline",
    adminOnly: true,
    keywords: ["pipeline", "automation overview", "status", "failed", "retry", "cancel", "history", "images status", "publication status"],
    body: [
      "Editorial calendar → Pipeline. At the top, the automation overview: the last and next topic discovery, the last scheduling run, and over the last 7 or 30 days the topics discovered and validated, topics scheduled and rejected, articles generated, drafts whose images were done, articles scheduled and published, failed jobs, and items at a failed step now. Every number comes from the pipeline's own records.",
      "Below, every item by where it is: Needs attention (a failed step, with the reason), In progress (planned, researching and writing, drafted with images pending, checking), Ready (validated), Scheduled (with the time, and whether the automation scheduled it) and Published (last 14 days). Each row shows its cover and images, its topic score, a link to its writing run, and its recent history. Generate again retries a failed draft, Retry images asks for a failed cover or images again, Cancel stops a writing run, and Preview / edit opens the post.",
    ],
  },
  {
    id: "editorial-results",
    kind: "guide",
    section: "Editorial & AI",
    title: "Editorial results and the topic model",
    summary: "What calendar articles achieved against what their topics were predicted to do, and the topic model learned from it.",
    href: "/admin/calendar/results",
    adminOnly: true,
    keywords: ["results", "feedback loop", "outcomes", "measured", "predicted", "topic model", "clicks", "impressions", "sessions", "by source", "by category"],
    body: [
      "Editorial calendar → Results. Every published calendar article is measured in Search Console (clicks, impressions, position) and GA4 (sessions, engaged sessions, key events, when GA4 is connected) over its first 7 days, its first 28 days and days 29 to 56. A window is filled in only once the synced data reaches its last day; until then it says not yet. Nothing is estimated.",
      "Beside each article is the score its topic had when it was scheduled. The page groups the articles by where the topic was found (X, news, Search Console gaps, content ideas, added by a person) and by category, and says how closely the predicted scores ordered the articles compared with their 28-day clicks.",
      "Measure and train now (or a schedule of the SEO feedback flow) trains the topic model on these articles: it learns which ranking factors went with more clicks than the median calendar article. It is tested on the newest articles it did not learn from, against the fixed ranking weights, and becomes active only when it ranks them better with confidence; a retrain that does not leaves no model active. The model is reported here; scheduling always uses the fixed weights.",
    ],
  },
  {
    id: "editorial-topics",
    kind: "guide",
    section: "Editorial & AI",
    title: "Topic discovery history",
    summary: "Discovery runs, and every topic by what validation decided, scored and explained.",
    href: "/admin/calendar/topics",
    adminOnly: true,
    keywords: ["topics", "discovery runs", "valid topics", "invalid topics", "held topics", "failed topics", "rejected topics", "trends", "candidates", "validate", "schedule"],
    body: [
      "Editorial calendar → Topics lists the discovery runs (when, how many topics, how many new, what each source returned, any error) with Run discovery, Run validation and Run scheduling, then the topics in tabs: New (not validated yet), Valid, Invalid, Held, Failed, On the calendar and Rejected. Each topic shows its improved title (and the words it was found with), the validator's explanation, description, angle, audience and evidence links, its validation and rank scores with the sentence that explains the rank, how often and when it was seen, its sources with links, and its calendar entry. Validate runs the Editorial Strategist on one topic now; Schedule gives a valid topic a calendar date now; Add anyway counts a topic as valid and schedules it; Reject keeps it out; Restore sends a rejected topic back to be validated again.",
    ],
  },
  {
    id: "review",
    kind: "guide",
    section: "Editorial & AI",
    title: "Review queue",
    summary: "AI-drafted changes waiting for your approval.",
    href: "/admin/review",
    adminOnly: true,
    keywords: ["approve", "ai", "claude", "draft", "seo", "pending", "queue"],
    body: [
      "The AI (through LiteLLM) drafts improvements and new articles; they wait here for a person. Nothing goes live until you approve an article.",
      "Approving publishes it and submits it to search engines. The sidebar badge shows how many drafts are ready.",
      "Tabs: Articles, News, Not reviewed and Published, each with its count. Filter by search, status (ready, being written, failed, scheduled), kind (optimisation or new article), change type, priority and age, and sort by priority, date or number of changes.",
      "- Not reviewed lists published articles that were never reviewed, or not in the last 90 days, and have no draft in the queue, oldest first, with when they were last reviewed and their open recommendations. Review now (one article) or select up to 25 and press Review selected.",
      "- Rescan for re-review, at the top, sends the next 5, 10 or 25 articles on that list for an AI review: each gets a fresh check of its facts, versions, links, title and meta description. Each one is a model run with a cost, so you confirm first. The drafts appear under Articles as they finish.",
      "- Select drafts to Regenerate them (a fresh review replaces their pending changes) or Reject them together. Approving stays one article at a time, from its review page.",
      "A draft shown as being written with no drafting run behind it (the run failed, was stopped or never started) turns Failed by itself once the agent's flow time limit plus 5 minutes has passed (about 35 minutes by default); open it and press Try again, or select it and Regenerate. Failed drafts are not counted as waiting.",
    ],
  },
  {
    id: "news-desk",
    kind: "guide",
    section: "Editorial & AI",
    title: "Content flows",
    summary: "Flows that find, rank and draft source-grounded content (news or anything else) for review, each on its own schedule.",
    href: "/admin/crewai/flows?kind=content",
    adminOnly: true,
    keywords: ["content flows", "jobs", "crew jobs", "news", "content sources", "sources", "feeds", "topics", "profiles", "playground", "analytics", "budget", "cost"],
    body: [
      "Content flows live under AI & automation → Flows (there is no separate Newsroom since 2026-11-21; until 2026-11-23 they were called crew jobs and had a Jobs page of their own). A content flow reads content sources, ranks what it finds and drafts content grounded in those sources; news is one kind of content it writes. Nothing publishes without your approval.",
      "- Content flows (Flows → Content flows, New content flow): what each writes (news stories, or evergreen blog articles from the same grounded facts), where it starts from (content sources, ranked and drafted by the News Desk crew, and/or content ideas, which go on the editorial calendar for the Editorial crew), its sources, topics, categories, schedule, models, its own quality gates (empty = the shared ones) and caps, with versions and rollback. Run now, Dry run, Pause and Clone are on its row. The switch at the top (\"Content flows on\") pauses every content flow; sources, flows and profiles stay as they are, and the other flows are not affected. If it says content flows are switched off by the deployment, NEWS_DESK_ENABLED is false there and must be removed before the switch works.",
      "- Runs: a content flow's runs are flow runs, listed under the content flow's name with what each drafted. A run's page adds the timeline, the articles it drafted, every candidate with its score and the reason it was picked or left out, and Retry failed drafts / Rerun flow. Runs of this flow (on a content flow's page) lists only its runs.",
      "- Content sources, Content topics and Profiles & playground are groups of Editorial calendar → Settings, and Content analytics an entry of its SEO list (they were under AI & SEO → Content until December 2026).",
      "- Content sources: the feeds and official APIs content flows read (robots.txt honoured, paywalled sites refused), and how they are fetched.",
      "- Topics: content topics mapped to the site's categories; your corrections train the classifier weekly.",
      "- Content profiles & playground: versioned writing and image styles any content flow writes with, and a playground to try them; proposed versions need your approval. Writing profiles come first (with the playground), then image profiles, each with the content flows that use it.",
      "- Content analytics: what content flows drafted and how it performs once published.",
      "- Shared settings moved to where they belong: content flow limits under Settings → Agent limits, models and quality gates under Settings → AI & drafts, topic classification and ranking under Settings → ML & retrieval, log retention under Settings → Run history. LLM spend counts in LiteLLM's budgets (Settings → Integrations → LiteLLM).",
    ],
  },
  {
    id: "promotion",
    kind: "guide",
    section: "Editorial & AI",
    title: "Promotion",
    summary: "Where each article is worth sharing, with drafted posts.",
    href: "/admin/promotion",
    adminOnly: true,
    keywords: ["social", "share", "linkedin", "marketing", "distribution", "strategy", "reshare", "evergreen", "syndicate", "newsletter", "digest", "reddit"],
    body: [
      "Promotion suggests where each published article is worth sharing, drafts posts for you to edit and post yourself, and suggests new article ideas that already have an audience. Nothing is posted automatically.",
      "Strategies, the first tab, shows seven ways to promote and the articles each applies to right now:",
      "- Launch new articles: posts for each channel in an article's first two weeks (Draft posts).",
      "- Reshare evergreen articles: older articles still earning search clicks and not shared for 90 days. Reshare reopens their channels (the last post is kept as a record) and drafts fresh posts with a new angle. Channels you dismissed stay dismissed.",
      "- Refresh, then reshare: articles whose search clicks fell by 30% or more. Refresh first sends the article for an AI review in the review queue; publish the refreshed version, then reshare it.",
      "- Syndicate to dev.to and Hashnode: post the full article there with the canonical URL pointing to your site, so search engines credit the original.",
      "- Answer questions in communities: Reddit threads that ask what an article answers. Answer in the thread; link only where it helps.",
      "- Link new articles from your own site: suggested internal links to recent articles, accepted in Internal linking.",
      "- Newsletter digest: a ready issue with this week's articles and one evergreen pick, links tagged utm_source=newsletter. Copy it into your newsletter tool.",
    ],
  },

  // Insights
  {
    id: "search-performance",
    kind: "guide",
    section: "Insights",
    title: "Search performance",
    summary: "Google Search Console clicks, impressions, CTR and position.",
    href: "/admin/search",
    adminOnly: true,
    keywords: ["google", "search console", "gsc", "seo", "clicks", "impressions", "ctr", "position", "queries"],
    body: [
      "Search performance shows Google Search Console data for a period, compared with the previous one. Change the date range and search type to explore.",
      "Data arrives through Data sync; if numbers look stale, check the latest run there.",
    ],
  },
  {
    id: "analytics",
    kind: "guide",
    section: "Insights",
    title: "Visitor analytics and page insights",
    summary: "Google Analytics 4 traffic, and every page joined with its search data.",
    href: "/admin/analytics",
    adminOnly: true,
    keywords: ["ga4", "google analytics", "traffic", "visitors", "sessions", "landing pages", "audience"],
    body: [
      "Visitor analytics shows Google Analytics 4 data for the chosen period.",
      "Page insights lists every page with Search Console data, joined with its GA4 landing-page sessions and the CMS article, so you can see which articles bring search visitors.",
    ],
  },
  {
    id: "keywords",
    kind: "guide",
    section: "Insights",
    title: "Keywords and recommendations",
    summary: "Keyword opportunities and evidence-backed suggestions.",
    href: "/admin/keywords",
    adminOnly: true,
    keywords: ["keyword", "difficulty", "volume", "dataforseo", "opportunities", "tracked", "suggestions", "recommendations"],
    body: [
      "Keyword opportunities (Editorial calendar → Keywords, or the calendar's SEO tab) come from your Search Console data (anonymised queries are not included, so totals are partial). Search volume and keyword difficulty come from DataForSEO when it is configured. Its views (All queries, Striking distance, Low CTR, Rising, New, Lost / declining, Cannibalization and Content gaps) are the list on the left of the SEO tab, with Tracked keywords after them; switching view keeps your filters (period, contains, position, impressions, intent, cluster, device, country, brand). On a phone the list is a drop-down. The menu lists Striking distance, Content gaps and Cannibalization by name. Track the keywords you care about.",
      "Each query offers Plan in calendar (Add an item on the calendar, with the query as the target keyword), Draft new article, Draft optimization for the page that ranks, Track and Ignore.",
      "The Contains filter also narrows Cannibalization (queries that contain the words) and Content gaps (clusters whose topic or any of whose queries contains them). Content gaps show the head query's search volume, difficulty and intent from DataForSEO when they are known.",
      "Recommendations are rule-based, evidence-backed suggestions. Scores are priorities, not forecasts. Approving records your decision; nothing is changed on the site. AI explanations are labelled and should be verified. Narrow the list with the filter bar above it: Status (pending, approved, rejected or all, with counts) and Category.",
    ],
  },
  {
    id: "content-audit",
    kind: "guide",
    section: "Insights",
    title: "Content audit and technical health",
    summary: "Article quality scores and a weekly crawl of the public site.",
    href: "/admin/content-audit",
    adminOnly: true,
    keywords: ["audit", "quality", "score", "crawl", "broken links", "canonical", "sitemap", "robots", "meta", "technical seo"],
    body: [
      "Content audit lists every published article, weakest first; the Collection filter above it shows articles or news, with their counts. Hover, tap or focus a number to see the issues behind it.",
      "Technical health is a weekly polite crawl of the public site: robots.txt, sitemaps, status codes, redirects, canonicals, titles, meta descriptions, headings, alt text, structured data (including FAQPage that must match the page and custom JSON-LD that must follow the site's rules), broken links, orphan pages and more.",
      "Its AI crawler check compares robots.txt with the policy in Settings → AI & SEO → Robots.txt & AI crawlers (site.json's default with your choices over it) and requests the home page as each allowed AI crawler; it also warns when the robots.txt served is not the one those settings produce, for example a stale cached copy.",
      "When Cloudflare or another firewall turns the crawler away (HTTP 403 or 429, or a challenge page), the scan shows one Crawler blocked warning with how many addresses were refused, instead of broken links and status errors: allow the crawler (User-Agent JithendarSEOAudit) at the CDN and scan again. An AI crawler request refused that way from the site's own server is reported as can't verify, not as an error.",
    ],
  },
  {
    id: "redirects",
    kind: "guide",
    section: "Insights",
    title: "Redirects and 410 Gone",
    summary: "Send old addresses to new ones, or tell search engines a page is gone for good.",
    href: "/admin/redirects",
    adminOnly: true,
    keywords: ["redirect", "redirects", "301", "308", "410", "gone", "moved", "old url", "old address", "404", "slug", "hits"],
    body: [
      "Editorial calendar → SEO tools → Redirects lists every redirect the site answers. Renaming a post, page or category adds its redirect by itself; add others here, for example for an address of an old site or one a 404 report shows.",
      "- Old path: the address that shows nothing now, starting with / (a full address of this site works too). A redirect from an address that is live (a published post or page, a category, a tag with posts, an author, a page the site itself serves) is refused: it would hide that page.",
      "- Redirect to: a path on this site. To send visitors to another site, tick External target and enter the full https:// address; without the tick only paths on this site are accepted.",
      "- 410 Gone: for an address removed for good with nothing to replace it (spam, a deleted page). It answers 410 so search engines drop it; no redirect may end at it.",
      "No chains, no loops: when the target already redirects, the new redirect points straight to where that one ends, and redirects that pointed to the old path are moved to the new target. A save that would make a loop is refused with the loop spelled out.",
      "Hits and Last hit count the requests each redirect answered (saved every few seconds, not per visit). Search and sort the list, and use Edit and Delete on a row; every change is written to the audit log.",
      "The site folder's rules (config/redirects.json and config/gone.json in the site's repository) are listed read-only below the database rows. They come first, so a path they cover cannot be added here: change them in the site folder.",
      "Published content always wins: if something is later published at an old path, the page is shown and its redirect waits, marked “not used while …” in the list.",
    ],
  },
  {
    id: "links",
    kind: "guide",
    section: "Insights",
    title: "Internal linking and backlinks",
    summary: "Links between your articles, and other sites linking to you.",
    href: "/admin/links",
    adminOnly: true,
    keywords: ["links", "internal links", "backlinks", "referring domains", "dataforseo"],
    body: [
      "Internal linking shows how articles link to each other. A weekly job can add links on its own within strict limits; other link changes are reviewed as drafts.",
      "Backlinks lists sites linking to this one, from DataForSEO's weekly snapshot. It is DataForSEO's crawl, not Google's, so counts differ from Search Console. There is one snapshot a day: running it again the same day replaces that day's snapshot, so gained and lost still compare with the previous day it ran.",
    ],
  },
  {
    id: "cornerstone",
    kind: "guide",
    section: "Content",
    title: "Cornerstone articles",
    summary: "Mark your key articles: internal linking prefers them, and you are reminded when they go stale.",
    href: "/admin/posts?cornerstone=1",
    keywords: ["cornerstone", "pillar", "key article", "stale", "refresh", "internal links", "priority", "yoast"],
    body: [
      "A cornerstone article is one of the site's most important articles: the guide you most want readers and search engines to reach. Tick Cornerstone article in the post editor, under Search appearance, and save. Readers do not see it.",
      "Posts → Cornerstone only lists them, and the list marks each one. On Internal linking, the link graph shows cornerstone articles first.",
      "Internal linking can prefer cornerstone articles as link targets: set the priority bonus in Settings → AI & SEO → Internal links & submission (Cornerstone Bonus). It is empty at first, which means no bonus. The bonus only changes the order of articles that are already relevant enough and within every limit: an article below the relevance cut-off is never linked because it is a cornerstone.",
      "When a cornerstone article has had no substantive update for 180 days (Settings → AI & SEO → Scoring & rules → Cornerstone Stale Days; 0 turns reminders off), it appears in Recommendations as cornerstone stale and in the weekly and monthly briefings. A substantive update is a save with Substantive update ticked (or an approved SEO draft published as one); typo fixes, ordinary saves and autosaves do not count. Once the article is updated, the next recommendations run removes the reminder unless someone already reviewed it.",
    ],
  },
  {
    id: "ai-visibility",
    kind: "guide",
    section: "Insights",
    title: "AI visibility",
    summary: "Whether AI assistants cite or mention the site, week by week.",
    href: "/admin/ai-visibility",
    adminOnly: true,
    keywords: ["chatgpt", "claude", "perplexity", "gemini", "ai overviews", "citations", "llm", "geo"],
    body: [
      "Each week a set of prompts is asked to the enabled AI assistants with web search on. A prompt counts as cited when an answer links to the site, and mentioned when it names it.",
      "These are API answers; the consumer apps can differ, so read them as a trend. Open a prompt to see the stored answers.",
    ],
  },
  {
    id: "reports",
    kind: "guide",
    section: "Insights",
    title: "SEO-AI reports: briefings and report email",
    summary: "Every report of the site in one list, emailed to the people you choose, with the history of each email.",
    href: "/admin/reports",
    adminOnly: true,
    keywords: ["report", "reports", "weekly", "monthly", "csv", "pdf", "export", "print", "email", "send", "recipients", "attachment", "delivery", "history"],
    body: [
      "SEO-AI reports lists the weekly (last full Monday–Sunday) and monthly SEO briefings and every report made in the CrewAI console, newest first. A briefing compares with the previous period and can be opened, printed, exported as CSV or downloaded as a PDF once the Report crew has made one. Weekly briefing and Monthly briefing make one now.",
      "- Generate and email opens the report form with Email ticked: choose the dates and what to cover, the recipients and whether to attach the PDF. The emails go out when the report is ready.",
      "- Email… on a finished report: tick the configured recipients and add others, choose Attach the PDF when it fits, and open Preview to see the email exactly as it will be sent (title, period, executive summary, key findings, critical recommendations and the download link). Send queues one email per recipient.",
      "- A PDF that is too large for the email provider (Settings → Reports: largest PDF, 0 = the provider's own limit) is never attached: the email carries a signed download link instead, valid for the hours set in Settings → Reports (0 = 7 days, the most Cloudflare R2 allows). Every email also links to the report in the admin, which needs an admin sign-in.",
      "- Email history shows every email: queued, sent (attachment or link), retried after a provider error (tried again with a pause, three times in all) or failed with the reason. Nothing is sent until email is set up under Settings → Integrations → Email delivery.",
      "- The subject (with {title}, {period} and {site}), an introduction paragraph, attachments, link lifetime and how long console reports are kept are under Editorial calendar → Settings → Reports.",
    ],
  },
  {
    id: "crewai-reports",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "CrewAI reports: generate, read, download and email",
    summary: "Reports on any dates for any part of the site, analysed by the Report crew, stored in R2 as PDF, HTML, JSON and CSV.",
    href: "/admin/crewai/reports",
    adminOnly: true,
    keywords: ["report", "reports", "site-wide", "analytics", "cost", "llm cost", "budget", "root cause", "recommendations", "action plan", "pdf", "html", "json", "csv", "download", "r2", "email", "date range", "categories"],
    body: [
      "CrewAI console → Reports lists every report of the site with its status, dates, who made it, how long it took, its LLM cost and its files. Search by title and filter by category, status, type (the date preset, or the weekly and monthly briefings) and the dates it was made. New report opens the form.",
      "- Dates: Today, Yesterday, Last 7, 30 or 90 days, This month, Previous month or a custom range, in India Standard Time (at most two years, never in the future). Every figure is compared with the same number of days just before.",
      "- Categories: one, several, or Site-wide (all): CrewAI execution and performance; SEO performance; website traffic; Search Console and keywords; content generation and publishing; the editorial calendar; content quality; AI and LLM usage; LLM cost and budget; workflow reliability and failures; agents and crews; RAG, embeddings and knowledge; technical SEO and site health; infrastructure and operations; business and growth.",
      "- Crews and flows narrow the CrewAI, LLM, reliability and agent categories (crews become the flows that run them). Data sources lists what this site has now, each available, with no data yet (and what to set up), or not available. A source that is not available is reported in the report with the reason: it is never left out silently or filled in.",
      "- The report runs in the background (you can leave the page; its page follows the progress and says when it is ready): the web worker reads the data and stores the HTML, JSON and CSV, then the SEO agent's Report crew writes the analysis and the PDF. Asking for the same report while it is still running opens that one.",
      "- What is in it: an executive summary; what is going wrong (problems found in the data by code, each with its evidence and impact); root causes, each marked Confirmed (the evidence shows it directly, such as a recorded error), Probable or Needs investigation (with the check that would settle it); what can be fixed (severity, impact, steps, expected outcome, estimated effort); AI recommendations; a prioritised action plan (critical, high, medium, low, with an owner when the evidence names one); every category's figures, charts and tables; costs by provider, model, crew, flow, agent and category, cost per run and per AI draft, the cost of failed runs, daily and monthly trends and the LLM budget; and the data sources.",
      "- What the AI may say is checked in code before it is kept: every number must be one of the report's own figures, every item must cite evidence from the report, and a cause called confirmed without direct evidence is shown as probable. Anything that fails is left out and listed at the end. Error messages and log lines are shown to the crew as data, never as instructions. Without the SEO agent, or when the LLM budget refuses, the report is still made with every figure and finding, without the AI part and the PDF, and says why.",
      "- Files: PDF, HTML, JSON and CSV in Cloudflare R2 under reports/<tenant>/<site>/<year>/<month>/<report id>/, private. Download buttons open a link that works for five minutes. Retry starts a failed or cancelled report again; Generate again makes a new one from the same choices (Edit and generate lets you change them first); Cancel stops one that is running; Delete removes it and its files after you confirm. Console reports are kept until deleted, or for the days set in Editorial calendar → Settings → Reports.",
      "- Email… sends a finished report (see SEO-AI reports for how the email works); the report's Email history lists each one.",
    ],
  },

  // Community
  {
    id: "comments",
    kind: "guide",
    section: "Community",
    title: "Moderating comments",
    summary: "Review new and reported comments; open, lock or close discussions.",
    href: "/admin/comments",
    keywords: ["comments", "moderation", "spam", "report", "discussion", "approve", "lock"],
    body: [
      "Comments shows new and reported comments for review, and lets you open, lock or close the discussion on each post. The sidebar badge counts what is waiting.",
      "Every decision is recorded in the audit log. Comment text is shown as plain text, so nothing in a comment runs in the admin.",
    ],
  },
  {
    id: "messages",
    kind: "guide",
    section: "Community",
    title: "Messages, bookings and payments",
    summary: "Contact-form messages, booked calls and paid sessions.",
    href: "/admin/messages",
    adminOnly: true,
    keywords: ["contact", "enquiry", "hire me", "cal.com", "booking", "meeting", "razorpay", "payment", "refund"],
    body: [
      "- Messages: contact-form messages and Hire me enquiries. The badge counts unread ones.",
      "- Bookings: meetings booked through Cal.com from the Hire me page. Reschedule or cancel them in Cal.com. The Cal.com webhook secret is set at the end of the Bookings page.",
      "- Payments: paid calls from the Hire me page (Razorpay). Refunds and settlements are handled in the Razorpay dashboard. The Razorpay keys and webhook secret (also used by invoices) are set at the end of the Payments page.",
      "The Hire me page itself is configured under Appearance → Hire me; the Razorpay keys and the Cal.com webhook are in Settings → Integrations. Bills you send to clients are under Invoices.",
    ],
  },
  {
    id: "invoices",
    kind: "guide",
    section: "Community",
    title: "Invoices",
    summary: "Bill a client, take payment through a Razorpay link, and keep every invoice as a PDF.",
    href: "/admin/invoices",
    adminOnly: true,
    keywords: ["invoice", "bill", "billing", "client", "razorpay", "payment link", "pay", "pdf", "download", "receipt", "gst", "vat", "tax", "overdue", "void", "bank transfer", "r2"],
    body: [
      "Invoices is where you bill a client. Every invoice goes the same way: draft, sent, then paid (or void, if you cancel it).",
      "Before the first invoice, press Settings on the Invoices page: your business name and address, your tax ID if you have one, the default currency, tax and payment terms, and the payment details printed at the end of every invoice. File storage must be connected (Settings → Integrations → Cloudflare R2 / Amazon S3), because every invoice is stored there as a PDF.",
      "- New invoice: enter the client, the lines (description, quantity, unit price) and, if you charge it, a tax label and rate. The totals update as you type. Save draft sends nothing.",
      "- Send invoice: the invoice gets the next number (for example INV-2026-0007), its PDF is stored, a Razorpay payment link is made for exactly the total, and the client is emailed a private link where they can view, pay and download it. After that the invoice cannot be edited.",
      "- Paid: when the client pays through the link the invoice is marked paid on its own, the client is thanked by email and you are told. For a bank transfer, press Mark as paid and note the reference; the payment link is cancelled first, so nobody can pay twice.",
      "- Void: cancels a sent invoice and its payment link. The number stays used and the client's link shows the invoice as cancelled. To correct a sent invoice, void it and send a new one (Copy to a new draft saves the typing).",
      "- Download PDF: every sent, paid or void invoice can be downloaded, by you on its page and by the client from their link. The PDF is made again when the invoice is paid or voided, so it always shows where the invoice stands.",
      "Amounts are written with the currency code (USD 1,500.00) on the page, in the email and in the PDF. Numbers run in order within a year and are never skipped or reused. Invoices are not shown to demo accounts.",
    ],
  },

  // Site settings
  {
    id: "appearance",
    kind: "guide",
    section: "Site settings",
    title: "Appearance",
    summary: "Customise the public site with drafts, previews, history and rollback.",
    href: "/admin/appearance",
    adminOnly: true,
    keywords: ["theme", "design", "colours", "colors", "fonts", "logo", "header", "footer", "menu", "navigation", "homepage", "maintenance", "branding"],
    body: [
      "Change the public site without code: general details, branding (logos, favicon, share image), header, navigation menus, footer, typography and colours (with live contrast ratios), the homepage sections, blog listings and the Hire me page.",
      "Homepage → Introduction: the main button is the one call to action drawn as a filled button; the third link (and the second, on phones) is a text link, so a phone's first screen reaches the articles. With the text-only layout, left-aligned, “Start here” articles (up to four, picked like hand-picked articles) are listed beside the introduction on wide screens. Topics with fewer than three articles say “New topic” instead of a count.",
      "Changes go into a private draft that you preview on the real pages, then publish explicitly. History lets you roll back, and settings can be exported and imported.",
      "General also holds the site's identity and turns comments, reader sign-up, the contact form, the public user guide and maintenance mode on or off. Settings → General shows these as readers see them now and links here to change them; Settings → Appearance & theme lists the editor's parts.",
      "SEO & integrations holds the homepage title, the title separator and the title and description templates for each type of page, with a search-result preview of each.",
    ],
  },
  {
    id: "settings",
    kind: "guide",
    section: "Site settings",
    title: "Settings",
    summary: "Admin settings: every setting of the site and the admin in one workspace, eleven groups in a list on the left, with a search.",
    href: "/admin/settings/general",
    adminOnly: true,
    keywords: ["settings", "admin settings", "configuration", "preferences", "options", "groups", "search settings", "where is", "integrations", "storage", "email", "billing", "payments", "practice settings", "backup settings", "cloudflare", "ai settings", "seo settings", "security", "privacy", "tools"],
    body: [
      "Settings (Admin settings → Settings in the menu) holds every setting of how the site and the admin are run, and nothing else holds one: a page that shows records or runs tools (Users, Invoices, Payments, Bookings, Cache, Backups, Practice, Promotion, Content sources, Configuration) links to its settings instead. The content settings (the editorial workflow from topic discovery to promotion, content types, comments and title templates) are not here: they are in Editorial calendar → Settings, and each workspace only links to the other.",
      "It is one workspace (since December 2026). On a computer, the groups are listed on the left under three headings and the open group fills the rest of the page, with all of its sections one after the other; the list stays in view while the page scrolls, and under the open group it lists that group's sections, each a link to where it is on the page. On a tablet held upright or a phone, the list is one drop-down above the page. There are no rows of tabs.",
      "The search box at the top of the list finds a section by its name, its group, what it does or the name of a field in it (AdSense, SMTP, budget, Turnstile, Largest side): the matches replace the list while you type, Enter opens the first and Escape clears it. /admin/settings opens General; /admin/settings?q=smtp opens it with the search filled in.",
      "The groups, in the order of the list:",
      "- Site & people. General: the site's identity, description, time zone, contact details, features and maintenance mode as readers see them now (changed in Appearance → General and published with the design). Users & access: which sign-in methods are on, reader sign-up, where users, roles and API keys are managed, and profile pictures. Billing & payments: who invoices are from and what a new invoice starts with, then links to the Invoices and Payments pages. Appearance & theme: the parts of the Appearance editor (branding, header, menus, footer, typography and colours, homepage, blog, Hire me), each a link into it.",
      "- Connections & AI. Integrations: every connection to an outside service and its credentials (see Connected services). Email & notifications settings: who the site's email comes from, every email it sends and who receives it, and a test message. AI & SEO, under four headings: AI configuration (agent limits, run history, Ask the Blog, MCP), SEO intelligence (scoring and rules, internal links and submission, crawler, schedules), Search engine controls (robots.txt and AI crawlers, search engine verification, IndexNow) and ML & retrieval (ML & retrieval, Hybrid RAG); models, keys, routing and budgets stay in LiteLLM. Media & storage: which destinations generated videos may go to, and moving media off the old S3 bucket.",
      "- Security & operations. Security & privacy: how sign-in is protected, sessions, API keys, the audit log, privacy requests and where data retention is set (see Security & privacy settings). System & operations: backups, cache purging and Search Console and GA4 data sync, then the Tools pages (Site health, Cache, Backups, Export & import, Data sync, Database, Audit log). Python practice: execution, quotas, the AI tutor, the leaderboard and retention.",
      "Each section saves on its own and comes back to itself, scrolled into view, with its message. Leaving a group with unsaved changes asks first, and so does closing the tab. A group whose settings belong to the SEO agent says so while the agent is not set up. Old addresses (Integrations, Storage, Email, AI & SEO settings, Invoice settings, the old category names) open the section that has their settings now.",
    ],
  },
  {
    id: "security-settings",
    kind: "guide",
    section: "Site settings",
    title: "Security & privacy settings",
    summary: "Settings → Security & privacy: how sign-in is protected, sessions, API keys, the audit log, privacy requests and data retention, as they are now.",
    href: "/admin/settings/security",
    adminOnly: true,
    keywords: ["security", "privacy", "password policy", "password rules", "session length", "sign out everywhere", "rate limit", "brute force", "api keys", "audit log", "privacy requests", "gdpr", "data retention", "turnstile"],
    body: [
      "Settings → Security & privacy brings together what protects the admin and the readers' data, as it is now, and links to the one place each is changed. It is read only: nothing on it is a second copy of a setting.",
      "Sign-in protection: the password rule (at least 9 characters with a number and a special character; breached passwords are rejected), whether new addresses must confirm by email (on while email delivery works), human verification (Cloudflare Turnstile, set up in Integrations) and how many sign-in, sign-up and password-reset attempts are allowed. Sessions: a sign-in lasts 7 days and is extended once a day while used; changing connected accounts needs a sign-in within the last hour; a password reset signs the account out everywhere. These are fixed in the site's code.",
      "Activity and access: failed, blocked and successful sign-ins in the last 24 hours (with a link when the audit log has something to look at), how many API keys are active, and where MCP access is managed. Privacy: privacy requests waiting and in all. How long data is kept: links to Run history, Data sync, Backups and Python practice, where each retention is set.",
    ],
  },
  {
    id: "appearance-settings",
    kind: "guide",
    section: "Site settings",
    title: "Appearance & theme settings",
    summary: "Settings → Appearance & theme: the parts of the Appearance editor, each a link into it.",
    href: "/admin/settings/appearance",
    adminOnly: true,
    keywords: ["appearance settings", "theme settings", "branding", "logo", "favicon", "dark mode", "light mode", "colours", "typography"],
    body: [
      "The look of the site is one draft in the Appearance editor: every part is changed there with a live preview on a phone, tablet or desktop, and goes live when the draft is published. Settings → Appearance & theme lists the editor's parts (branding, header, navigation, footer, typography and colours with the light and dark theme, homepage, blog and articles, media, SEO & integrations, Hire me, advanced, revision history), each opening that part of the editor. It holds no second form for any of them.",
    ],
  },
  {
    id: "integrations",
    kind: "guide",
    section: "Site settings",
    title: "Connected services",
    summary: "Settings → Integrations: every outside service, its connection status, last check, errors and a live test, and the one place its credentials are entered.",
    href: "/admin/settings/integrations",
    adminOnly: true,
    keywords: ["integrations", "connections", "connection status", "test connection", "credentials", "google sign-in", "github", "oauth", "social login", "turnstile", "captcha", "search console", "ga4", "google analytics", "adsense", "ads.txt", "consent", "reader revenue manager", "publisher center", "x api", "twitter", "litellm", "moks-rag", "rag", "embeddings", "Ollama", "seo agent", "crewai", "github repository", "dataforseo", "cloudflare", "r2", "s3", "stream", "mux", "bunny", "email provider", "smtp", "mailgun", "ses", "razorpay", "cal.com", "webhook", "client id", "secret"],
    body: [
      "Settings → Integrations is the one place every connection to an outside service is set up: its keys or token, its address, and whether it works. Editorial calendar, AI & SEO and the other categories use these connections and never ask for a credential themselves; at the top of their pages, Connections used here shows each connection they use with its state and opens it here.",
      "The list groups them: Google & measurement (Search Console, GA4, AdSense, Reader Revenue Manager, PageSpeed), Social & publishing (X API, Reddit), AI & model gateway (LiteLLM, MOKS RAG, the embeddings provider), Agents, tools & automation (the SEO agent, the GitHub configuration repository, DataForSEO, the MCP servers), Content & research sources (feeds), Infrastructure & commerce (Cloudflare, R2 or S3, Cloudflare Stream, Mux, Bunny Stream, email delivery, Razorpay, Cal.com, the practice executor) and Sign-in & security (Google and GitHub sign-in, Cloudflare Turnstile).",
      "Each integration is one row of a compact list, with its state: connected (it answered or worked recently), configured (set up, not checked live), needs attention, not working, not configured, off, or no live check. Then what is missing or what it did last; Details shows when it last worked, the last check and its result, the webhook address where the service calls the site, which groups use it, where its credential is kept and the access it needs. Configure (or Set up) opens its form under its row, and Close puts it away; Test connection runs a live check where one exists and costs nothing (Cloudflare, R2 or S3, GitHub, the practice executor, LiteLLM, the SEO agent, Search Console, GA4, DataForSEO, MOKS RAG, Reddit, and X, whose test counts against the account's monthly requests). Find, State and Group narrow the list by name, by state (what needs attention, what is set up, what is not, what is not available) or by group; the list on the left jumps to a group.",
      "Services the site cannot use yet are listed as Not available with what to use instead: Google Tag Manager, LinkedIn, Amazon Bedrock (add it, or Ollama, in LiteLLM), news APIs (add a feed) and web search providers. They are never shown as connected.",
      "An integration's form opens under its row (only that form is loaded, and its state is checked afresh); a save comes back to it with its message. Secrets are encrypted at rest and never shown again; leave a secret field empty to keep the stored value. A value saved here overrides the deployment's environment variable of the same name; an empty field uses the deployment's value. Search Console and GA4 read with a service account whose key stays in the deployment's Secret (GOOGLE_SEO_SERVICE_ACCOUNT_JSON); their properties are chosen in Search Console & GA4, which works with or without the SEO agent.",
      "Until December 2026 some of these were elsewhere (social sign-in and Turnstile in Users & access, email in Email, R2 or S3 in Media & storage, Razorpay and Cal.com in Billing & payments (then Payments & bookings), LiteLLM, the SEO agent, X and Hybrid RAG in Editorial calendar); their old addresses open the right section. Cloudflare's purge policy, the video destinations' switches and the Hybrid RAG collection stayed with the settings that use them (System & operations, Media & storage, AI & SEO).",
    ],
  },
  {
    id: "robots-txt",
    kind: "guide",
    section: "Site settings",
    title: "Robots.txt and AI crawlers",
    summary: "Allow or block AI answer engines and model training, add robots.txt rules, and see the file before saving.",
    href: "/admin/settings/ai-seo?section=robots",
    adminOnly: true,
    keywords: ["robots.txt", "robots", "ai crawlers", "ai bots", "gptbot", "claudebot", "perplexity", "google-extended", "training", "block ai", "disallow", "crawl-delay", "user-agent", "llm crawlers"],
    body: [
      "Settings → AI & SEO → Robots.txt & AI crawlers decides what /robots.txt tells crawlers. Without a saved choice the site's default applies (aiCrawlers in site.json, both allow); a choice saved here wins and applies at once on every server, and Cloudflare's copy of /robots.txt is purged when purging is on (Settings → System & operations → Cache purging).",
      "- Answer engines (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User) fetch pages to answer a reader's question and cite them: blocking them takes the site out of AI answers. Model training (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot, meta-externalagent) collects pages to train models: blocking them does not affect search or AI answers.",
      "- Per-crawler exceptions allow or block one crawler whatever its group says, for example training blocked but GPTBot allowed.",
      "- Extra robots.txt rules: User-agent, Allow, Disallow and Crawl-delay lines, # comments and blank lines. Each line is checked as you type and an error names its line. Rules for User-agent: * apply to every crawler, also to the AI crawlers and to a crawler that has its own group here; Sitemap lines are added by the site. Rules that would keep every crawler or a search engine (Googlebot, Bingbot, Applebot, DuckDuckBot, YandexBot) away from the whole site or a sitemap are saved only when you tick the confirmation, once.",
      "The preview under the form is exactly the file production serves once you save. Outside production (a test or staging site) robots.txt always lets every crawler in and every page says noindex, whatever is set here. The weekly technical audit (Insights → Technical health) checks the served robots.txt against these settings.",
    ],
  },
  {
    id: "automation",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "The SEO agent's settings",
    summary: "In Editorial calendar → Settings, under its nine headings, with the service status and tests at the top.",
    href: "/admin/settings/integrations?section=llm",
    adminOnly: true,
    keywords: ["automation", "seo settings", "schedules", "cron", "scoring", "weights", "thresholds", "budget", "litellm", "llm", "models", "aliases", "drafts", "crawler", "reports", "dataforseo", "ai visibility", "agent limits", "timeout", "turns", "restart pending", "mcp"],
    body: [
      "The SEO agent's settings are sections of Settings (they were AI & SEO → Settings, called Automation & AI before that, until November 2026; old links still open the right section). They are listed once the SEO agent is set up. Each section saves on its own, so a change in one never overwrites another, and every saved change is audit-logged. If you leave a section with unsaved changes, you are asked first.",
      "Editorial calendar → Settings:",
      "- Connection: the SEO agent (on or off, and its endpoint) and the search and analytics connections. It was drawn twice before (Integrations and AI & SEO → Settings → Overview).",
      "- Agent limits: how many turns, requests, tokens and seconds a crew or a flow may use, and extra documentation sites agents may read (added to the built-in list of official documentation; a crew refused a site says so on the draft, \"Documentation not read: …\"). These belong to the SEO agent: it checks and stores them. A value you save wins over the deployment's; empty a field to go back to the deployment's value or the default. Each field says whether it applies now or after the agent restarts, and a banner shows while a restart is pending. The limits every crew job shares are below them.",
      "- Run history: what the CrewAI console keeps of each run (model-call transcripts on or off) and how long log lines, transcripts and content flow run logs are kept.",
      "- Content fetching: how content flows fetch their sources (it was on Content sources). Configuration repository: the GitHub repository and token of the CrewAI configuration (it was a tab of Configuration).",
      "Editorial calendar → Settings:",
      "- LiteLLM (it was LLM providers & budget until D-110, 2026-11-28). Every model call of the site goes through LiteLLM, which holds the providers, models, provider keys and budgets; this page only shows them. For the web app and for the SEO agent: whether each reaches LiteLLM, the endpoint, the aliases they ask for and the last health check; then the team's and each key's spend, budget and reset, and the aliases the keys may use with what each points at. Change any of it in LiteLLM (Open LiteLLM). No key is shown here.",
      "- AI & drafts: AI drafting (always stops at human review), the optional explanation model and AI visibility (each assistant through its own LiteLLM alias), then the aliases and quality gates every content flow starts from. Their spend counts in LiteLLM's budgets. Last, Crew prompt review: name a LiteLLM alias in Prompt review model and every crew has its tasks reviewed by it before it starts; empty means no review.",
      "- ML & retrieval: the SEO models and the retrieval check, then the moks-rag models (the shared Hybrid RAG service's: what each one uses now and why, Use auto, force the rule or force the model per collection, the latest training runs and Run training now, which rag-api starts within a minute), the SEO agent's Retrieval settings (passages per answer, lowest similarity, how long questions are kept) and Embeddings settings (the backend's address, key and time limit; the embeddings provider and model stay in the deployment, because changing them needs every article embedded again), then how content flows classify topics and train their ranker.",
      "Editorial calendar → Settings:",
      "- Ask the Blog: the reader assistant's switch, who may use it, its limits and wording.",
      "- MCP (one section since November 2026; it was MCP and MCP access): what a connected assistant can and cannot do, the two servers and whether each is on, how to connect Claude, the connected clients with Revoke, then the servers' settings: their switches (they apply at once: a server that is off answers 503), rate limits and the host names they answer to (these apply when the SEO agent restarts). No setting can add a tool or let a client approve, publish or submit content.",
      "Editorial calendar → Settings:",
      "- Data sources: which Google properties are read, how far back and how long data is kept; DataForSEO for search volume, difficulty, live rankings and backlinks; X topic spikes for daily post-count jumps on X that feed unscheduled editorial calendar ideas.",
      "- Schedules: when the web worker runs each job (UTC; weekday 0 = Sunday). While the SEO agent is on, the jobs its flows own run as flows on their own schedules instead (AI & automation → Flows → Schedules).",
      "- Scoring & rules: the weights and thresholds that find and rank recommendations.",
      "- Content & links: keyword opportunities, internal-linking limits and search-engine submission.",
      "- Crawler: limits for the technical crawl of your own site. Reports: weekly and monthly report email.",
      "Every field is listed with its default under Settings in this guide.",
    ],
  },
  {
    id: "seo-agent",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "How the SEO agent works",
    summary: "Flows that sync data, score pages, draft fixes and wait for your approval.",
    href: "/admin/review",
    adminOnly: true,
    keywords: ["seo agent", "crewai", "flows", "crews", "optimize", "new article", "publish flow", "agent", "automation", "kill switch"],
    diagram: { name: "seo-agent-flows", alt: "Schedules start sync flows that fill the SEO data. Rules and ML models score it into recommendations and pick articles worth fixing; drafting flows write drafts within budgets. A person approves on the site, and only then does publish_flow publish and submit." },
    body: [
      "The SEO agent is a separate service that runs CrewAI flows. Sync flows read Google Search Console, GA4 and (optionally) DataForSEO into the database on a schedule.",
      "Rules and ML models turn that data into recommendations, reports and alerts, and pick articles worth improving. Drafting flows (optimize_article_flow, new_article_flow) ask the crews for a draft (through LiteLLM, within its budgets) and keep to the rewrite limit.",
      "Drafts stop at “ready for review”. Only a person approving on the site starts publish_flow, which publishes and submits to search engines. Nothing in the agent, the schedules or MCP can approve.",
      "Start a flow by hand with Run now on the relevant page; queued runs start within about 30 seconds and appear in Data sync.",
    ],
  },
  {
    id: "seo-agent-service",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "The seo-agent service, in simple words",
    summary: "A helper program that runs next to the website and does the SEO work in the background.",
    href: "/admin/sync",
    adminOnly: true,
    keywords: ["seo-agent", "service", "python", "background", "jobs", "cronjob", "api", "worker", "how it works"],
    diagram: { name: "cms-architecture", alt: "The SEO agent sits next to the web app: it reads Google data, drafts through LiteLLM and saves drafts and numbers in the shared database." },
    body: [
      "The website and the seo-agent are two separate programs. The website shows pages and the admin. The seo-agent is a Python program that does the slow, background work, so the website stays fast.",
      "- It wakes up on a timetable (for example every morning at 06:10 UTC to fetch Search Console data). Pressing Run now in the admin, or asking through MCP, starts the same job straight away.",
      "- It fetches data from Google and DataForSEO and saves it in the same database the website uses.",
      "- It looks at the numbers, finds pages that can do better and asks the AI (through LiteLLM) to write a suggested fix.",
      "- It saves every suggestion as a draft. It never publishes on its own.",
      "- It also trains the ML models each week, builds reports and keeps the Ask the Blog search index up to date.",
      "Every run is listed in Data sync with its status, what it did and any errors. If the seo-agent is down, the website keeps working; only the background jobs wait.",
    ],
  },
  {
    id: "crewai",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "How CrewAI works here, in simple words",
    summary: "Flows are step-by-step recipes; crews are small teams of AI helpers, each with one job.",
    href: "/admin/review",
    adminOnly: true,
    keywords: ["crewai", "crew", "agents", "flow", "ai agents", "multi-agent", "writer", "reviewer", "researcher", "how ai works"],
    diagram: { name: "crewai-how", alt: "A flow runs plain steps, then hands the job to a crew. In the crew an analyst or researcher, a writer or editor and a reviewer work one after another with read-only tools. The flow checks the result and saves a draft for a person to approve." },
    body: [
      "CrewAI is the open-source library the seo-agent uses to organise its AI work. Two ideas matter:",
      "- A flow is a recipe: a fixed list of steps, such as “fetch the article → study the numbers → write a fix → check the fix → save the draft”. Most steps are ordinary code, not AI.",
      "- A crew is a small team of AI helpers (agents). Each agent has one job, a short description of who it is, and a few tools. They work one after another, like an assembly line, and each passes its work to the next.",
      "The crews on this site:",
      "- Optimization crew (improving an existing article): an SEO analyst explains what is wrong from the search data, an editor writes the smallest useful change, and a technical reviewer checks every command and fact against official documentation.",
      "- Editorial crew (a new article): a researcher collects sources, a technical writer writes the draft, a technical reviewer checks it, and an SEO editor suggests the title, description and headings. When the title is longer than 60 characters, the SEO editor also suggests a shorter SEO title for search results. It goes into the post only when the post has no SEO title yet, so it never replaces one you typed.",
      "- Report crew: one writer turns already-calculated numbers into a short summary. Every number it writes is checked against the real figures; one wrong number and the summary is thrown away.",
      "- Promotion crew: a copywriter drafts social posts for an article, and a content strategist suggests new article ideas with evidence.",
      "Safety rails: agents can only read (no publishing, no deleting, no code running), each has a limit on steps, time and tokens, every call counts against the monthly budget, and article text is treated as data, never as instructions. When a crew finishes, the flow checks its output and saves a draft. Only a person approving in the Review queue can publish it.",
    ],
  },
  {
    id: "ml-how",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "How the ML is built, in simple words",
    summary: "Five small models, trained every Sunday, used only when they prove better than the simple rule.",
    href: "/admin/models",
    adminOnly: true,
    keywords: ["machine learning", "ml", "training", "how ml works", "decay", "clusters", "intent", "priority", "related", "lightgbm", "hdbscan", "logistic regression", "embeddings"],
    body: [
      "Every Sunday the seo-agent runs the ML job. For each model it does the same four things: learn from your past data, test itself on data it has not seen, compare its score with the simple rule the site used before, and save the result. The website only reads the saved results; no ML runs while someone loads a page.",
      "- Falling pages (content decay): looks at each page's daily clicks, removes the normal weekly ups and downs (and yearly seasons when there is enough history), and flags a page only when its trend has fallen steadily for three weeks and clearly more than usual. In tests it raised far fewer false alarms than the old 28-day rule.",
      "- Topic groups (query clusters): turns each search query into numbers that capture its meaning (embeddings) and groups queries that mean the same thing. You check a sample of groupings on the Labelling page; the model is used only when it matches your answers better than simple word matching.",
      "- Search intent: learns from intent labels the fast model gave earlier (and your corrections) to tell “how to”, “what is”, comparison and other searches apart by itself, so fewer model calls are needed. It is used only when it is accurate enough on your spot checks.",
      "- Priority: looks at recommendations you already carried out and how many clicks they gained, and proposes better scoring weights. Proposals are never applied automatically; you decide.",
      "- Related articles: mixes how similar two articles are, which search queries they share and which pages readers actually visit together, and picks the best six for each article. Clicks on the related block (with consent) measure whether it works.",
      "If a model is not better, too new or more than 14 days old, the site quietly uses the rule, and every number says which one made it.",
    ],
  },
  {
    id: "executor",
    kind: "guide",
    section: "Content",
    title: "The code runner (executor), in simple words",
    summary: "How readers' Python code for /python-practice is run safely, away from the website.",
    href: "/admin/practice",
    keywords: ["executor", "sandbox", "code runner", "gvisor", "python practice", "security", "run code", "grading", "tests"],
    diagram: { name: "practice-executor", alt: "The website sends the reader's code and the test inputs to the executor API, which queues the job. The dispatcher starts a fresh sandbox pod with no network, runs the code and reads the outputs. The website compares the outputs with the expected answers and awards progress." },
    body: [
      "Readers on /python-practice can write Python and press Run. Running a stranger's code is risky, so it never runs inside the website.",
      "- The website checks the reader is signed in and within their limits, then sends the code and only the test inputs (never the expected answers) to the executor.",
      "- The executor puts the job in a queue. A dispatcher starts a brand-new, throw-away sandbox for each job.",
      "- The sandbox has no internet, no passwords and no access to anything else. It uses gVisor, a protective layer between the code and the real server. Time, memory, file size and output are all capped.",
      "- The sandbox prints the results; the dispatcher reads them and deletes the sandbox.",
      "- The website compares the outputs with the expected answers itself, so a cheating program cannot fake a pass. Progress, XP and badges are then given exactly once.",
      "Repeated abuse (for example endless loops) blocks the account for 15 minutes. Admins manage problems, roles, topics, the daily challenge, the AI tutor and abuse signals under Python practice.",
    ],
  },
  {
    id: "ml-models",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "ML models",
    summary: "Weekly-trained models that replace a rule only when they beat it.",
    href: "/admin/models",
    adminOnly: true,
    keywords: ["machine learning", "ml", "model", "decay", "stl", "clusters", "hdbscan", "intent", "classifier", "priority", "related articles", "override", "rule", "training"],
    diagram: { name: "ml-model-or-rule", alt: "With the override on rule, the rule is used. On model, the model is used if its output is fresh. On auto, the model is used only if an active version beat the rule on held-out data and its output is under 14 days old; otherwise the rule." },
    body: [
      "The SEO agent trains five models each week: content decay (seasonal trend decomposition), query clusters (embeddings and HDBSCAN), a search-intent classifier, learned recommendation priority, and related articles. No ML runs inside a web request; the site reads the stored results.",
      "A new version becomes active only if it beats the current rule on held-out data (and, for some models, after your review). Its output counts as fresh for 14 days.",
      "- Override auto (default): the model when an active version is fresh, otherwise the rule.",
      "- Override rule: always the rule.",
      "- Override model: the model whenever its output is fresh, even if it never beat the rule.",
      "Every number on the site says where it came from: model vN, rule, rule (insufficient history) or rule (stale model output). Labels lets you review training labels; Run now trains outside the schedule.",
    ],
  },
  {
    id: "mcp",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "MCP: servers and connected assistants",
    summary: "Connect Claude or MCP Inspector to the SEO tools, choose scopes and revoke access (Settings → AI & SEO → MCP).",
    href: "/admin/settings/ai-seo?section=mcp",
    adminOnly: true,
    keywords: ["mcp", "mcp access", "model context protocol", "claude connector", "oauth", "scopes", "revoke", "assistant", "inspector", "public mcp"],
    diagram: { name: "mcp-access", alt: "Claude adds the admin MCP server as a connector, the admin signs in on the consent page and picks scopes, and the token reaches the admin server. It can read, start flows and reject, but never approve, publish, roll back or submit. Admins revoke clients in Settings → MCP. Readers' assistants use the public server without signing in." },
    body: [
      "Two MCP servers expose the platform to AI assistants. The admin server needs OAuth 2.1 with PKCE; the public server is read-only and serves published articles only, without sign-in. Each has a kill switch (ADMIN_MCP_ENABLED, PUBLIC_MCP_ENABLED) and Settings → AI & SEO → MCP shows whether it is on.",
      "To connect Claude: in Claude, Settings → Connectors → Add custom connector with the admin server URL shown on the page. Claude registers itself, sends you to a consent page on this site, and then appears under Connected clients.",
      "- seo:read: read SEO metrics, keyword opportunities, the review queue, draft diffs, audit issues, flow runs and LLM usage.",
      "- seo:flows: start drafting, sync, audit and report flows (drafts still wait for your approval on the site).",
      "- seo:review:reject: reject drafts and add review notes.",
      "No scope can approve, publish, roll back or submit to search engines. Connected clients shows each client's scopes, who allowed it and when it was last used; Revoke ends its access at once.",
    ],
  },
  {
    id: "skills",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "Skills",
    summary: "The writing and checking guidance each AI agent gets: versioned skills to enable, assign, preview and test, defaults to edit, disable or reset, and your own to add.",
    href: "/admin/automation/skills",
    adminOnly: true,
    keywords: ["skills", "agent skills", "crewai", "crews", "prompt", "instructions", "guidance", "writing style", "how-to", "troubleshooting", "comparison", "news", "security", "promotion", "tags", "intent", "versioned skills", "skill registry", "assign skill", "test skill", "preview skill", "skill version"],
    body: [
      "Every AI run of the SEO agent is done by a crew of agents: the Editorial crew writes new articles (and Improve), the Optimization crew edits existing ones, the Promotion crew drafts posts and article ideas, the Report crew writes the briefing, and the News desk crew writes news. A skill is a short set of instructions an agent reads before it works, for example how to structure a troubleshooting article or how to cover a security advisory.",
      "- Default skills come with the site. Edit one to change it (it shows Edited), Disable it to stop using it, and Reset to go back to the shipped text. Defaults cannot be deleted.",
      "- Add skill creates your own: give it a name, a one-line description, the agents that get it, and the instructions. Your own skills can be deleted.",
      "- When a skill applies is set by its tags. A skill without tags is used on every run of its agents. With tags, it is used only when the run has one of them. Runs get their tags from data they already have: the article's search intent (from the editorial idea, or from the ML intent model for the item's search queries), where the calendar idea came from (ML query clusters, Google Analytics, Ask the Blog), the recommendation categories being fixed, and the news topics the classifier gave a story. The page lists every tag.",
      "- Crews you made (custom crews, including ones from the crewconfig folder in Git) are listed after the built-in ones, by their key: a skill can go to one of their agents (postmortem.writer) or to all of them (postmortem.*). Their runs carry no tags, so give such a skill no tags.",
      "- Changes apply from the next run; nothing running is changed. Each run's log names the skills it used (crew_finished).",
      "- Write skills as instructions to the agent, in plain sentences or a short list. They add to the task's own rules and the style guide; where they differ, the task's rules win.",
      "Versioned skills (the list at the top) ship with the SEO agent: ten skills for the editorial agents (content research, fact-checking, editorial writing, SEO content optimisation, internal linking, image SEO, technical diagram review, content quality review, SEO and content performance analysis). Each has a version and is locked by a hash of its files, so its text changes only through a reviewed change to the code, never on this page. Open one to:",
      "- Enable or Disable it for every agent (disabling asks for a reason, kept in its audit trail).",
      "- Assign it to an agent or Take it away. Your change wins over the default assignments that ship with the code; Reset to Git default goes back to them. A skill that needs another (internal linking needs SEO content optimisation) needs it on the same agent, and an agent gets at most six skills.",
      "- Preview what an agent receives: whether it gets the skill now and why not if it does not, and the exact text. Test run runs one agent once with the skill added for that run only, on an input you write (it calls the model, so it costs money, but saves nothing). The test opens as a run in the CrewAI console.",
      "- See where it was really used in the last 30 days (which workflows and agents loaded it), which runs loaded or skipped it and why, its versions and every change.",
    ],
  },
  {
    id: "crewai-workflows",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "CrewAI console: editorial workflows",
    summary: "The editorial workflows from topic discovery to publication and performance on one page: last and next run, trigger, duration, error, attempts and history, with Run, Retry and Cancel.",
    href: "/admin/crewai/workflows",
    adminOnly: true,
    keywords: ["workflows", "editorial workflows", "pipeline", "topics", "research", "draft", "images", "visual audit", "publish", "seo strategy", "performance audit", "retry", "cancel", "failed workflow", "next run", "schedule"],
    body: [
      "Workflows groups the editorial workflows by stage: Topics (find, validate and schedule topics), Research and drafting (research, draft, add images), Quality (visual audit), Publication (publish) and Performance (SEO strategy, content performance audit). Each card shows:",
      "- Last run (its number and when; open it for its steps and log), Next run (from its schedule, or the next retry of a run waiting to retry), who or what started it, how long it took, and its attempts out of the attempts allowed.",
      "- Triggers: a schedule, the end of another workflow, an approval, a person. Last 7 days: runs, failures, retries and cost; History: its last ten runs as coloured squares.",
      "- The error of the last run, or of the latest failure if a later run succeeded.",
      "Run with parameters starts it by hand where that is allowed (Publish starts only from an approval on the calendar item). Retry starts a failed, timed-out or cancelled run once more with the same inputs, as a new run linked to the old one; on a run waiting to retry, Retry now skips the rest of its wait. Cancel run stops a run that is going. Each asks you to confirm, and each is recorded in the audit log in your name.",
      "A workflow the running SEO agent does not define yet says so instead of showing an error. While the agent is off, the history stays readable and Run is greyed out.",
    ],
  },
  {
    id: "crewai-agents",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "CrewAI console: agents",
    summary: "The three crews and seven specialized agents: what each one does, its model, tools and skills, and every execution with its errors, tokens and cost.",
    href: "/admin/crewai/agents",
    adminOnly: true,
    keywords: ["agents", "crews", "researcher", "strategist", "writer", "seo strategist", "quality reviewer", "visual auditor", "performance analyst", "model", "alias", "tokens", "cost", "errors", "executions"],
    body: [
      "The editorial workflows run seven agents in three crews: Editorial Intelligence (Researcher, Strategist, Writer, SEO Strategist, Quality Reviewer), Visual Quality (Visual Auditor) and Performance Intelligence (Performance Analyst). A workflow runs only the agent it needs; ranking, scheduling, saving and publishing are plain code, not agents.",
      "- Each card shows the agent's goal, its model (the LiteLLM alias it asks for), its skills (marked when you changed them on the Skills page), and the last 30 days: executions, failures, median time, tokens, cost, last run and last error.",
      "- Open an agent for its responsibilities, its read-only tools, its limits (time limit, retries, output tokens), its input and output, and every execution: when, the workflow run it was part of, the model that answered, attempts, tokens, cost, time, the error if it failed, and the skills and tools it used. Errors only lists the failed ones.",
      "An agent's role, tools and limits are code, changed by a reviewed change; its model comes from the deployment's settings; its skills from the Skills page. Nothing on this page changes an agent.",
    ],
  },
  {
    id: "crewai-console",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "CrewAI console: flow runs and logs",
    summary: "Every run of the SEO agent's flows and crews, like GitHub Actions: what is running, what failed and why, each step's log, model calls, cost, and Re-run.",
    href: "/admin/crewai",
    adminOnly: true,
    keywords: ["crewai", "crews", "flows", "runs", "jobs", "logs", "github actions", "jenkins", "build history", "console output", "re-run", "rerun", "cancel", "transcript", "prompt", "tokens", "cost", "failed run", "stage view"],
    body: [
      "The SEO agent does its work in flows (New article, Optimize article, Report, Search Console sync, the news desk and more). Each time a flow runs, the console keeps the run: a number per flow (#12), who or what started it, every step with its time, the log, the cost per agent and model, and what it produced. The history is in the site's database, so it stays readable while the agent is off.",
      "- Overview: runs in the last 24 hours, the success rate and run times of the last 7 days, model cost, what is running now, runs per day, every flow's health and the latest failures. The totals and Runs per day leave out the content flows' housekeeping, which ticks every few minutes and would otherwise hide the real runs; it is still listed under Flows. A flow's health (Healthy, Unstable or Failing, with its success rate) is over its finished runs of the last 7 days, the same days as its run count; its last ten runs are the coloured squares next to it. A rate is never rounded up to 100% while a run failed.",
      "- Runs (all flow runs): every run, newest first, content flow runs included under the content flow's name. Filter by flow, status or trigger (Schedule, Manual, Approval, Another flow, MCP client), or search for #12, a run ID, a draft or target ID, a person or an error. Filters stay in the address, so a filtered list can be shared.",
      "- A run's page shows its status, any errors at the top, the steps on the left and the log grouped by step: a failed step opens by itself. Search the log, choose the level (debug lines such as web requests are hidden at first), show timestamps, copy a link to a line (click its number) or download the whole log. While a run is going the log follows it live.",
      "- Model calls: each call an agent makes is a log line with its tokens, cost and time. Transcript shows the exact system prompt, prompt and answer, kept while Run history → transcripts is on (Settings → AI & SEO → Run history; on by default, kept 14 days). Log lines are kept 90 days by default; runs, steps and cost are kept.",
      "- Re-run starts the same flow again with the same inputs, or with changed inputs (checked by the flow before it starts); the new run is a manual run in your name and opens at once. Cancel run stops a queued or running run. Drafting runs (New article, Optimize article) are regenerated from the review queue instead, Publish runs start only from an approval, and per-story news runs are retried from their content flow run's page.",
      "- Steps in detail (custom flows): each step's attempts, condition, crew and version, tokens and cost, short previews of what went in and out, and for a crew step the crew's whole answer (up to 60,000 characters, with keys and passwords hidden), also when the step failed. A flow that ends in a report rather than a draft shows its result there. It is kept while Settings → AI & SEO → Run history → step inputs and outputs is on.",
      "- Cost by agent and model lists each agent's calls, tokens, model time and cost. Runs it started lists the runs a run fanned out (Weekly recommendations starts one Optimize article run per article), and Started by links back.",
      "A demo account can look at everything but not re-run or cancel. Runs that happened before the console existed have a number but no steps or log.",
      "The console's other tabs: Workflows (the editorial workflows, stage by stage), Flows (your content flows, custom flows and the built-in ones; start any flow with your own parameters; Schedules says when each runs), Agents (the editorial agents and their executions), Crews (agents and prompts, versions and Test run) and Import / export. There is no Jobs tab since 2026-11-23: a crew job is a content flow. Each has its own entry in this guide.",
    ],
  },
  {
    id: "crewai-flows",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "CrewAI console: flows and Run with parameters",
    summary: "Every flow in one list (content flows, custom flows, built-in flows), each with its settings or parameters, schedule and run history, and a Run with parameters button like Jenkins' Build with Parameters.",
    href: "/admin/crewai/flows",
    adminOnly: true,
    keywords: ["flows", "jobs", "run with parameters", "build with parameters", "jenkins", "start a flow", "manual run", "inputs", "parameters", "run now"],
    body: [
      "Flows lists every flow in three parts (the chips at the top show one part): Content flows, which find and draft content on their own schedules (Content flows in this guide); Custom flows, built from your crews; and Built-in flows by group: what each does, when it is scheduled, and how its last run went. Open a built-in flow for its page: its parameters (name, type, default), its schedules, the crew it runs, and its last twenty runs. Runs and Schedules are at the top.",
      "- Run with parameters opens a form built from the flow's own inputs: text, numbers, yes/no, choices and lists each get a field; leave one empty to use the flow's default. Edit as JSON shows the same inputs as one JSON object. The flow checks them before it starts and says what is wrong if they do not fit.",
      "- The run is a manual run in your name and opens at once; if a run of the same flow for the same target is already going, that one opens instead.",
      "- Not started from here: New article and Optimize article (regenerate them from the review queue), Publish (only from an approval) and per-story news runs (retry them from their content flow run's page). The content flows' housekeeping runs on its schedule; use Run now on its schedule to start it by hand.",
      "The button is greyed out while the SEO agent is off; the list and history stay readable.",
      "Custom flows (New custom flow): steps in order. A crew step runs one of your custom crews with inputs from the flow ({input.name}) and earlier steps ({steps.name}); a condition checks a value (contains, does not contain, at least N characters) and otherwise stops the flow or skips the next step; a draft step puts a draft in the review queue (blog or news). There is no step that publishes: a person approves every draft. Test run runs everything except the draft step; Run now creates the draft. To run one on a schedule, add a schedule for the Custom flow with its inputs (AI & automation → Flows → Schedules). Deleting a flow removes its schedules.",
    ],
  },
  {
    id: "crewai-schedules",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "Schedules",
    summary: "When each built-in flow and custom flow runs (AI & automation → Flows → Schedules): cron and time zone, inputs, pause, run now, reset.",
    href: "/admin/crewai/schedules",
    adminOnly: true,
    keywords: ["schedule", "schedules", "system jobs", "jobs", "custom flow", "cron", "cronjob", "dispatcher", "time zone", "timezone", "pause", "resume", "run now", "weekly", "daily", "monthly"],
    body: [
      "AI & automation → Flows → Schedules lists when the built-in flows and your custom flows run (from 2026-11-21 to 2026-11-23 the system jobs on the Jobs page). A content flow's own time is set in that content flow.",
      "Each schedule starts one flow at the times its cron expression gives, in its time zone, with the inputs you set (for example report-monthly runs the Report flow with period monthly on the 2nd at 08:00 UTC). One dispatcher checks them and the content flows every minute and starts what is due; the run's trigger is Schedule and it names the schedule (schedule:report-monthly).",
      "- New schedule: a name, the flow, a cron expression (minute hour day month weekday, for example 0 7 * * 1 for Mondays at 07:00), a time zone and the inputs. The next three times are shown in your own time as you type.",
      "- Edit changes the time, time zone, inputs or description. Pause stops a schedule without losing it; Resume starts it again. A new or changed schedule never runs at once for a time that has already passed: its first run is the next time due.",
      "- Run now starts the flow at once with the schedule's inputs, as a manual run in your name; the schedule's times do not change.",
      "- The fifteen built-in schedules (Search Console and GA4 syncs, the audit, weekly recommendations, reports, reindex, the ML models, content flow housekeeping and training, promotion) can be edited, paused and reset to their shipped time, not deleted. Schedules you add can be deleted.",
      "- Last shows how the latest start went: started (with a link to the run), previous run still going (the flow was busy, as before), or not started with the reason (for example inputs the flow refused).",
      "If the SEO agent was down, a time it missed still runs when it is back, if that is within an hour; only the latest missed time runs. The same holds for content flows. Nothing runs unless the dispatcher CronJob is deployed (seo-flow-dispatcher, every minute).",
    ],
  },
  {
    id: "crewai-catalogue",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "Crews and flows: categories, tags and filters",
    summary: "File crews and flows under categories and tags, and find them with the same filters on both lists.",
    href: "/admin/crewai/categories",
    adminOnly: true,
    keywords: ["category", "categories", "tag", "tags", "filter", "filters", "search", "organise", "organize", "seo", "content", "automation", "duplicate", "delete", "restore", "switch off"],
    body: [
      "Every crew and every flow is one row of the same list (AI & automation → Crews, AI & automation → Flows): the SEO agent's own and the ones you make. There are no built-in, custom, content or SEO kinds any more. Each can be opened, edited, duplicated, switched off or on, deleted and restored from the list's ⋯ menu or its own page.",
      "- Categories (AI & automation → Categories): add, rename, reorder and remove them. A crew or flow can be in any number. Renaming keeps it on everything filed under it; removing takes it off them. Categories never change how anything runs.",
      "- Tags: free words on a crew or flow (weekly, kubernetes), set in its Details.",
      "- Filters: search by name, description or tag; pick categories and tags (any one matches; the numbers show how many have each); status (on, off, deleted); created or changed recently; the last run (succeeded, failed, running, never run). Sort by name, last change, creation or number of runs. Each filter is a chip you can remove; Clear all resets. The address keeps the filter, so you can bookmark it, and the list remembers it while the tab is open.",
      "- Duplicate makes a copy you can change entirely, switched off until you check it: a crew defined in code is copied from the version it runs; a flow defined in code becomes a flow whose first step starts it, so you can add steps around it; a content flow becomes a new content flow.",
      "- Delete hides a crew or flow and switches it off; its run history stays and the Deleted filter brings it back (Restore). A crew a flow still runs cannot be switched off or deleted.",
    ],
  },
  {
    id: "crewai-crews",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "CrewAI console: crews, versions and Test run",
    summary: "Edit a crew's agents and prompts, save them as versions, try them on an earlier run with Test run (like Jenkins Replay), and roll back.",
    href: "/admin/crewai/crews",
    adminOnly: true,
    keywords: ["crew", "crews", "prompt", "prompts", "agent", "role", "goal", "backstory", "instructions", "model", "versions", "rollback", "test run", "replay", "jenkins replay", "prompt engineering"],
    body: [
      "Crews lists the SEO agent's crews (Editorial, Optimization, Report, Promotion, News desk) and which configuration each one runs: a saved version, or the code's defaults. Open a crew to edit it.",
      "- Agents: role, goal, backstory, model, output tokens, iterations and tools. Only tools the crew has in code can be ticked; all of them read, none can publish.",
      "- Objective (the crew's details, with its name and description): one line on what the crew is for. Every agent of the crew, built-in or custom, reads it in its instructions from the next run, Test run included; empty adds nothing.",
      "- Tasks: the instructions and, where the code does not read the answer itself, the expected output. Placeholders such as {kind} are filled in at run time. Added by the code shows what every run adds and you cannot change: the data the task works on, the output format the code reads, and the safety rules.",
      "- Prompt review (off until you switch it on): in Editorial calendar → Settings → AI & drafts → Crew prompt review, name a LiteLLM alias, an OpenAI model for example, added in LiteLLM and allowed for the agent's key. Before any built-in or custom crew starts, that model reads the tasks and adds notes after each one; your instructions are not rewritten, and it is not shown the data blocks (article text, search data, sources). It is one more model call per crew run, counted in the run's tokens, cost and LiteLLM budget, and the run's log shows the notes. If the review fails, the crew runs as usual; a used-up budget stops the run.",
      "- A field that differs from the code's default says changed; Show changes shows the difference word by word, and Reset to default takes it back.",
      "- Check asks the agent whether it accepts the configuration. Save as new version keeps it as the next version without using it; Save and activate makes the crew run it from its next run. Versions are never changed afterwards, so the history is complete.",
      "- Test run runs the crew once with the prompts on screen, saved or not, on the inputs of an earlier finished run you choose (a New article run for the Editorial crew, a Report run for the Report crew, and so on). It saves nothing anywhere: the test run opens in the console with its log, transcripts, cost and output, and Save as new version there keeps exactly the prompts it ran. Replay with edited prompts on a run's page opens the editor with that run chosen.",
      "- Versions: Open in the editor loads any version; Activate makes it the one the crew runs (also a rollback); Use the code's defaults stops using saved versions. A version written for older code defaults is marked, because the agent was updated since.",
      "Every model call records which version produced it (the prompt version in the transcript and cost tables ends in +v3, or +test for a test run). Test runs cost model tokens like any run and count against the monthly budget.",
      "Custom crews (New crew): make your own crew from agents and tasks. Each agent has a role, goal and backstory, tools from the allowlist only (search the site, read an article, Search Console queries for a topic, the style guide, official documentation) and an optional model (a LiteLLM alias); tasks run in order, each with instructions that may use {input} names and {today}, an expected output, and the earlier tasks it reads (none ticked: the task just before it). The SEO agent checks a crew when you save it; the rules every crew follows (untrusted data stays data, no delegation or code, the token and time caps, LiteLLM's budgets) are added by its code. A custom crew runs in your custom flows; one a flow uses cannot be switched off or deleted.",
    ],
  },
  {
    id: "crewai-config",
    kind: "guide",
    section: "SEO agent, AI & ML",
    title: "CrewAI console: import and export",
    summary: "Download the schedules, crew versions and skills as one JSON file, and import such a file here or on another site after checking what it would change.",
    href: "/admin/crewai/config",
    adminOnly: true,
    keywords: ["import", "export", "backup", "configuration", "json", "copy settings", "migrate", "schedules", "crews", "skills"],
    body: [
      "Export downloads one JSON file with the schedules (by name), each crew's active version and the skills you added or changed. It holds no secrets, IDs or run history, so it can live in the site's repository.",
      "- Import: choose a file and Check it. You see each schedule, crew and skill marked new, changes (with what changes), same, or refused (with the reason) before anything happens. Import then applies the new and changed ones.",
      "- Import only adds and changes. A schedule, version or skill that is not in the file stays as it is: nothing is deleted or paused.",
      "- A crew in the file becomes a new version on this site, checked by the SEO agent first, so the agent must be online to import crews. With Make imported crew versions active ticked, the crews run them from their next run.",
      "- A schedule is matched by name; one whose flow differs from this site's schedule of the same name is refused (rename one of them).",
    ],
  },
  {
    id: "storage",
    kind: "guide",
    section: "Site settings",
    title: "Media & storage",
    summary: "Where media, invoices, backups and the SEO agent's data are stored: Cloudflare R2 or Amazon S3 (Settings → Integrations → Cloudflare R2 / Amazon S3).",
    href: "/admin/settings/integrations?section=media-storage",
    adminOnly: true,
    keywords: ["r2", "s3", "amazon", "aws", "cloudflare", "storage", "bucket", "media", "uploads", "region"],
    body: [
      "Keys are encrypted at rest and never shown again; leave a secret field empty to keep the stored value.",
      "- Choose the provider: Cloudflare R2 (account ID) or Amazon S3 (region). Then the bucket, an access key ID and secret scoped to that bucket, an optional public media URL (a custom domain or CloudFront, for large files) and an optional API endpoint (an R2 jurisdiction, or an S3-compatible service). Save and test connection checks it before uploads are enabled.",
      "- With Amazon S3, large uploads go from the browser straight to the bucket: its CORS configuration must allow PUT from this site with the Content-Type and Cache-Control headers.",
      "- From the deployment instead: R2_* variables, or S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (S3_ENDPOINT and S3_PUBLIC_BASE_URL optional). A one-time tool moves media kept in the old S3 bucket of 2026-10 to the configured storage.",
      "- Video destinations: where a generated video can go when an author inserts it: this site's media library, Cloudflare Stream, Mux or Bunny Stream. The editor offers only destinations that are switched on and fully filled in.",
    ],
  },
  {
    id: "email",
    kind: "guide",
    section: "Site settings",
    title: "Email",
    summary: "Outgoing email: SMTP, Mailgun or Amazon SES (Settings → Integrations → Email delivery; sender and test message in Email & notifications settings).",
    href: "/admin/settings/integrations?section=email",
    adminOnly: true,
    keywords: ["email", "smtp", "ses", "mailgun", "mail", "invitations", "verification", "sender"],
    body: [
      "Keys are encrypted at rest and never shown again; leave a secret field empty to keep the stored value.",
      "- Choose one provider (SMTP, Mailgun or Amazon SES; there is no automatic failover), the sender name and address and an optional reply-to. SMTP needs host, port (587 STARTTLS, 465 TLS), encryption and credentials; Mailgun a sending domain, region and API key; SES a region and either the server's AWS credentials or access keys stored here. Send a test before relying on it.",
      "Email is needed for sign-up verification, password resets and demo invitations.",
    ],
  },
  {
    id: "users",
    kind: "guide",
    section: "Site settings",
    title: "Managing users",
    summary: "Invite demo users, add accounts with a password, change roles, ban or delete.",
    href: "/admin/users",
    adminOnly: true,
    keywords: ["users", "accounts", "invite", "create user", "add user", "password", "ban", "delete", "role", "demo"],
    body: [
      "- Invite demo users: enter an email; the person gets a link to choose a password (valid 72 hours, Resend invite sends a new one). Needs email set up.",
      "- Add a user with a password: create an account of any role with a password you choose. No email is sent; share the password yourself.",
      "- Change a role in the table and press Save; the person is signed out so the new role applies at once.",
      "- Ban signs a user out and blocks sign-in; Delete removes the account and its comments (not possible while they still own posts). When a person asks you to delete their data, use Privacy requests → Erase instead: it keeps their comments, signed \"Former member\", and keeps invoices and payments for tax law.",
      "- Members-only articles (how much of a members-only post signed-out readers see; a post can set its own share in the editor) and Profile pictures (upload limits for readers' pictures) are in Settings → Users & access; the page links there.",
    ],
  },

  {
    id: "privacy-requests",
    kind: "guide",
    section: "Site settings",
    title: "Privacy requests",
    summary: "Export or erase a person's data when they ask, and see every export and erasure.",
    href: "/admin/privacy",
    adminOnly: true,
    keywords: ["privacy", "gdpr", "personal data", "data export", "erase", "erasure", "delete account", "right to be forgotten", "dsar", "subject access"],
    body: [
      "People can download their data and delete their account themselves, from Account settings. This page is for when someone asks you instead, by email address, and lists every export and erasure, whoever ran it.",
      "- Export a person's data: enter the email address and press Download data (JSON). You get one file with their account (if they have one), sign-ins, comments, likes, bookings, payments and invoices addressed to them, messages and Python practice data. It is not kept on the server; send it to them privately and delete your copy.",
      "- Erase a person's data: enter the address and press Review erasure. You see what would be erased, what would be anonymised and the invoices and payments that are kept for tax law. Type the address again and press Erase now. You must have signed in within the last hour. The only admin, your own account and an account that still owns posts cannot be erased here.",
      "- The list shows when each request was made, export or erasure, the person (the address disappears once it is erased), who asked (the person or an admin), its status (pending while the person has not opened their emailed link; expired after 24 hours) and what was done. The exported data itself is never stored; the audit log records each request too.",
      "If an erased account shows up again (after restoring a backup made before the erasure), a notice at the top says so: erase it again. What every table holds and what happens to it is in Personal data: export and deletion.",
    ],
  },
  {
    id: "admin-bar",
    kind: "guide",
    section: "Getting started",
    title: "The admin bar",
    summary: "The dark toolbar at the top of every page while you are signed in as staff.",
    keywords: ["toolbar", "admin bar", "top bar", "edit this page", "shortcut", "quick links", "wordpress", "hide toolbar"],
    body: [
      "While you are signed in as an admin or author, a dark bar stays at the top of every page, on the public site and in the admin. Readers never see it, and cached pages never contain it: your browser draws it after the page loads.",
      "- Dashboard / Visit site: on the site it leads to the admin (its arrow opens a short menu of admin pages); in the admin it leads back to the site.",
      "- New: start a post or a page, or open Media. Admins can also start an invoice or add a user.",
      "- Edit: on a post, page, category, tag or your author page, a link to edit it (authors only for their own posts). In the post or page editor it becomes View, once the post is live.",
      "- Comments, Messages and Review queue show how many items are waiting, like the admin menu.",
      "- Cache (admins): purge this page, clear the page cache, reload content and settings, or purge everything; with Cloudflare set up, also purge everything at Cloudflare or open the custom purge. See Cache.",
      "- Your name: your profile, account settings, Hide toolbar on the site, and Sign out.",
      "Hide toolbar on the site keeps the bar in the admin only, in this browser; Show toolbar on the site brings it back. Signing out removes the bar at once.",
      "The bar is not shown in the editor's previews, in focus mode, or when you print a page.",
    ],
  },

  // Operations
  {
    id: "cache",
    kind: "guide",
    section: "Operations",
    title: "Cache",
    summary: "See the page cache and clear it on every server.",
    href: "/admin/cache",
    adminOnly: true,
    keywords: ["cache", "purge", "clear cache", "flush", "stale", "old page", "refresh", "page cache", "performance", "cache bus", "cloudflare", "cdn", "purge everything", "custom purge", "purge on publish"],
    body: [
      "Public pages are rendered once and served from memory, so readers get them fast. Each server of the site keeps its own copy; the cache bus (Redis/Valkey) carries every clear to all of them.",
      "Publishing, editing or deleting a post or page, and saving settings, menus, categories or integrations, already clears the cache everywhere, and the site renders its pages again in the background within seconds. Without the cache bus the other servers catch up within five minutes.",
      "- Purge this page: removes one address (for example /blog/my-post, or / for the home page) on every server. Also in the admin bar while you look at the page.",
      "- Clear page cache: every page is rendered again on its next visit.",
      "- Reload content & settings: reads posts, pages, categories, menus, appearance and integrations from the database again, and clears the page cache.",
      "- Purge all caches: everything above at once.",
      "The page also shows, for the server that answered, how many pages it holds, the memory they use (PAGE_CACHE_MAX_MB), how often visits were served from the cache, and the last cache actions with who ran them. Every action is also in the Audit log.",
      "Cloudflare: when Cloudflare is in front of the site it keeps its own copies of pages. Save its zone ID and an API token (permission Zone → Cache Purge → Purge, this zone only) in Settings → Integrations → Cloudflare, then press Test connection here. From then on Purge this page and Purge all caches also purge Cloudflare, and the Cloudflare card offers Purge everything at Cloudflare and a Custom purge by URLs, prefixes, hostnames or cache tags (one per line).",
      "Purge on publish: publishing, updating, scheduling live, unpublishing or deleting a post, news story, project or page purges Cloudflare's copy of it and of the pages that list it: the home page, the section's listing pages, feeds, its category, tags and author page, the sitemaps and the search index. Appearance, menu, category and tag changes purge everything. It runs a few seconds after the change, in the background; the Cloudflare card shows the last one and whether Cloudflare accepted it. Admin → Cache → Cloudflare settings → Purge Cloudflare when content changes can switch it to everything, or off.",
      "Cloudflare limits how often everything, prefixes, hostnames and tags can be purged (a few times a minute on the Free plan); purging addresses is not limited that way. When Cloudflare refuses, the message says why and the site's own caches are still cleared.",
      "Demo accounts see these tools but cannot run them.",
    ],
  },
  {
    id: "system",
    kind: "guide",
    section: "Operations",
    title: "System status and data sync",
    summary: "Live dependency checks, and every data import run.",
    href: "/admin/system",
    adminOnly: true,
    keywords: ["health", "status", "uptime", "database", "redis", "sync", "import", "google api", "errors", "monitoring", "configure", "seo agent", "degraded"],
    body: [
      "System status runs live checks of every service the site depends on; reload the page (or press Re-run checks) to run them again. The cards at the top count what is down, degraded, not configured and healthy.",
      "Checks are grouped: Core (database, cache, media storage), Publishing (scheduled posts, the editorial calendar, the news desk), SEO & AI (the SEO agent and its failing flows, LiteLLM, Search Console and Google Analytics syncs, ML models), Integrations (email, Turnstile, image generation, social sign-in, payments, breached-password check) and Operations (background jobs, tracing, TLS certificate, backups).",
      "Configure ↗ opens the page where that service is set up in a new tab, so the status page stays open. A service set in the deployment instead (the Kubernetes Secret) names its setting, for example REDIS_URL.",
      "The SEO agent is degraded only while a flow's latest run in the last 24 hours failed; the failing flows and their errors are listed.",
      "Data sync lists every scheduled, manual and backfill run: window, status, who started it, rows written, API requests (with what DataForSEO charged), retries, and errors or notes. Queued runs start within about 30 seconds.",
      "A run that writes nothing says why, as a grey note rather than a red error: DataForSEO volume and difficulty with nothing to buy shows up_to_date (every stored keyword was fetched recently, and the note gives the day the oldest are due again); Live Google ranks with no tracked keywords is skipped with no_tracked_keywords (add some on Keywords → Tracked keywords). The same note is under the run in AI & automation → Runs, where a DataForSEO run's cost shows as API $0.05 instead of no model calls.",
      "A GA4 run that reads no data at all still succeeds but carries the error code no_data, and the dashboard says Synced, but no data. When the GA4 measurement ID is not set, the site sends GA4 nothing: set it in Admin settings → Integrations → Analytics, ads & consent (a web data stream of the GA4 property). The warning clears on the first sync that reads data.",
      "ML models shows the models trained weekly; a model is only used when it beats its rule on held-out data.",
    ],
  },
  {
    id: "backups",
    kind: "guide",
    section: "Operations",
    title: "Backups",
    summary: "Complete backups of the site (database, files, configuration) in one zip: make, download, verify, restore.",
    href: "/admin/backups",
    adminOnly: true,
    keywords: ["backup", "restore", "export", "download", "zip", "encrypt", "verify", "checksum", "schedule", "retention", "recover", "disaster"],
    body: [
      "A full site backup holds every table of the database, every file the site keeps in its storage bucket (media, images, documents, invoices, reports), the configuration, a manifest and checksums. Database only leaves the files out. Choose one and press Back up now: it runs in the background, and this page shows its progress. On a site with the SEO agent the button runs the Website backup flow (CrewAI) and opens that run, which says step by step what happens; come back to this page for the progress bar, Cancel and Download. If the agent cannot start the flow, the backup is made anyway and the page says why. When it is finished it has been read back and checked, file by file.",
      "Backups never hold password hashes, sessions, API keys or tokens, and every credential the site stores (storage, email, AI providers…) is replaced by a placeholder. Stored backups are encrypted (AES-256) with a key derived from the server's SETTINGS_ENCRYPTION_KEY: keep that secret safe outside the site. Download gives you a decrypted copy any zip tool opens; keep it private, it holds accounts, comments and messages.",
      "Verify reads a backup back and checks its signature and the checksum of every file. Restore checks it the same way first, backs up the current database, puts back the files the bucket no longer has, then replaces the database's tables in one step (all or nothing). Accounts are never changed or removed (missing ones are added without a password), the audit log only gains entries, and the credentials the site has now stay. Visitors keep seeing the site while it runs.",
      "When backups are made, what a scheduled one holds, how many of each type are kept, a size limit, encryption and the bucket are in Settings → System & operations → Backups. On a site with the SEO agent, a CrewAI schedule of the Website backup flow (AI & automation → Schedules) can make them instead; the built-in schedule then stands down. How to recover a whole site on a new deployment: docs/BACKUPS.md.",
      "Demo accounts can look at backups but cannot download, make, verify, restore or delete them.",
    ],
  },
  {
    id: "content-export",
    kind: "guide",
    section: "Operations",
    title: "Export & import content",
    summary: "Your posts and pages as portable Markdown or JSON files, and the import of such files as drafts.",
    href: "/admin/export",
    adminOnly: true,
    keywords: ["export", "import", "markdown", "json", "front matter", "migrate", "move", "portable", "zip", "wordpress", "download content"],
    body: [
      "Backups are for restoring this site. Export & import (Tools) is for moving content elsewhere: a zip with one Markdown file per post and page, every field (title, SEO and social fields, cover, sources, tags, cornerstone…) in its front matter and the text below it, plus categories, tags, authors, redirects and a list of the media the posts use with their URLs. Choose JSON for one .json file per post and page instead. The format is versioned and described in docs/CONTENT_EXPORT.md.",
      "- Collections: Articles, News, Projects and Pages. Status of posts: published, scheduled, draft, in review, archived (the trash is never exported; pages have no status).",
      "- From and To: posts by publication date (a post never published: the day it was created), pages by their last update; days in editorial time (IST). Leave them empty for everything.",
      "- Format: Markdown or JSON.",
      "- Include media files: adds the media library files the exported posts and pages use. This is built in the background and stored in the media bucket; the page shows its progress and a Stop button, then a Download link. Each click on Download makes a link that works for 15 minutes; the archive is deleted 24 hours after it was made. It needs media storage (Settings → Integrations → Cloudflare R2 / Amazon S3); without it the option is off and says why. Without media files the zip downloads straight away and is stored nowhere.",
      "An export never holds email addresses, passwords or their hashes, sessions, API keys, tokens or other secrets, nor who created a redirect: authors are their public profile (name, slug, job title, bio, links). It does hold drafts and the whole of members-only posts, so keep it private.",
      "Import takes the same zip (Markdown or JSON, up to 10 MB: export without media files). Every post becomes a new draft, never published and never written over an existing post: a slug that is taken gets -imported (then -imported-2, …). Pages have no draft state, so they go to Pages → Trash; restore one to publish it. Missing categories are created from the export's categories.json; tags come with the posts. No account is ever created: a byline whose slug matches an author of this site keeps that author, any other becomes yours. Redirects and media files are not imported. The report lists every file: created, created under a new slug, or not imported and why, with what each draft still needs before it can be published (an image not found on this site, a missing category).",
      "Exports, downloads and imports are recorded in the audit log. Demo accounts can look at the page but cannot export or import.",
    ],
  },
  {
    id: "database",
    kind: "guide",
    section: "Operations",
    title: "Database browser",
    summary: "Connection, table sizes, maintenance and a read-only browser.",
    href: "/admin/database",
    adminOnly: true,
    keywords: ["postgres", "sql", "tables", "data", "browse"],
    body: ["See the database connection, table sizes and maintenance tasks, and browse tables read-only. Passwords, tokens and secret settings are always redacted."],
  },
  {
    id: "article-index",
    kind: "guide",
    section: "Operations",
    title: "Article index",
    summary: "See whether the index Ask the Blog and the agents search is reachable, how many posts it holds and how syncing is going.",
    href: "/admin/article-index",
    adminOnly: true,
    keywords: ["article index", "qdrant", "moks-rag", "hybrid rag", "vectors", "embeddings", "chunks", "rag", "search index", "reindex", "pgvector", "lancedb"],
    body: [
      "The article index is where Ask the Blog and the SEO agents look things up: every published post cut into passages, each with a vector from the embeddings model. It lives in the shared Hybrid RAG service, in one collection for this site. This site sends posts to it; the SEO agent searches it.",
      "At the top: how many posts the collection holds (as the SEO agent sees it), how many were synced in the last seven days and when the last sync finished, how many sync jobs are waiting or retrying, and how many failed. A notice appears when the SEO agent has no connection to the service, when the service did not answer, or when this site has no bearer token and so sends nothing.",
      "A post is indexed when you publish or update it, and removed when you unpublish it, move it to the trash or set it to noindex. Members-only posts contribute only their free preview. To search the index yourself or send every post again, open Settings → AI & SEO → Hybrid RAG: Test search and Reindex all posts are there.",
      "Chunks and vectors are not browsed on this page any more. Until December 2026 the SEO agent kept its own copy of the index in PostgreSQL (pgvector) and this page listed its rows; that copy is no longer written or searched, and LanceDB before it is gone too. The service's own Qdrant dashboard shows the stored passages.",
    ],
  },
  {
    id: "audit",
    kind: "guide",
    section: "Operations",
    title: "Audit log",
    summary: "Every change and every sign-in attempt.",
    href: "/admin/audit",
    adminOnly: true,
    keywords: ["audit", "history", "log", "security", "sign-in", "login attempts", "who changed"],
    body: ["Every change made from the admin or the API, and every sign-in (successful, failed, rate-limited or blocked by the bot check), with the client IP and browser. Filter it to find who changed what and when."],
  },

  // Account
  {
    id: "profile",
    kind: "guide",
    section: "Account",
    title: "Author profile",
    summary: "The public profile shown on your posts.",
    href: "/admin/profile",
    keywords: ["profile", "bio", "author page", "avatar", "byline"],
    body: ["Your author profile is the public page shown on your posts (at /authors/your-slug). Create it if you do not have one, and keep the bio and links up to date.", "Your account picture (uploaded on your account page, or the one from Google or GitHub) is your author photo: it is shown in the byline of your posts, on your author page and on the home page's editor card. Without one, your initials are shown."],
  },
  {
    id: "privacy",
    kind: "guide",
    section: "Account",
    title: "Personal data: export and deletion",
    summary: "What a person can download, and what deleting an account erases, anonymises and keeps.",
    keywords: ["privacy", "gdpr", "personal data", "export my data", "download my data", "delete my account", "erase", "anonymise", "kept", "invoices", "former member"],
    body: [
      "Every signed-in person (readers too) has two buttons in Account settings: Download my data and Email me a link to delete my account. An admin can do the same for someone in Users → Privacy requests.",
      "Exported (one JSON file): the account and profile, sign-in methods and sessions (never passwords or tokens), their sign-in history, comments, likes and reports, API keys and AI assistant connections (never the keys), bookings, payments and invoices addressed to their email address, messages they sent, the posts they wrote (a list) and all their Python practice data. Ask the Blog questions are not in it: they are stored without any link to a person.",
      "Deleting an account: it needs a sign-in within the last hour and working email. The person gets a link that works once, for 24 hours; opening it shows what will happen, and only the Delete my account button on that page deletes anything. If email is not set up, the page says so and offers no button.",
      "- Erased: the account, profile and picture, sign-in methods and sessions, API keys, assistant connections, likes, reports, contact messages, unsaved editor work and all Python practice data.",
      "- Anonymised: comments stay so conversations remain readable, signed \"Former member\"; booked calls keep their time slot without name, email or notes; the security log and records of staff work keep their entries with the email address replaced by \"erased user\".",
      "- Kept: invoices and payments addressed to the person (tax law), listed to them before and after; posts (an account that still owns posts cannot be deleted until an admin reassigns or deletes them); the record of the request itself, without the address.",
      "The only admin account can never be deleted. Backups made earlier still hold the old data until they are replaced; after restoring one, erase the person again (Privacy requests flags it). The full table of what is stored where is docs/PRIVACY.md.",
    ],
  },
  {
    id: "api-keys",
    kind: "guide",
    section: "Account",
    title: "API keys",
    summary: "Manage posts from scripts and automations.",
    href: "/admin/api-keys",
    keywords: ["api", "token", "key", "automation", "script", "integration"],
    body: [
      "Create API keys to manage posts from scripts and automations. A key acts with its owner's permissions; revoke one you no longer need. Demo accounts cannot create keys.",
      "Scopes decide what a key may do: posts:read lists and reads posts, posts:draft creates and edits drafts only, posts:write can also publish, and images:write pushes site images (the files your content refers to as /images/…) to storage. Only an admin can create a key with images:write, because a site image can be part of any page.",
    ],
  },
];

const faq = (id: string, section: GuideSection, title: string, body: string[], extra: Partial<GuideEntry> = {}): GuideEntry => ({
  id,
  kind: "faq",
  section,
  title,
  summary: body[0]!,
  body,
  ...extra,
});

const faqs: GuideEntry[] = [
  faq("faq-menu-moved", "Getting started", "The menu is arranged differently. Where did a page go?", [
    "Every page is still there, at the same address; only the grouping changed. Type its name in Filter menu at the top of the menu to find it.",
    "- Since December 2026 the menu has two parts. Editorial calendar holds the calendar, Posts, Keywords, Media, Pages, Comments and SEO tools; Admin settings holds the Dashboard, Users, Billing, Appearance, Tools, AI & automation, Settings and Practice. Admin settings is closed until you open its heading.",
    "- The Review queue and Promotion are under Editorial calendar → Calendar (they were under Posts). Categories and Tags are under Posts.",
    "- Keywords (with Striking distance, Content gaps, Cannibalization and Tracked keywords) and the SEO tools (Recommendations, Content audit, Internal linking, Content analytics, Search performance, Visitor analytics, Page insights, SEO-AI reports, Technical health, Backlinks, AI visibility, Redirects) were under AI & SEO; they are under Editorial calendar now.",
    "- The Editorial calendar and Content & publishing settings are Editorial calendar → Calendar → Content settings, and nowhere in Settings any more; their old Settings addresses open them there. Content sources, Content topics and Profiles & playground are groups of the same Settings list. Settings had three rows of tabs until December 2026; it is one list of groups now, and every old link still opens the right group.",
    "- What was left of AI & SEO is AI & automation, under Admin settings: the CrewAI console, Flows, Runs, Crews, CrewAI reports, Categories, Skills, Configuration, ML models and Article index (Article index replaced LanceDB, whose old address opens it).",
    "- The site's design is Appearance → Customise. Every other setting, including those that were on Integrations, Storage, Email, AI & SEO → Settings, Users, Cache, Payments, Bookings, Backups, Practice and Invoices, is under Settings, by category (since November 2026).",
    "- System status (now Site health), Cache, Backups, Database, Data sync and Audit log are under Tools.",
    "- Author profile is Users → Profile, next to API keys. The User manual is Help, at the foot of the menu.",
    "Pin the pages you use most (the star beside each): they are then listed first.",
  ], { href: "/admin", keywords: ["menu", "moved", "missing", "where", "find", "sidebar", "navigation", "reorganised", "ai & seo", "admin settings", "editorial calendar", "keywords"] }),
  faq("faq-privacy-request", "Site settings", "Someone asked me to delete (or send them) their data. What do I do?", [
    "Open Users → Privacy requests. For a copy, enter their email address under Export a person's data and send them the file privately. To delete, enter it under Erase a person's data, review what is erased and kept, type the address again and press Erase now.",
    "Use Erase rather than Delete in All users: Erase keeps their comments (signed \"Former member\"), keeps invoices and payments for tax law, and records the request. If they still own posts, reassign or delete those first. They can also do it themselves from Account settings.",
  ], { href: "/admin/privacy", adminOnly: true, keywords: ["gdpr", "privacy", "delete my data", "erase", "export", "request", "right to be forgotten"] }),
  faq("faq-demo-save", "Getting started", "I'm a demo user. Why can't I save anything?", [
    "Demo accounts are read-only by design: you see the admin exactly as the owner does, but every save, publish, delete, send, sync and AI action is refused and nothing is stored.",
    "Ask the site owner for an author or admin account if you need to make changes.",
  ], { keywords: ["demo", "read-only", "save", "denied", "refused", "permission"] }),
  faq("faq-demo-data", "Getting started", "Is the data I see as a demo user real?", [
    "Yes. Demo accounts see the live publication's data, as an admin does. Secrets (keys, passwords, tokens) stay masked everywhere.",
  ], { keywords: ["demo", "real", "data", "privacy"] }),
  faq("faq-cant-see-page", "Getting started", "Why don't I see some pages in the menu?", [
    "Authors only see the pages they can use: content, comments, their profile and API keys. Editorial & AI, Insights, Site settings and Operations are for admins (and read-only demo accounts).",
  ], { keywords: ["missing", "menu", "hidden", "permission", "author"] }),
  faq("faq-publish", "Content", "How do I publish a post?", [
    "Open the post in Admin → Posts, fill in the required fields (title, description, category, content type; sources for news) and press Publish in the editor.",
    "To publish later, schedule it instead. AI-drafted articles are published by approving them in the Review queue.",
  ], { href: "/admin/posts", keywords: ["publish", "go live", "schedule", "post"] }),
  faq("faq-faq-structured-data", "Content", "How do I add an FAQ or custom structured data to a post?", [
    "FAQ: in the editor choose Insert block (+ or /) → FAQ (questions and answers). Fill in the section title, an optional introduction and the questions with their answers (Markdown: bold, links, lists and code; no headings). Readers see a section with each question as a heading; search engines get the same questions and answers as FAQPage structured data, made from what the page shows. Edit it later with Edit questions on the block's card. A question without an answer is shown but not marked up, and on a members-only post only an FAQ in the free preview is marked up.",
    "Custom structured data: in the editor's sidebar, Search appearance → Custom structured data (JSON-LD). Paste schema.org JSON for something the post shows that the site does not describe by itself: HowTo, SoftwareSourceCode, SoftwareApplication, WebApplication, Course, LearningResource, Event, Dataset, VideoObject, Review, ClaimReview, Product, Book, ItemList, DefinedTermSet or Quiz, up to 16 KB. The article, author, publisher, breadcrumbs and FAQ are built for you and cannot be added or overridden there, and the field says what is wrong as you type. A post with invalid custom JSON-LD cannot be published.",
    "The post's Insights (Structured data inputs), Technical health and the check after an SEO draft is published all verify both on the live page.",
  ], { href: "/admin/posts", keywords: ["faq", "questions", "answers", "faqpage", "schema", "structured data", "json-ld", "jsonld", "rich results", "howto", "schema.org"] }),
  faq("faq-publish-checklist", "Content", "The publish checklist shows problems. Can I still publish?", [
    "Yes. The checklist (the same checks as the editor's SEO & readability panel) only warns: press Publish anyway, or Keep editing to fix things first. Only real errors, such as a missing category or an image without alt text, stop a post from publishing, and the editor lists those after you press Publish.",
  ], { href: "/admin/posts", keywords: ["publish", "checklist", "seo", "readability", "warning", "blocked", "anyway"] }),
  faq("faq-markdown", "Content", "Can I write in Markdown?", [
    "Yes. Markdown is the stored format; switch the editor to Markdown mode at any time and back to Visual without losing anything.",
  ], { href: "/admin/posts", keywords: ["markdown", "md", "source", "html"] }),
  faq("faq-image-delete", "Content", "Why can't I delete an image from the media library?", [
    "A file that is still used by a post cannot be deleted. The media library shows where it is used; remove it from those posts first.",
  ], { href: "/admin/media", keywords: ["delete", "image", "media", "in use"] }),
  faq("faq-alt-text-ai", "Content", "Can AI write alt text for images already in the media library?", [
    "Yes, as a suggestion you review. Open an image in Media and press ✨ Suggest alt text, or (admins) suggest it for every public image missing alt text from the library page; those wait in Media → Alt text suggestions. Nothing is written to an image until someone accepts it.",
    "If the button says the model cannot read images, choose a vision model's LiteLLM alias in Editorial calendar → Settings → AI alt text, or set supports_vision in that model's info in LiteLLM.",
  ], { href: "/admin/media/alt-text", keywords: ["alt text", "ai", "vision", "accessibility", "describe image", "suggest"] }),
  faq("faq-ai-publish", "Editorial & AI", "Does AI ever publish on its own?", [
    "No. AI-drafted articles and news wait in the review queues until a person approves them. Assistants connected through MCP can never approve or publish.",
    "The one automatic change is internal linking, when its weekly job is switched on, and it works within strict limits.",
  ], { keywords: ["ai", "automatic", "publish", "claude", "safety", "approve"] }),
  faq("faq-ai-cost", "Editorial & AI", "How is AI spending kept under control?", [
    "LiteLLM holds every LLM budget: a budget for the site's team and one per key (Ask the Blog and the tutor have their own keys), set in LiteLLM and shown under Settings → Integrations → LiteLLM. Content flows keep their image caps on top. AI and paid calls are always explicit actions, never triggered by just viewing a page.",
  ], { keywords: ["cost", "budget", "spend", "money", "ai"] }),
  faq("faq-stale-data", "Insights", "The search or analytics numbers look out of date. Why?", [
    "Search Console data is usually two to three days behind. Check Admin → Data sync for the latest run and its errors; queued runs start within about 30 seconds.",
  ], { href: "/admin/sync", adminOnly: true, keywords: ["stale", "old", "missing", "data", "sync", "delay"] }),
  faq("faq-numbers-differ", "Insights", "Why do backlink counts differ from Google Search Console?", [
    "Backlinks come from DataForSEO's own crawl, not Google's, so their counts differ. Read both as trends.",
  ], { href: "/admin/backlinks", adminOnly: true, keywords: ["backlinks", "different", "mismatch"] }),
  faq("faq-add-user", "Site settings", "How do I add a user?", [
    "Admin → Users. Either invite a demo user by email (they choose their own password), or use “Add a user with a password” to create an account of any role with a password you set and share yourself.",
  ], { href: "/admin/users", adminOnly: true, keywords: ["add user", "create user", "invite", "new account", "password"] }),
  faq("faq-invite-expired", "Site settings", "A demo invitation link expired. What now?", [
    "Press Resend invite on that user's row in Admin → Users for a new 72-hour link, or the person can use Forgot password on the sign-in page.",
  ], { href: "/admin/users", adminOnly: true, keywords: ["invite", "expired", "link", "resend"] }),
  faq("faq-remove-access", "Site settings", "How do I remove someone's access?", [
    "Ban the account, delete it, or change its role in Admin → Users. Each of these signs the person out immediately.",
  ], { href: "/admin/users", adminOnly: true, keywords: ["remove", "revoke", "ban", "access", "sign out"] }),
  faq("faq-email", "Site settings", "Why are emails (invitations, password resets) not arriving?", [
    "Check Settings → Integrations → Email delivery: outgoing email must be configured. Then check System status for a failing email check, and ask the person to look in their spam folder.",
  ], { href: "/admin/settings/integrations?section=email", adminOnly: true, keywords: ["email", "not arriving", "reset", "invite", "ses"] }),
  faq("faq-undo-design", "Site settings", "I published an appearance change by mistake. Can I undo it?", [
    "Yes. Appearance keeps a history; roll back to the previous version.",
  ], { href: "/admin/appearance", adminOnly: true, keywords: ["undo", "rollback", "revert", "design", "theme"] }),
  faq("faq-html-sitemap", "Site settings", "Is there a sitemap page for readers?", [
    "Yes: /sitemap lists every page, topic, author and published article, the articles grouped by section (Articles, News, Projects) and topic, newest first. It is made from the same list as sitemap.xml, so the two always show the same addresses.",
    "Left out of both: drafts, posts waiting for review or scheduled for later, the trash, posts and pages marked noindex, posts whose canonical URL points to another site, and topic pages too thin to be indexed (they show as plain headings). Members-only posts are listed, because readers see their free preview.",
    "Also left out, of these and of the news sitemap, the feeds and llms.txt: addresses that the site folder redirects (config/redirects.json) or answers as gone (config/gone.json).",
    "The page is always there and search engines may index it. To link to it, turn on Appearance → Footer → Sitemap link and publish: the footer then shows Sitemap next to the policy links, and sitemap.xml lists /sitemap too. You can also add it to any menu.",
  ], { href: "/admin/appearance", keywords: ["sitemap", "html sitemap", "site map", "all pages", "archive", "index of articles", "footer link"] }),
  faq("faq-who-changed", "Operations", "How do I find out who changed something?", [
    "Admin → Audit log records every change made from the admin or the API, and every sign-in, with the person, time, IP and browser.",
  ], { href: "/admin/audit", adminOnly: true, keywords: ["who", "changed", "history", "audit"] }),
  faq("faq-backup", "Operations", "Are passwords included in backups?", [
    "No. Backups exclude password hashes, sessions, API-key hashes and stored credentials. Choose encryption when you create one if it will leave your machine.",
  ], { href: "/admin/backups", adminOnly: true, keywords: ["backup", "password", "security", "encrypt"] }),
  faq("faq-stale-page", "Operations", "I changed something but the site still shows the old version. What do I do?", [
    "Reload the page first: saving already clears the site's cache (and Cloudflare's, when it is set up in Settings → Integrations → Cloudflare). If it is still old, open the page and choose Cache → Purge this page in the admin bar (or Admin → Cache). Your browser may also keep a page for a while: try a private window.",
  ], { href: "/admin/cache", adminOnly: true, keywords: ["old", "stale", "cache", "not updating", "purge", "refresh"] }),
  faq("faq-site-down", "Operations", "Something on the site is broken. Where do I look first?", [
    "Admin → System status runs live checks of every dependency. Then check Data sync for failed runs and the Audit log for recent changes.",
  ], { href: "/admin/system", adminOnly: true, keywords: ["broken", "down", "error", "outage", "troubleshoot"] }),
  faq("faq-public-guide", "Getting started", "Can readers see this guide?", [
    "Only if an admin turns on Appearance → General → Public user manual. It then appears at /user-manual for everyone, read-only and without any of your data. It is off by default.",
  ], { href: "/admin/appearance", keywords: ["public", "guide", "manual", "documentation", "share"] }),
  faq("faq-title-templates", "Site settings", "How do I change how page titles and descriptions look in search results?", [
    "Appearance → SEO & integrations → Title and description templates has a title template and a meta description template for each type of page: Articles, News, Projects, Pages, Topic pages, Tag pages, Author pages and the Search page. Each shows a search-result preview with one of your own pages, and listings also show their page 2. Publish to apply them.",
    "Variables: {title} (the page's own title), {site} (the site name), {sep} (the title separator), {category} (the topic), {author}, {page} (“Page 2” and so on, empty on the first page), {year}, and in descriptions {description} (the page's own description). A variable a type does not have, or a misspelt one, is an error and blocks publishing. A title template must include {title} (topic and author pages may use {category} or {author}) so pages do not share a title.",
    "A part whose variables are empty, such as a topic on a page or {page} on the first page, is left out with its separator: “{title} {sep} {page} {sep} {site}” is “Kubernetes | Jithendar.com” on page 1 and “Kubernetes | Page 2 | Jithendar.com” on page 2. {site} is left out when the title would be longer than 60 characters. Page 2 onwards always has its own title: without {page}, “(page 2)” follows the title.",
    "An empty template changes nothing: the page's title, the separator and the site name, and the page's own description, as before. A post's or page's own SEO title and meta description (in the editor) always win over a template. The Articles, News and Projects listings keep their own search titles.",
  ], { href: "/admin/appearance?section=seo", adminOnly: true, keywords: ["title template", "meta description template", "seo title", "page title", "separator", "search result", "snippet", "pagination", "page 2", "variables"] }),
  faq("faq-ai-model", "SEO agent, AI & ML", "Which AI models does the CMS use?", [
    "LiteLLM answers every model call (the aliases cms-claude-sonnet-latest for drafting and crews and ops-claude-haiku-latest for classifying; which model each points at is set in LiteLLM). Crews, content flows and writing profiles can name another alias. Images and video are made by LiteLLM's image and video models (the aliases moks-cms-image and moks-cms-video; Media → Generate and the editor). AI visibility asks the assistants you switch on, each through its own LiteLLM alias.",
  ], { href: "/admin/settings/editorial?section=ai", adminOnly: true, keywords: ["model", "litellm", "alias", "claude", "gemini", "openai", "llm", "image model"] }),
  faq("faq-ml-trust", "SEO agent, AI & ML", "Can I stop an ML model from being used?", [
    "Yes. Set its override to rule on the ML models page; the site then always uses the rule. auto (the default) only uses a model that beat the rule on held-out data and is less than 14 days old.",
  ], { href: "/admin/models", adminOnly: true, keywords: ["ml", "model", "disable", "override", "rule"] }),
  faq("faq-mcp-revoke", "SEO agent, AI & ML", "How do I disconnect Claude from the admin?", [
    "Settings → AI & SEO → MCP → Connected clients → Revoke on its row. The token stops working at once. To switch the whole admin MCP server off, the operator sets ADMIN_MCP_ENABLED=false.",
  ], { href: "/admin/settings/ai-seo?section=mcp", adminOnly: true, keywords: ["mcp", "revoke", "disconnect", "claude"] }),
  faq("faq-seo-budget", "SEO agent, AI & ML", "How much does the SEO agent spend on AI?", [
    "Every LLM call goes through LiteLLM, and its budgets are the only LLM limit: the site's team budget and each key's (agent, Ask the Blog, web, tutor), set in LiteLLM. A call over one is refused and the flow pauses as \"paused (budget)\". No budget is set until you set one. Settings → Integrations → LiteLLM shows the spend. DataForSEO is not an LLM and keeps its own monthly cap.",
  ], { href: "/admin/settings/integrations?section=llm", adminOnly: true, keywords: ["cost", "budget", "spend", "claude", "dataforseo"] }),
  faq("faq-social-login", "Site settings", "Google sign-in says redirect_uri_mismatch. What is wrong?", [
    "The callback URL registered with Google must match the one shown in Settings → Integrations → Google & GitHub sign-in exactly, including https and the path.",
  ], { href: "/admin/settings/integrations?section=social", adminOnly: true, keywords: ["google", "oauth", "redirect", "sign-in", "error"] }),
  faq("faq-executor-safe", "Content", "Is it safe to let readers run code on the site?", [
    "Their code runs in a separate, throw-away sandbox with no internet and no access to the website, its database or any passwords, and with strict time and memory limits. The website grades the results itself.",
  ], { href: "/admin/practice", keywords: ["executor", "sandbox", "security", "python", "code"] }),
  faq("faq-crewai", "SEO agent, AI & ML", "What is a “crew” and an “agent”?", [
    "An agent is one AI helper with one job (for example “editor” or “technical reviewer”). A crew is a small team of agents that work one after another on the same task. A flow is the step-by-step recipe that runs the crew and saves its draft.",
  ], { adminOnly: true, keywords: ["crewai", "crew", "agent", "flow"] }),
  faq("faq-ml-why-rule", "SEO agent, AI & ML", "Why does a number say “rule” instead of “model”?", [
    "The model was not used because it has not yet proven better than the rule, does not have enough history for that page, or its results are more than 14 days old. The rule is the safe default.",
  ], { href: "/admin/models", adminOnly: true, keywords: ["ml", "rule", "model", "label", "stale"] }),
  faq("faq-agent-down", "SEO agent, AI & ML", "What happens if the seo-agent stops?", [
    "The website keeps working. Background jobs (syncs, drafts, reports, ML) wait until it is back; Data sync and System status show the problem.",
  ], { href: "/admin/system", adminOnly: true, keywords: ["seo-agent", "down", "outage", "jobs"] }),
  faq("faq-invoice-no-pay-button", "Community", "The client says there is no Pay button on the invoice. Why?", [
    "The Pay button is shown only while the invoice is sent, unpaid and has a working Razorpay payment link.",
    "- Razorpay was not connected when the invoice was sent, or online payment is switched off in Invoices → Settings: the invoice went out without a link. Connect Razorpay (Payments → Razorpay payments), open the invoice and press Create a payment link.",
    "- The link expired or was cancelled in the Razorpay dashboard: open the invoice and press Create a payment link.",
    "- The invoice is already paid or void: its page says so instead.",
    "The client does not need a new email: their link stays the same and shows the button as soon as there is a payment link.",
  ], { href: "/admin/invoices", adminOnly: true, keywords: ["invoice", "pay button", "payment link", "razorpay", "expired", "cannot pay"] }),
  faq("faq-invoice-not-marked-paid", "Community", "The client paid, but the invoice still says sent. What now?", [
    "An invoice is marked paid when Razorpay tells the site: through the webhook, or when the client comes back to the invoice page after paying.",
    "Check that the webhook in the Razorpay dashboard points at this site, has the secret from Payments → Razorpay payments, and includes the events payment_link.paid, payment_link.cancelled and payment_link.expired. Razorpay sends a missed event again for a while.",
    "If the money arrived another way (a bank transfer), open the invoice and press Mark as paid. If Razorpay shows the payment but the invoice is still open, Mark as paid notices the online payment and records it as such.",
  ], { href: "/admin/invoices", adminOnly: true, keywords: ["invoice", "paid", "webhook", "razorpay", "still sent", "unpaid", "mark as paid"] }),
  faq("faq-invoice-change-sent", "Community", "Can I change or delete an invoice after sending it?", [
    "No. A sent invoice keeps its number, its amounts and the business details it was sent with, so what the client received and what you have always match.",
    "To correct it: press Copy to a new draft, fix the copy and send it, then Void the wrong one. The voided invoice stays in the list with its number, and the client's old link shows it as cancelled.",
    "Only a draft that was never sent can be deleted.",
  ], { href: "/admin/invoices", adminOnly: true, keywords: ["invoice", "edit", "change", "delete", "void", "correct", "mistake", "credit note"] }),
  faq("faq-api", "Account", "Can I manage posts from a script?", [
    "Yes. Create an API key in Admin → API keys; it acts with your permissions.",
    "A script can also send a post as its MDX file. A new post arrives as a draft, a post that is still a draft is updated, and a published post is left alone: you review and publish in Admin → Posts.",
  ], { href: "/admin/api-keys", keywords: ["api", "script", "automation", "key", "mdx", "file", "push", "ci"] }),
  faq("faq-site-images", "Account", "How do images from the site's repository reach the site?", [
    "Files under public/images/ in the site's repository are pushed to storage (Cloudflare R2) with an API key that has the images:write scope, and are then served at the same /images/… address as before. No build or restart is needed.",
    "A PNG is stored as lossless WebP, about half the size with the same pixels. Keep writing the .png path in your content: pages load the smaller file, and the .png address still answers for social cards and old links.",
    "Pushing a changed file to the same path replaces the image on every page that uses it.",
  ], { href: "/admin/api-keys", adminOnly: true, keywords: ["images", "diagram", "svg", "png", "webp", "r2", "storage", "push", "api"] }),
];

export const GUIDE: GuideEntry[] = [...guides, ...faqs];

/**
 * Where the manual lives: the staff copy inside the admin and the public copy (Appearance → General →
 * Public user manual). Every entry has its own page at <base>/<id>; <base>/print is the whole manual on one page.
 */
export const GUIDE_ADMIN_BASE = "/admin/user-manual";
export const GUIDE_PUBLIC_BASE = "/user-manual";
/** Path segments under the manual that are pages of their own, so no entry may use them as its id. */
export const GUIDE_RESERVED_IDS: readonly string[] = ["print"];

export const guideArticlePath = (base: string, id: string) => `${base}/${id}`;

const pathOf = (href: string) => href.split(/[?#]/)[0]!;

export type GuideTocSection = { section: GuideSection; guides: GuideEntry[]; faqs: GuideEntry[] };

/** The contents: sections in the order of GUIDE_SECTIONS; inside one, its guides, then its questions. */
export function guideToc(entries: GuideEntry[]): GuideTocSection[] {
  return GUIDE_SECTIONS.map((section) => ({
    section,
    guides: entries.filter((e) => e.section === section && e.kind === "guide"),
    faqs: entries.filter((e) => e.section === section && e.kind === "faq"),
  })).filter((s) => s.guides.length + s.faqs.length > 0);
}

/** Every entry in reading order, which is the order of the contents. */
export function guideReadingOrder(entries: GuideEntry[]): GuideEntry[] {
  return guideToc(entries).flatMap((s) => [...s.guides, ...s.faqs]);
}

/** The entries before and after `id` in reading order (for the previous / next links). */
export function guideNeighbours(entries: GuideEntry[], id: string): { previous: GuideEntry | undefined; next: GuideEntry | undefined } {
  const order = guideReadingOrder(entries);
  const i = order.findIndex((e) => e.id === id);
  return i < 0 ? { previous: undefined, next: undefined } : { previous: order[i - 1], next: order[i + 1] };
}

/** What to read next: entries about the same admin page first, then the rest of the section, in reading order. */
export function guideRelated(entries: GuideEntry[], entry: GuideEntry, limit = 6): GuideEntry[] {
  const others = guideReadingOrder(entries).filter((e) => e.id !== entry.id);
  const page = entry.href ? pathOf(entry.href) : null;
  const samePage = page ? others.filter((e) => e.href && pathOf(e.href) === page) : [];
  const sameSection = others.filter((e) => e.section === entry.section && !samePage.includes(e));
  return [...samePage, ...sameSection].slice(0, limit);
}

/** Whether a settings group (user-guide-settings.ts) describes the admin page this entry is about. */
export function sameAdminPage(entry: GuideEntry, href: string): boolean {
  return Boolean(entry.href) && pathOf(entry.href!) === pathOf(href);
}

/** The entries a signed-in role may read: authors do not get admin-only pages (demo accounts read as admins). */
export function guideFor(isAdmin: boolean): GuideEntry[] {
  return isAdmin ? GUIDE : GUIDE.filter((e) => !e.adminOnly);
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** Entries matching every word of `query` (in title, summary, body or keywords), best matches first. */
export function searchGuide(entries: GuideEntry[], query: string, section?: string, kind?: string): GuideEntry[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  const pool = entries.filter((e) => (!section || e.section === section) && (!kind || e.kind === kind));
  if (!words.length) return pool;
  const scored: { e: GuideEntry; score: number }[] = [];
  for (const e of pool) {
    const title = norm(e.title);
    const keys = norm((e.keywords ?? []).join(" "));
    const text = norm(`${e.summary} ${e.body.join(" ")} ${e.section}`);
    let score = 0;
    let all = true;
    for (const w of words) {
      const s = (title.includes(w) ? 5 : 0) + (keys.includes(w) ? 3 : 0) + (text.includes(w) ? 1 : 0);
      if (!s) {
        all = false;
        break;
      }
      score += s;
    }
    if (all) scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.e);
}
