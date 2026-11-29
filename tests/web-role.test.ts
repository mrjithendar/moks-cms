import { describe, expect, it } from "vitest";
import { runsBackgroundWork, servesReaders, webRole } from "@/lib/web-role";

describe("WEB_ROLE (D-114)", () => {
  it("does everything unless told otherwise", () => {
    expect(webRole({})).toBe("all");
    expect(webRole({ WEB_ROLE: " " })).toBe("all");
    expect(runsBackgroundWork("all") && servesReaders("all")).toBe(true);
  });

  it("splits pages from background work", () => {
    const web = webRole({ WEB_ROLE: "web" });
    const worker = webRole({ WEB_ROLE: "Worker" });
    expect([runsBackgroundWork(web), servesReaders(web)]).toEqual([false, true]);
    expect([runsBackgroundWork(worker), servesReaders(worker)]).toEqual([true, false]);
  });

  it("refuses a typo instead of running the background work beside readers", () => {
    expect(() => webRole({ WEB_ROLE: "wbe" })).toThrow(/WEB_ROLE is all, web, worker/);
  });
});
