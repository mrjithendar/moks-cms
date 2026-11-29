import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { dataBlock, redact } = await import("@/lib/seo-intel/llm");

// The same cases as seo-agent/tests/test_crew_calls.py: both sides must leave technical text as written.
describe("redaction of text sent to a model", () => {
  it.each(["uses: actions/checkout@v4.2.2", "go install golang.org/x/vuln/cmd/govulncheck@v1.1.3", "git@github.com:org/repo.git", "ssh deploy@10.0.0.5", "systemctl status getty@tty1.service", "email: you@example.com", "admin@kubernetes.example"])("keeps %s", (text) => {
    expect(redact(text)).toBe(text);
  });

  it("still removes addresses and secrets, without joining lines", () => {
    expect(redact("write to jane.doe@corp.co.uk.")).toBe("write to [email].");
    expect(redact("Contact bob@corp.io: today")).toBe("Contact [email]: today");
    expect(redact("key sk-abcdefghijklmnop")).toBe("key [redacted]");
    expect(dataBlock("b", { yaml: "acme:\n  email: ops@corp.io\n  server: https://acme.invalid" })).toContain("email: [email]\\n  server:");
  });
});
