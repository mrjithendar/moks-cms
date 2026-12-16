import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowsOf } from "@/db/rows";
import { AGENT_HEALTH_KEY, agentDownAlertTick, agentDownMessage, lastAgentHealth } from "@/lib/seo-agent/agent-down-alert";
import { freshDb } from "./db-helpers";

type Db = Awaited<ReturnType<typeof freshDb>>;
type Mode = "auto" | "forced on" | "forced off";

const up = (mode: Mode = "auto") => async () => ({ enabled: true, mode, reason: "On: discovered at http://seo-agent:8000, version 4.2." });
const down = (mode: Mode = "auto") => async () => ({ enabled: false, mode, reason: "Disabled: no SEO agent found (tried http://seo-agent:8000)." });

/** Let the next round be claimed, as if 55 seconds had passed. */
const nextRound = async (db: Db) => db.execute(sql`update setting set updated_at = now() - interval '2 minutes' where key = ${AGENT_HEALTH_KEY}`);

function recorder(ok = true) {
  const sent: { subject: string; text: string }[] = [];
  return { sent, send: async (subject: string, text: string) => (sent.push({ subject, text }), ok) };
}

const at = (min: number) => new Date(Date.UTC(2026, 11, 16, 2, 0) + min * 60_000);

/** Run rounds at the given minutes with the given status. */
async function rounds(db: Db, plan: [number, () => Promise<{ enabled: boolean; mode: Mode; reason: string }>][], send: (s: string, t: string) => Promise<boolean>) {
  const out = [];
  for (const [min, status] of plan) {
    await nextRound(db);
    out.push(await agentDownAlertTick(at(min), { db, status, send }));
  }
  return out;
}

describe("agentDownMessage", () => {
  it("says what stops on the legacy path and where to check", () => {
    const m = agentDownMessage("down", { since: at(0).toISOString(), reason: "Disabled: no SEO agent found." }, at(12), "https://example.test");
    expect(m.subject).toContain("12 minutes");
    expect(m.text).toContain("calendar drafts due now are not started");
    expect(m.text).toContain("published by the web worker");
    expect(m.text).toContain("https://example.test/admin/");
    expect(m.text).toContain("Disabled: no SEO agent found.");
  });
});

describe("agentDownAlertTick", () => {
  it("emails once when the agent stays down 10 minutes after having been up, and once when it is back", async () => {
    const db = await freshDb();
    const r = recorder();
    const out = await rounds(db, [[0, up()], [1, down()], [5, down()], [11, down()], [12, down()], [20, down()], [21, up()], [22, up()]], r.send);
    expect(out.map((o) => o?.sent ?? null)).toEqual([null, null, null, "down", null, null, "back", null]);
    expect(r.sent.map((s) => s.subject)).toEqual([expect.stringContaining("not answering for 10 minutes"), "SEO agent answering again"]);
  });

  it("sends nothing for a short gap (a rollout)", async () => {
    const db = await freshDb();
    const r = recorder();
    await rounds(db, [[0, up()], [1, down()], [4, down()], [6, up()], [30, up()]], r.send);
    expect(r.sent).toEqual([]);
  });

  it("sends nothing on a deployment that has never found the agent", async () => {
    const db = await freshDb();
    const r = recorder();
    await rounds(db, [[0, down()], [30, down()], [90, down()]], r.send);
    expect(r.sent).toEqual([]);
  });

  it("sends nothing while SEO_ORCHESTRATOR forces the path", async () => {
    const db = await freshDb();
    const r = recorder();
    await rounds(db, [[0, up()], [1, down("forced off")], [30, down("forced off")], [31, up("forced on")], [60, up("forced on")]], r.send);
    expect(r.sent).toEqual([]);
  });

  it("tries a failed email again on the next round", async () => {
    const db = await freshDb();
    const failing = recorder(false);
    await rounds(db, [[0, up()], [1, down()], [12, down()]], failing.send);
    expect(failing.sent).toHaveLength(1);
    expect((await lastAgentHealth(db))?.downSent).toBe(false);
    const ok = recorder();
    const [o] = await rounds(db, [[13, down()]], ok.send);
    expect(o?.sent).toBe("down");
    expect((await lastAgentHealth(db))?.downSent).toBe(true);
  });

  it("checks once per round across replicas", async () => {
    const db = await freshDb();
    const r = recorder();
    expect(await agentDownAlertTick(at(0), { db, status: up(), send: r.send })).toEqual({ up: true, sent: null });
    expect(await agentDownAlertTick(at(0), { db, status: up(), send: r.send })).toBeNull();
  });

  it("keeps the state, without the agent's token, in its setting row for the metrics", async () => {
    const db = await freshDb();
    await rounds(db, [[0, up()], [3, down()]], recorder().send);
    const s = await lastAgentHealth(db);
    expect(s).toMatchObject({ up: false, mode: "auto", seenUp: true, downSent: false, since: at(3).toISOString(), checkedAt: at(3).toISOString() });
    const raw = rowsOf<{ value: unknown }>(await db.execute(sql`select value from setting where key = ${AGENT_HEALTH_KEY}`))[0]?.value;
    expect(JSON.stringify(raw)).not.toMatch(/token|bearer/i);
  });

  it("changes nothing when the status cannot be read", async () => {
    const db = await freshDb();
    const r = recorder();
    const out = await agentDownAlertTick(at(0), {
      db,
      status: async () => {
        throw new Error("boom");
      },
      send: r.send,
    });
    expect(out).toBeNull();
    expect(r.sent).toEqual([]);
  });
});
