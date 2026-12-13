## D-84 Ask the Blog: stream only after a valid citation; narrower injection filter
Deltas used to go out before `guard_output`, so a link or an uncited (later discarded) answer could reach the reader.
Streaming now starts at the first in-range `[n]` and strips links per whitespace-bounded piece. The injection filter
refused honest questions on an AI blog ("how do I write a system prompt…", a reader named Dan): it now matches only
phrasing aimed at this assistant's prompt and a capitalised `DAN`. The eval set's hard questions and the opt-in
generation eval (citation precision, faithfulness via an `eval_judge` call) replace a CI recall gate, which hashed
embeddings can't make meaningful.
