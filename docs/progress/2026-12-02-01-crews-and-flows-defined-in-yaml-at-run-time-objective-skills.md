## Crews and flows defined in YAML, at run time: objective, skills, step answers, Content labels (2026-12-02, owner request)

- **What changed.** (1) A crew's **objective** (`crewai_crews.objective`) is now one line of every agent's system prompt:
  code crews get it from `GET /internal/seo-agent/crew-configs` (one row per crew with an active version or an
  objective), spec crews inside the spec `GET /custom-crews` serves; test runs keep it. (2) **Skills reach spec crews**:
  a spec crew runs as `custom_<key>` but its skills are matched on `<key>.<agent>` / `<key>.*`; the web app accepts such
  references when the spec crew exists (also on import) and lists spec crews on the Skills page. (3) A step flow's
  **crew steps keep the crew's whole answer** (`answer` in the step detail, redacted, at most 60,000 characters, while
  step inputs and outputs are kept), shown under Steps in detail on the run page, so a flow that ends in a report shows
  its result. (4) The six `news_*` code flows' default labels are **Content …** (Content draft, Content ingest, Content
  image, Content model training, Content style review, Content playground); table and flow names stay (D-99).
- **Files.** Agent: `app/crews/common.py` (`AgentDef.objective`, `objective_line`, `build_agents(skills_crew=…)`),
  `app/crews/config.py` (crew-config rows with objectives, `Effective.objective`), `app/crews/custom.py`
  (`CustomCrewSpec.objective`, empty left out of a dump, skills by key, `materialize` keeps it), `app/flows/crew_test.py`,
  `app/flows/custom.py` (`answer`), `app/flows/base.py`, `app/run_history.py` (`MAX_ANSWER`), `app/flows/__init__.py`
  (labels); `tests/test_spec_crew_runtime.py` (new), `tests/test_console.py`, `tests/test_flow_engine.py`. Web app:
  `src/lib/crewai/crews.ts`, `src/lib/crewai/catalog.ts` (`splitObjective`, `servedSpecs`), `src/lib/seo-agent/skills.ts`
  (`isSpecAgentRef`, `specCrewAgents`, `checkSpecAgents`), `src/lib/crewai/bundle/import.ts`, the Skills page,
  `src/components/crewai/StepInspector.tsx`, `src/components/crewai/CatalogDetails.tsx`, `src/lib/crewai/flows.ts`,
  `src/lib/seo-intel/settings-meta.ts`, `src/lib/user-guide.ts`; tests `agent-skills`, `crewai-console-config`,
  `crewai-catalog-ui`, fixture `config-catalogue.json` (labels). Docs: `docs/seo/CREWS.md` (Crew objective, Skills),
  `docs/seo/FLOWS.md` (Step detail).
- **Not covered.** The visual crew's agents still cannot be given skills (`CREW_AGENTS` lacks them; adding them needs a
  default skill per agent, which the tests require). This site's own flow labels come from crewconfig, not from these
  defaults.
