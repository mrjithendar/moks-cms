## D-76 One flow, one registry, one decision function
All five models are steps of `seo_ml_flow` and register versions in `seo_ml_models` through one `register()` (activation
rule, carried-over review, automatic fallback with a metric). The web app decides "model or rule" in one place
(`ml.ts mlDecision`: override, active, fresh within 14 days), and every consumer labels its output with that decision.
Outputs are written even for inactive models, so "force the model" works and the Models page can show them.
