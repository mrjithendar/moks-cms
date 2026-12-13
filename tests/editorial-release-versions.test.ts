/**
 * D-214 release_versions, the web app's side: each registry's API read and answered (latest, recent, the version asked
 * about and the page to cite), a version the registry does not have, invalid names refused, and only the four fixed
 * registry hosts ever reached. The registries are stubbed (the JSON shapes as they answered on 2026-12-13).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import type { FetchResult } from "@/lib/seo-intel/crawler";
import { RELEASE_HOSTS, releaseVersionsCallback, sortVersions, type JsonFetcher, type ReleaseAnswer } from "@/lib/editorial/release-versions";

function stub(pages: Record<string, unknown>) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const f: JsonFetcher = async (url, headers) => {
    asked.push({ url, headers });
    const page = pages[url];
    const res: FetchResult = { url, finalUrl: url, status: page === undefined ? 404 : 200, headers: {}, body: page === undefined ? "" : typeof page === "string" ? page : JSON.stringify(page), redirects: [], truncated: false };
    return res;
  };
  return { f, asked };
}

describe("releaseVersionsCallback", () => {
  it("a Terraform provider: the version exists, with its date, the latest and the registry page to cite", async () => {
    const { f, asked } = stub({
      "https://registry.terraform.io/v1/providers/hashicorp/aws": { version: "6.75.0", published_at: "2026-12-03T20:04:31Z", versions: ["6.0.0-beta1", "6.0.0", "6.69.1", "6.70.0", "6.75.0", "6.9.0"] },
      "https://registry.terraform.io/v1/providers/hashicorp/aws/6.69.1": { version: "6.69.1", published_at: "2026-10-01T10:00:00Z" },
    });
    const r = (await releaseVersionsCallback({ ecosystem: "terraform-provider", name: "HashiCorp/AWS", version: "v6.69.1" }, f)) as ReleaseAnswer;
    expect(r.requested).toEqual({ version: "6.69.1", exists: true, publishedAt: "2026-10-01T10:00:00Z" });
    expect(r.latest).toEqual({ version: "6.75.0", publishedAt: "2026-12-03T20:04:31Z" });
    expect(r.recent.map((x) => x.version)).toEqual(["6.75.0", "6.70.0", "6.69.1", "6.9.0", "6.0.0", "6.0.0-beta1"]);
    expect(r.sourceUrl).toBe("https://registry.terraform.io/providers/hashicorp/aws/6.69.1");
    expect(asked.every((a) => a.headers.Accept === "application/json")).toBe(true);
  });

  it("a provider version that was never released: exists false, and the page cited is the latest", async () => {
    const { f, asked } = stub({ "https://registry.terraform.io/v1/providers/hashicorp/aws": { version: "6.75.0", published_at: "2026-12-03T20:04:31Z", versions: ["6.75.0"] } });
    const r = (await releaseVersionsCallback({ ecosystem: "terraform-provider", name: "hashicorp/aws", version: "6.99.0" }, f)) as ReleaseAnswer;
    expect(r.requested).toEqual({ version: "6.99.0", exists: false, publishedAt: null });
    expect(r.sourceUrl).toBe("https://registry.terraform.io/providers/hashicorp/aws/6.75.0");
    expect(asked).toHaveLength(1); // no second request for a version the list does not have
  });

  it("a short provider version (6.70) names the releases it covers", async () => {
    const { f } = stub({ "https://registry.terraform.io/v1/providers/hashicorp/aws": { version: "6.75.0", versions: ["6.7.0", "6.70.0", "6.70.1", "6.75.0"] } });
    const r = (await releaseVersionsCallback({ ecosystem: "terraform-provider", name: "hashicorp/aws", version: "6.70" }, f)) as ReleaseAnswer;
    expect(r.requested).toEqual({ version: "6.70", exists: false, publishedAt: null, covers: ["6.70.1", "6.70.0"] });
  });

  it("a HashiCorp product: the latest stable release, not a pre-release, and the version's own page", async () => {
    const { f } = stub({
      "https://api.releases.hashicorp.com/v1/releases/terraform?limit=20": [
        { version: "1.18.0-alpha1", timestamp_created: "2026-12-10T00:00:00Z", is_prerelease: true },
        { version: "1.17.3", timestamp_created: "2026-12-02T13:43:53.934Z", is_prerelease: false },
      ],
      "https://api.releases.hashicorp.com/v1/releases/terraform/1.16.6": { version: "1.16.6", timestamp_created: "2026-09-01T00:00:00Z" },
    });
    const r = (await releaseVersionsCallback({ ecosystem: "hashicorp", name: "terraform", version: "1.16.6" }, f)) as ReleaseAnswer;
    expect(r.latest).toEqual({ version: "1.17.3", publishedAt: "2026-12-02T13:43:53.934Z" });
    expect(r.requested).toEqual({ version: "1.16.6", exists: true, publishedAt: "2026-09-01T00:00:00Z" });
    expect(r.sourceUrl).toBe("https://releases.hashicorp.com/terraform/1.16.6/");
  });

  it("PyPI: releases from the project's feed (no e-mail kept), the latest stable one, and a missing version", async () => {
    const feed = `<rss><channel><title>PyPI recent updates for crewai</title>
      <item><title>1.15.52.dev20261213</title><author>someone@example.com</author><pubDate>Sun, 13 Dec 2026 06:12:02 GMT</pubDate></item>
      <item><title>1.15.51</title><pubDate>Fri, 11 Dec 2026 09:00:00 GMT</pubDate></item></channel></rss>`;
    const { f } = stub({ "https://pypi.org/rss/project/crewai/releases.xml": feed });
    const r = (await releaseVersionsCallback({ ecosystem: "pypi", name: "crewai", version: "9.9.9" }, f)) as ReleaseAnswer;
    expect(r.latest).toEqual({ version: "1.15.51", publishedAt: "2026-12-11T09:00:00.000Z" });
    expect(r.recent[0]).toEqual({ version: "1.15.52.dev20261213", publishedAt: "2026-12-13T06:12:02.000Z" });
    expect(r.requested).toEqual({ version: "9.9.9", exists: false, publishedAt: null });
    expect(JSON.stringify(r)).not.toContain("@example.com");
  });

  it("PyPI with pre-releases only: no latest, and a note that says so", async () => {
    const { f } = stub({ "https://pypi.org/rss/project/x/releases.xml": "<rss><item><title>2.0.0rc1</title><pubDate>Fri, 11 Dec 2026 09:00:00 GMT</pubDate></item></rss>" });
    const r = (await releaseVersionsCallback({ ecosystem: "pypi", name: "x" }, f)) as ReleaseAnswer;
    expect(r.latest).toBeNull();
    expect(r.note).toMatch(/pre-releases only/);
  });

  it("npm: a scoped package's latest and one version, and the npmjs.com page to cite", async () => {
    const { f, asked } = stub({ "https://registry.npmjs.org/@types%2Fnode/latest": { version: "26.0.1" }, "https://registry.npmjs.org/@types%2Fnode/24.1.0": { version: "24.1.0" } });
    const r = (await releaseVersionsCallback({ ecosystem: "npm", name: "@types/node", version: "24.1.0" }, f)) as ReleaseAnswer;
    expect(r.latest?.version).toBe("26.0.1");
    expect(r.requested).toEqual({ version: "24.1.0", exists: true, publishedAt: null });
    expect(r.sourceUrl).toBe("https://www.npmjs.com/package/@types/node/v/24.1.0");
    expect(asked.map((a) => new URL(a.url).hostname).every((h) => (RELEASE_HOSTS as readonly string[]).includes(h))).toBe(true);
  });

  it("a package the registry does not have is an answer with its reason, not an exception", async () => {
    const { f } = stub({});
    expect(await releaseVersionsCallback({ ecosystem: "npm", name: "no-such-package-x" }, f)).toEqual({ ecosystem: "npm", name: "no-such-package-x", status: 404, error: "no-such-package-x is not in the npm registry." });
  });

  it("a registry failure keeps its status, so the agent can retry a timeout", async () => {
    const f: JsonFetcher = async (url) => ({ url, finalUrl: url, status: 0, headers: {}, body: "", redirects: [], truncated: false, error: "Request failed: timeout" });
    expect(await releaseVersionsCallback({ ecosystem: "hashicorp", name: "vault" }, f)).toMatchObject({ status: 0, error: "Request failed: timeout" });
  });

  it("refuses names and versions that could leave the registry path", async () => {
    const { f, asked } = stub({});
    for (const b of [
      { ecosystem: "terraform-provider", name: "aws" },
      { ecosystem: "terraform-provider", name: "hashicorp/aws/../x" },
      { ecosystem: "pypi", name: "a/b" },
      { ecosystem: "npm", name: "x", version: "1.0/../../y" },
      { ecosystem: "maven", name: "x" },
    ]) {
      await expect(releaseVersionsCallback(b, f)).rejects.toMatchObject({ status: 400 });
    }
    expect(asked).toHaveLength(0);
  });
});

describe("sortVersions", () => {
  it("orders by number, newest first, a release before its pre-release", () => {
    expect(sortVersions(["1.9.0", "1.10.0", "1.10.0-rc1", "1.10.0-beta2", "0.9.9", "1.10.0"])).toEqual(["1.10.0", "1.10.0-rc1", "1.10.0-beta2", "1.9.0", "0.9.9"]);
  });
});
