## D-44 v2 code is called, not reimplemented: a callback API on its own port
Prompts, validators, the link planner, publish/verify/submit and the SSRF-safe fetcher are TypeScript. The agent
calls them through `/internal/seo-agent/*`, which is served by a separate listener in the web process (port 9465,
like the metrics port). It has a `jithendar-com-internal` Service that the VirtualService never routes, a
NetworkPolicy that admits only `seo-agent`, and a token compared in constant time. A contract test checks every client
call against the parsed route table. Agent documentation fetches go through the same SSRF-safe fetcher with a
documentation allowlist, so the agent itself needs internet egress only for the Anthropic API.
