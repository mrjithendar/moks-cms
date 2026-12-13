## D-228 A Git article gets new images only when it has none of its own (2026-12-13)

- **Problem.** D-199 planned a pushed article's images like a crew draft's: a cover when the file has none, and a
  diagram or illustration in every chosen section without an image, even when the author put images in the article.
- **Decision (owner).** The cover is **always generated**, even when the file names a `featuredImage`: the generated
  one replaces the file's cover when it is made (`setCover` replace), and goes back on a re-push. Then: if the body has any image of
  its own, nothing more is added (the author chose the article's images); if it has none, the content is analysed
  and diagrams and illustrations are planned exactly as for every other article (`chooseSections`, the owner's image
  settings). `planImages(..., { onlyWhenNone, newCover })`, set for drafts of kind `git_import`.
- **Not changed.** Crew drafts. Images already made for a Git article are kept and put back on a re-push (D-199).

_Renumbered from D-226 (2026-12-13): #415 (lab start time) merged D-226 first; #416 took the same number minutes later._
