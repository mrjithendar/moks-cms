## D-42 A Python service, `services/seo-agent`
CrewAI is Python-only, and the backend is Next.js/TypeScript, so the agent layer is a separate FastAPI service, as
the brief planned. It has one replica and a ClusterIP Service only. Service-to-service auth uses bearer tokens from
Secrets. Istio STRICT mTLS already encrypts the hop, but every pod here runs as the `default` service account, so mTLS
identity can't tell the site from other pods. Two tokens are used, one per direction, so a leak in one direction
doesn't give the other.
