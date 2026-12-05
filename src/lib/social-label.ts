/**
 * A profile link's display name: the service's own spelling (GitHub, LinkedIn, X), not one derived from the host
 * name ("Github", "Linkedin", "X" from "x.com"). Hosts not listed fall back to the bare host ("dev.to", "example.org").
 */
const KNOWN: Record<string, string> = {
  "github.com": "GitHub",
  "gitlab.com": "GitLab",
  "linkedin.com": "LinkedIn",
  "x.com": "X",
  "twitter.com": "X",
  "bsky.app": "Bluesky",
  "mastodon.social": "Mastodon",
  "youtube.com": "YouTube",
  "medium.com": "Medium",
  "dev.to": "DEV",
  "stackoverflow.com": "Stack Overflow",
  "hashnode.com": "Hashnode",
  "substack.com": "Substack",
};

export function socialLabel(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return url;
  }
  // The host itself, or a subdomain of a known service (name.substack.com), keeps the service's name.
  const known = KNOWN[host] ?? Object.entries(KNOWN).find(([k]) => host.endsWith(`.${k}`))?.[1];
  return known ?? host;
}
