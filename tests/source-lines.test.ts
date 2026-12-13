import { describe, expect, it } from "vitest";
import { sourcesToText, textToSources } from "@/lib/source-lines";

describe("editor source lines", () => {
  it("keeps a title that contains | whole and finds the URL after it", () => {
    const s = [
      { title: "What is Terraform | Terraform | HashiCorp Developer", url: "https://developer.hashicorp.com/terraform/intro", publisher: "HashiCorp" },
      { title: "Releases | Kubernetes", url: "https://kubernetes.io/releases/", publisher: "" },
    ];
    expect(textToSources(sourcesToText(s))).toEqual(s);
  });

  it("reads plain lines and an optional publisher, and skips a line without a title", () => {
    expect(textToSources("Docs | https://example.com/a\nGuide | https://example.com/b | Example\n\n | https://nope.example")).toEqual([
      { title: "Docs", url: "https://example.com/a", publisher: "" },
      { title: "Guide", url: "https://example.com/b", publisher: "Example" },
    ]);
  });

  it("does not take a title part that starts with / for the URL", () => {
    expect(textToSources("Pipe to /dev/null | safely | https://example.com/c")).toEqual([{ title: "Pipe to /dev/null | safely", url: "https://example.com/c", publisher: "" }]);
  });

  it("leaves a line without any URL as before, so the form still reports it", () => {
    expect(textToSources("Title | not a url | Pub")).toEqual([{ title: "Title", url: "not a url", publisher: "Pub" }]);
  });
});
