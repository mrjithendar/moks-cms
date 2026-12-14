import { describe, expect, it } from "vitest";
import { fitTitle, personsCalendarTitle, personsTopic, suggestedTitle, TITLE_MAX, titleField, topicTitle } from "@/lib/editorial/titles";
import { createSchema, patchSchema } from "@/lib/seo-intel/calendar";

// D-280 (KAN-118): one title per topic; titles take the post's 110 characters and are never cut mid-word.
describe("titles (pure)", () => {
  const long = "Adding single sign-on to an internal tool with Keycloak: a local realm, an OIDC client and verifying the tokens yourself";

  it("refuses a title over 110 characters with how many were given, on every schema", () => {
    expect(titleField().safeParse("x".repeat(TITLE_MAX)).success).toBe(true);
    const r = titleField().safeParse(long);
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]!.message).toBe(`Titles can be at most 110 characters (you have ${long.length}).`);
    expect(createSchema.safeParse({ title: long }).error!.issues[0]!.message).toContain("at most 110 characters");
    expect(patchSchema.safeParse({ title: long }).error!.issues[0]!.message).toContain(`(you have ${long.length})`);
    expect(titleField().safeParse("abc").success).toBe(false);
  });

  it("fits a long title at a word, never mid-word, and leaves a short one alone", () => {
    expect(fitTitle("A short title")).toEqual({ title: "A short title", shortened: false });
    const f = fitTitle(long);
    expect(f.shortened).toBe(true);
    expect(f.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(long.startsWith(f.title)).toBe(true);
    expect(long[f.title.length]).toBe(" ");
    expect(fitTitle(`${"word ".repeat(21)}end, and more`).title.endsWith(",")).toBe(false);
  });

  it("shows a person's title as written and the validator's only as a suggestion; a discovered topic takes the improved title", () => {
    const person = { title: "Catching slow interactions before release", improvedTitle: "Measure INP in CI", signals: { manual: { by: "owner", at: "2026-12-14" } } };
    expect(personsTopic(person)).toBe(true);
    expect(topicTitle(person)).toBe("Catching slow interactions before release");
    expect(suggestedTitle(person, topicTitle(person))).toBe("Measure INP in CI");
    const edited = { ...person, signals: { edited: { by: "owner", at: "x", original: { title: "t", summary: "" } } } };
    expect(topicTitle(edited)).toBe(person.title);
    const found = { title: "found words", improvedTitle: "Improved words", signals: {} };
    expect(topicTitle(found)).toBe("Improved words");
    expect(suggestedTitle(found, "Improved words")).toBeNull();
  });

  it("knows a calendar item's title is a person's from its source, its brief or its topic", () => {
    expect(personsCalendarTitle({ source: "manual" }, null)).toBe(true);
    expect(personsCalendarTitle({ source: "discovery", titleFixed: true }, null)).toBe(true);
    expect(personsCalendarTitle({ source: "discovery" }, { edited: { by: "owner" } })).toBe(true);
    expect(personsCalendarTitle({ source: "discovery" }, {})).toBe(false);
    expect(personsCalendarTitle(null, null)).toBe(false);
  });
});
