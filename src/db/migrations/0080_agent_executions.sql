-- D-183 (docs/seo/DECISIONS.md): one row per execution of a Phase 3 agent (seo-agent/app/agents, run_agent): the
-- durable history behind AI & automation → Agents. Written by the SEO agent at the end of every execution, completed or
-- not (seo-agent/app/agents/executions.py), never updated; read by the web app (src/lib/editorial/agents.ts).
--   execution_id   run_agent's own id (one per agent execution; a flow run can hold several)
--   run_id         the flow run it ran in (seo_flow_runs.run_id), null outside a flow run
--   agent_ref      "<crew>.<agent>", e.g. editorial_intelligence.researcher
--   status         completed | failed | budget (LiteLLM refused a call over a budget)
--   error_code     run_agent's error codes (timeout, rate_limited, invalid_output, ...), null when completed
--   model_alias    the LiteLLM alias asked for; models: what LiteLLM answered with
--   cost_usd       as LiteLLM reported it (0 when it reported none)
--   skills         "name@version" of the skills the agent got; tool_calls: tool names in call order
-- Like runs and steps, rows are kept (no retention): an execution row is small and holds no prompt or output text.
-- Rollback: src/db/rollback/0080_agent_executions.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_agent_executions" (
  "execution_id" uuid PRIMARY KEY,
  "run_id" uuid,
  "crew" text NOT NULL,
  "agent" text NOT NULL,
  "agent_ref" text NOT NULL,
  "prompt_version" text NOT NULL DEFAULT '',
  "mode" text NOT NULL DEFAULT 'crew',
  "status" text NOT NULL CHECK ("status" IN ('completed', 'failed', 'budget')),
  "error_code" text,
  "error_message" text,
  "attempts" integer NOT NULL DEFAULT 1,
  "model_alias" text NOT NULL DEFAULT '',
  "models" text[] NOT NULL DEFAULT '{}'::text[],
  "llm_calls" integer NOT NULL DEFAULT 0,
  "input_tokens" integer NOT NULL DEFAULT 0,
  "output_tokens" integer NOT NULL DEFAULT 0,
  "cache_read_tokens" integer NOT NULL DEFAULT 0,
  "cache_write_tokens" integer NOT NULL DEFAULT 0,
  "total_tokens" integer NOT NULL DEFAULT 0,
  "cost_usd" double precision NOT NULL DEFAULT 0,
  "tool_calls" text[] NOT NULL DEFAULT '{}'::text[],
  "skills" text[] NOT NULL DEFAULT '{}'::text[],
  "trace_id" text,
  "started_at" timestamp with time zone NOT NULL,
  "finished_at" timestamp with time zone NOT NULL,
  "duration_ms" integer NOT NULL DEFAULT 0
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_agent_executions_agent_started" ON "seo_agent_executions" ("agent_ref", "started_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_agent_executions_run" ON "seo_agent_executions" ("run_id") WHERE "run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_agent_executions_failed" ON "seo_agent_executions" ("started_at" DESC) WHERE "status" <> 'completed';
