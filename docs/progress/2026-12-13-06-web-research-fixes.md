## Web research fixes: redirect links, Bing, hosts, minimum in the prompt (D-193, 2026-12-13, KAN-13)

- After D-191 went live, runs 2604a410 (AWS Organizations OTP) and 36f6dae0 still stopped at 1 of 2 sources. DataForSEO's
  Google items were all `google.com/goto` redirect links (checked on the live API: regular and advanced); D-191's
  one-site-per-domain count merged docs.aws.amazon.com with aws.amazon.com; the researcher cited only one source per fact.
- Files: `src/lib/editorial/web-research.ts` (resolveRedirectLink, Bing fallback, officialFromBoth),
  `research-briefs.ts` (hosts count), agent `app/flows/content_research.py` (source_minimum, minimum_rule). Docs:
  D-193, `docs/seo/EDITORIAL_AUTOMATION.md`. No migration, no new setting.
- Tests: `tests/editorial-web-research.test.ts` (11), research + topic flow tests (44) pass; agent
  `tests/test_web_research.py` (6), research drafting pass. tsc, eslint, ruff, mypy clean.
- After release: generate the two items again (AWS Organizations Invitations, Vendor-Neutral AI Coding Harness) and
  the GPT-6.3 Astra one.
