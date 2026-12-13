## D-60 The admin MCP authorization server is a minimal one inside the site
Better Auth 1.7.18 here has no OAuth-provider/MCP plugin; it moved to `@better-auth/oauth-provider`, whose matching
versions (1.7.16–1.7.19) are all under two weeks old, and which adds five tables, its own consent flow and JWT key
management. A heavyweight identity server (Keycloak, Authentik) would cost more memory than the agent itself on
Minikube. So the web app implements the minimum compliant set: RFC 8414 + RFC 9728 metadata, RFC 7591 registration (public
PKCE clients only), an admin-only consent page on the existing session, `authorization_code` + PKCE S256, rotating refresh
tokens with reuse detection, RFC 7009 revocation, RFC 8707 resource binding. Tokens are opaque and stored as SHA-256
hashes in the shared Postgres; the resource server verifies them with one lookup (and that the grant's user is still an
admin), so there are no signing keys and revocation is immediate. Trade-off: ~400 lines of security code to maintain
instead of a library; covered by 6 web tests and the end-to-end Inspector check. Revisit when the Better Auth plugin
matures (it would replace `src/lib/mcp-oauth` and the 0016 OAuth tables).
