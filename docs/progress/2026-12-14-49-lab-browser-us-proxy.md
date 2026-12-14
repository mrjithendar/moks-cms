## Lab browser: every website through a US proxy (D-277, KAN-114, 2026-12-14)

- `server.js`: `LAB_BROWSER_PROXY_SERVER/_USERNAME/_PASSWORD` force a proxy on every context (client's own ignored);
  `LAB_BROWSER_PROXY_BYPASS` keeps cluster names direct; `LAB_BROWSER_PROXY_REQUIRED=true` refuses contexts without one.
- New `smoke-proxy.js` + workflow step (fake proxy on loopback; required mode refuses). Ran locally with Chromium
  1.65.1: all checks OK, plain smoke unchanged.
- Writer note: sites see a US visitor.
- Next: k8s-deployments `lab-us-proxy` (Oracle Always Free VM + Squid, Secret `lab-browser-proxy`), jithendar.com
  pins the new digest and reads the Secret.
