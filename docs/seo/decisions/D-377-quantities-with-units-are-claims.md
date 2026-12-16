## D-377 Quantities with units are claims, checked by value (KAN-164, 2026-12-16)

- **Why.** Enterprise hardening requirement 02 (Jira KAN-164, epic KAN-158). The claim extractor (D-355) took a figure
  as a claim only with a %, a currency sign, a comma-grouped number or an operational word, so "The database requires
  8 GB of memory", "The system retains backups for 7 days" and "The server timeout is 30 seconds" were no claim at all
  and passed unchecked. Figures were compared as strings, so "8192 MB" never matched "8 GB", and in the research check
  a one-digit figure was not a number, so a passage saying 16 GB supported a claim of 8 GB. Reproduced on master
  (0284f80, regression tests 3 to 5: `extractClaims` returned nothing).
- **What changed.**
  1. *One quantity reader on both sides.* `src/lib/editorial/quality/quantities.ts` and `seo-agent/app/quantities.py`
     read a number with its unit (memory and storage in B, KB, MB, GB, TB, PB and KiB/Ki to PiB/Pi; durations from ns
     to weeks, with compounds such as "2h30m" and "1 hour and 15 minutes"; months and years; CPU cores, vCPU and
     millicores; requests, queries, transactions or operations per second or minute; MB/s and Gbps; ports; percent and
     percentage points; $, €, £, ₹ amounts with k, m, bn, million or billion; replicas, nodes, pods, instances, shards,
     partitions, brokers, retries, attempts, connections) and convert it to an exact base value with rational
     arithmetic (BigInt, `fractions.Fraction`), never floats. Each carries a dimension (memory, storage, cpu, duration,
     retention, rate, port, count, percentage, currency) taken from the unit and the words around it.
  2. *Comparison.* Two quantities are equal, different, incomparable (seconds and megabytes, percent and percentage
     points, days and months, two currencies) or ambiguous. GB, MB and the other SI byte units are read both ways
     (decimal and binary), since articles use them for both; 8 GB equals 8192 MB and 8000 MB. Against an IEC unit
     (8 GiB) a match only in the binary reading is ambiguous: a person decides.
  3. *Claims.* A sentence that states a quantity is a claim of the new kind `quantity` (with `number` where the old
     pattern also fires). An instruction that only sets a value ("Set the limit to 512Mi", "Then run 3 replicas") is not
     a claim. Evidence supports it when every quantity has an equal value in the same item and the other words match.
     When an item states the same subject (60% of the claim's words without its quantities) with a different value of
     the same kind, the claim is *contradicted* at medium confidence (method `quantity_compare`; the reason names both
     values, for example "A retrieved source excerpt states 16 GB; the article says 8 GB.") and blocks a crew draft until fixed or accepted. An
     SI-against-IEC near match gives *Requires human review* (method `quantity_unit`). Polarity (D-376) is checked
     first. The figures-only percent contradiction of D-355 now reads as a quantity contradiction at medium confidence.
     The claim evidence check's details count claims by kind.
  4. *Writer and research.* `writing_issues` flags a quantity in a factual sentence that the facts and lab recordings
     do not state by value (a converted unit counts). `research_evidence.missing_figures` checks a claim's quantities by
     value and its other numbers and versions as before, so 16 GB no longer supports 8 GB and 0.5 minutes supports
     30 seconds; unit words do not count against a passage's word match; a size such as "1.5 GiB" is not read as a
     version.
  5. *Shared cases.* `seo-agent/tests/fixtures/quantities.json` (83 extraction and comparison cases) and the new
     `quantity` column of `claim_patterns.json` are read by `tests/quality-claims.test.ts` and the seo-agent tests.
- **Not changed.** No migration (`seo_quality_claims.kinds` is a text array), no new service, queue, model call or
  LiteLLM change. Versions keep their own check (D-355). Production settings are untouched.
- **Follow-up (same day).** The read-only quality baseline over the site repository (136 revisions) found HTTP status
  codes written as plurals ("returned 520s and 502s", "gets 429s") read as seconds. A whole number that is an HTTP
  status code with "s" written straight after it is no longer a duration, unless it follows "=" or ":"
  ("--timeout=300s"); 300 is left out of the codes because "300s" is more often a timeout.
- **Follow-up: a figure must be of the same thing (2026-12-16, after an independent review).** Matching numbers alone
  supported claims: "The database requires 8 GB of memory" was *Supported* at high confidence by "8 GB of storage", by
  "16 GB of memory and 8 GB of storage", and "The server timeout is 30 seconds" by "the server timeout is 60 seconds
  and the client timeout is 30 seconds". Each quantity now carries what it is a figure of, read from its own part of
  the sentence (cut at commas, semicolons, "and", "but", "while", then "or", "than", "to", brackets): the resource
  (memory, storage, CPU, network), client or server, source or destination, ingress or egress, request or limit, read,
  write, upload or download, environment (production, staging, development), minimum or maximum, average, median, peak
  or percentile, the period (per second to per year), the software version, old against new value ("previously",
  "from 30 to 60 seconds"), and the subject's own words (the database, the web tier, the API pod). A figure supports a
  claim only when none of these differ. The same value of something else gives *Unsupported* (crew draft, medium) or
  *Requires human review* (person-written, low), method `quantity_context`; another value of the same thing gives
  *Contradicted* (`quantity_compare`); a source that gives the figure for two things the claim does not tell apart
  (client and server, production and staging) gives *Requires human review* (`quantity_context`). The old low-
  confidence "states this with other figures" reading is not used for claims whose figures all carry units, so a
  memory figure no longer contradicts a CPU claim. On the research side, `check_support` now returns *contradicted*
  with the two figures (`quantityConflict` in the research record) instead of *partial*. The same reading is in both
  languages and checked by the `associate` cases of `seo-agent/tests/fixtures/quantities.json` (30 cases); the quality
  regression dataset has 22 more numerical cases (numerical-16 to numerical-37), including the three reported cases
  word for word. Not read: who the subject is when only a pronoun names it, figures stated in words, two different
  subjects written with the same words.
- **Second follow-up: entity, role, metric, scope and time (2026-12-16, second review).** Four claims were still
  *Supported* at high confidence by an equal figure of something else: "The API uses 8 GB of memory" by the worker's
  8 GB, "The primary database needs 8 GB of memory" by the replica's, "The API latency decreased by 20%" by the error
  rate's 20%, and "The server timeout is 30 seconds" by "was 30 seconds before the update ... is now 60 seconds". The
  same association (no parallel matcher) now also reads the component (API, worker, a vague "service"), the role
  (primary or replica), the metric (latency, error rate, throughput, availability) and the scope (per node or
  cluster-wide); "before" and "after" an update, upgrade or migration as old and new values; a figure in the past tense
  as the old value when the same or next sentence gives the current one; the products and other names a part states
  (two different names are a mismatch), and the nouns after "the", "each" or "our" (two different ones need a person).
  A newer major version of the same product (PostgreSQL 15 against 16) gives *Outdated*. Python accepts an equal
  figure under a paraphrase only when it is tied to the claim's own words (a shared subject word, name, noun or facet),
  so it agrees with TypeScript. Two guards keep D11 (KAN-175): when the evidence ties the claim figure's own words to
  another value it gives for another figure, it is the same figures in another arrangement and goes to a person; a
  sentence that names its subject only through the one before or after it ("It is now 5 minutes.") is read with them
  in TypeScript, as Python already did. Tests: the four cases word for word and the listed variations in
  `tests/quality-claims.test.ts` and `seo-agent/tests/test_quantities.py`.
- **Known limits.** English only. The association reads words, not grammar: a sentence that names several things for one figure may need review. "Ports 80 and 443" reads the first port only; Mb/Gb (bits) are not read as sizes;
  days are not compared with months; an instruction sentence that sets a value is not checked; a quantity stated with
  words ("eight gigabytes") is not read.
- **Rollback.** Revert the pull request. Stored claims keep the kind `quantity`, which older code shows as an unknown
  kind label; no data needs changing.
