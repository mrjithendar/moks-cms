## Evidence phrases for citation support in the retrieval evaluation, Phase 07 (2026-12-16)

**Before:** moks-rag's evaluation reports citation_support@k, but the question set it copies from
`seo-agent/app/data/rag_eval.yaml` had no `evidence` phrases, so the metric was never measured.

**After:** 30 answerable questions carry one short phrase each, copied word for word from the section that answers them,
across Kubernetes (Helm, KEDA, Istio, CloudNativePG, Valkey), AWS (EKS, NLB), Terraform, Python and shell, and AI
(the RoboShop AI gateway, FastMCP) articles. `tests/test_rag_eval_evidence.py` checks each phrase against the frozen
articles (`tests/fixtures/rag_corpus`) the way moks-rag compares them, so a phrase that is not in its article fails CI
instead of quietly lowering the metric.

Checked: all 30 phrases are in the frozen articles and in the jithendar.com repository's `content/blog`; the
Dependabot article's two phrases were also read in the live post (MCP `get_post`). The live collection is indexed from
the live posts, so a phrase whose article was reworded after 2026-11-16 shows as unsupported for that one question in
the run's per-question output. No metric is reported here: moks-rag measures it once its copy of the file is updated
and its weekly `rag-eval` job runs.

This service ignores the key (its loader reads only id, question, type, slugs, anchors and tags).
