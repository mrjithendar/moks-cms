import { Card } from "@/components/admin/ui";
import { ApiButton } from "@/components/seo/ApiButton";
import { MlModelRows } from "@/components/seo/MlModelRows";
import { ModelOverride } from "@/components/seo/ModelOverride";
import { fmtWhen } from "@/components/seo/ui";
import { NEEDS_ML, type RagMlState } from "@/lib/rag/ml";

const where = (collection: string) => (collection === "*" ? "every collection" : collection);
const RUN_CONFIRM =
  "Train every moks-rag model now? rag-api's job starts within a minute and takes a few minutes. A model changes what searches do only if it beats its rule.";

/**
 * Settings → ML & retrieval, the moks-rag card (docs/RAG.md "Models"): what each model of the shared Hybrid RAG
 * service (moks-rag) uses now and why, its override per collection, the latest training runs and Run now. rag-api
 * decides; this card only reads it (GET /ml/models) and sends overrides and run requests through
 * /api/admin/rag/models/*.
 */
export function RagMlCard({ state }: { state: RagMlState }) {
  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-fg">moks-rag models</h2>
        <span className="text-sm text-fg-muted">the shared Hybrid RAG service</span>
      </div>
      {state.status === "off" && (
        <p className="mt-2 text-sm text-fg-muted">Hybrid RAG is not configured: save its bearer token in Settings → Editorial calendar → Hybrid RAG.</p>
      )}
      {state.status === "error" && (
        <p className="mt-2 text-sm text-fg-muted">
          rag-api did not answer: {state.error}. {state.forbidden ? NEEDS_ML : ""}
        </p>
      )}
      {state.status === "ok" && <RagMlBody data={state.data} />}
    </Card>
  );
}

function RagMlBody({ data }: { data: Extract<RagMlState, { status: "ok" }>["data"] }) {
  const runs = data.runs ?? [];
  return (
    <>
      <p className="mt-2 text-sm text-fg-muted">
        Each model takes over one step of a search only while it beats its rule on held-out data; rag-api trains them every Sunday and on Run now.
        {!data.database && " rag-api has no database: every model uses its rule."}
        {data.error && ` The registry could not be read: ${data.error}.`}
      </p>
      <MlModelRows
        rows={data.models.map((m) => ({
          key: `${m.kind}/${m.collection}`,
          title: (
            <>
              {m.title} <span className="text-xs font-normal text-fg-subtle">{where(m.collection)}</span>
            </>
          ),
          uses: (
            <>
              Uses <strong>{m.decision.label}</strong> · {m.decision.reason}
            </>
          ),
          control: (
            <ModelOverride
              kind={m.kind}
              name={`${m.title} (${where(m.collection)})`}
              value={m.decision.override}
              endpoint={`/api/admin/rag/models/${encodeURIComponent(m.kind)}`}
              collection={m.collection}
            />
          ),
        }))}
      />
      <div className="mt-4 border-t border-line pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-fg">Training runs</h3>
          <ApiButton url="/api/admin/rag/models/run" body={{}} label="Run training now" confirm={RUN_CONFIRM} />
        </div>
        {runs.length ? (
          <ul className="mt-2 space-y-1 text-sm text-fg-muted">
            {runs.slice(0, 5).map((r) => (
              <li key={r.id} className="break-words">
                #{r.id} <strong className="text-fg">{r.status}</strong> · {r.requested_by === "schedule" ? "weekly" : r.requested_by} ·{" "}
                {r.kinds.length ? r.kinds.join(", ") : "every model"} · {fmtWhen(r.finished_at ?? r.started_at ?? r.requested_at)}
                {r.error ? ` · ${r.error}` : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-fg-muted">No run recorded yet.</p>
        )}
      </div>
    </>
  );
}
