## D-221 Topics lists "Pushed from Git" as a source (2026-12-13)

- **Problem.** A Git article's topic is the linked topic D-217 makes: source kind `calendar`, ref `git`. Topics' Source
  filter listed only the topic kinds, so it had "From the calendar" but no Git option, and the topic's Details said
  "From the calendar: git". The Calendar's filter has "Pushed from Git" (D-199).
- **Decision.** `topicSourceKey` (source-labels.ts) files a `calendar` source with ref `git` under the key `git`,
  labelled "Pushed from Git" like the Calendar. Topics' Source filter offers it and matches on that key; Details show
  the same label. "From the calendar" now means the other linked topics (editorial, a person's, Ask the Blog, ML, Analytics). Nothing stored changes.
