import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { redactText, scanText } from "@/lib/lab-experiments/media/safety";

/**
 * KAN-188 (review finding 5): the credential shapes in seo-agent/tests/fixtures/secret_samples.json, which
 * seo-agent's tests/test_secret_samples.py checks against the run-log and lab output redaction, are also caught by the
 * Lab media safety check (terminal captures and the publish bundle's secret gate). Every secret there is synthetic and
 * stored in pieces.
 */
type Sample = { name: string; before: string; secret: string[]; after?: string };
const fixture = JSON.parse(
  readFileSync(path.resolve(__dirname, "../seo-agent/tests/fixtures/secret_samples.json"), "utf8"),
) as { redacted: Sample[]; kept: string[] };

describe("Lab media safety and the shared secret samples", () => {
  it.each(fixture.redacted.map((s) => [s.name, s] as const))("redacts %s", (_name, sample) => {
    const secret = sample.secret.join("");
    const text = `line one\n${sample.before}${secret}${sample.after ?? ""}\nline three`;
    expect(scanText(text).length).toBeGreaterThan(0);
    const red = redactText(text);
    expect(red.text).not.toContain(secret);
    expect(red.redactions).toBeGreaterThan(0);
    expect(red.text.startsWith("line one\n")).toBe(true);
  });

  it.each(fixture.kept)("leaves %s alone", (text) => {
    expect(scanText(text)).toEqual([]);
    expect(redactText(text)).toEqual({ text, redactions: 0 });
  });
});
