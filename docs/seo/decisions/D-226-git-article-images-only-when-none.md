## D-226 A Git article gets new images only when it has none of its own (2026-12-13)

- **Problem.** D-199 planned a pushed article's images like a crew draft's: a cover when the file has none, and a
  diagram or illustration in every chosen section without an image, even when the author put images in the article.
- **Decision (owner).** The cover is generated when the file has none, as before. Then: if the body has any image of
  its own, nothing more is added (the author chose the article's images); if it has none, the content is analysed
  and diagrams and illustrations are planned exactly as for every other article (`chooseSections`, the owner's image
  settings). `planImages(..., { onlyWhenNone })`, set for drafts of kind `git_import`.
- **Not changed.** Crew drafts. Images already made for a Git article are kept and put back on a re-push (D-199).
