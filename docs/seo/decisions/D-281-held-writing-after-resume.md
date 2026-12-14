## D-281 Writing held by the pause starts after Resume, with or without a date (KAN-104 C, 2026-12-14)

- **Context.** While automation is paused with "also stop writing and images" (D-184), an automatic draft is held:
  the item gets `brief.writingDeferred` and the note "Writing waits … It starts after Resume". After Resume the
  editorial tick wrote only held items that had a date (`startDueDrafts` required `target_date`). A held item without
  a date was never written, and D-208 then returned it to Topics as a new topic, which kept only part of its brief
  (notes, keyword, gap, audience, intent, outline) and lost the rest (news sources, the topic's research).
- **Decision (default; the owner had not decided, KAN-104 option C).** Do what the note promises: after Resume the
  tick writes every held item, dated or not. D-208 leaves a held item alone, and D-217 links it a topic instead, so it
  is listed under Topics and keeps its place and brief on the calendar.
- **Not changed.** Items with no held writing still go back to Topics as before (D-208). The owner can still choose
  the other way (send held, undated items back to Topics) later.
