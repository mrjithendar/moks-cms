# SEO intelligence platform: decisions and deviations

The decisions are one file each in [decisions/](decisions/), named `D-NNN-<slug>.md` (D-21 is
`decisions/D-021-….md`). This file is only an index and lists no entries: adding them here made every parallel pull
request conflict. A reference "docs/seo/DECISIONS.md D-21" in code or docs means `decisions/D-021-*.md`.

- How the folder is named, how to take the next number and add a decision: [decisions/README.md](decisions/README.md).
- In order: `ls docs/seo/decisions`, or `npm run docs:index -- decisions` (number, date, title to stdout).
