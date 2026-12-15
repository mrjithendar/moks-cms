## D-327 Lab expected-output similarity 0.9 and lab log text capped at 500 characters (owner, 2026-12-15)

- **Why.** Two numbers the owner left open: the similarity at which a block's output still matches its expected output
  (D-290, KAN-125; also the weekly re-verify's golden output drift, D-299, KAN-134), and whether the lab's plain-English
  `msg` / `purpose` go to Loki as free text (KAN-136).
- **What.** `SEO_LAB_EXPECT_SIMILARITY: "0.9"` in the site's ConfigMap `seo-agent-config` (jithendar.com
  `kubernetes/seo-agent-40-seo-agent.yaml`, beside the other `SEO_LAB_*` settings); the code keeps no default. Lab log
  lines keep `msg` and `purpose` as free text, at most 500 characters each (`LOG_TEXT_MAX` in
  `seo-agent/app/execution/lab.py`, used by the agent's `_ev` and the lab pod's `RunLog.emit`); a cut text ends in `…`.
- **Jira.** KAN-140, KAN-136.
