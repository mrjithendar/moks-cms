## D-116 An optional prompt review before every crew (owner request 2026-11-29)

- **What.** One model call before a crew starts adds notes to its tasks (`seo-agent/app/crews/prompt_review.py`,
  CREWS.md "Prompt review before a crew"). Asked for "using OpenAI API": the agent names a LiteLLM alias and the owner
  points it at an OpenAI model. No OpenAI SDK or key in moks-cms (D-110 stands).
- **Where.** In `run_crew`, which every crew goes through, not as a step in each flow: one place, and a flow without a
  crew has no prompt to review.
- **Notes, not a rewrite.** A task holds its data blocks, the output contract the code parses and the guardrails. A
  rewrite could drop them, or turn untrusted text into instructions.
- **Off by default.** No alias is chosen for the owner, and no model is created (owner's rules).
- **Fails open**, except for a budget refusal.
- **Also fixed.** `custom_flow` never added a crew step's tokens and cost to its run: the run showed 0 while
  `seo_llm_usage` had the calls. Runs made before this keep their zeros.
