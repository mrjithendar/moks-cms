/**
 * The Lab cost ledger (KAN-219, D-424). Pure: no database, no clock, no network.
 *
 * Three kinds of amount are kept apart and never added together:
 * - forecast: what an admin was told before approving (lab_cost_forecast); never part of a cost actually incurred.
 * - accrued_estimate: what was priced while the work ran: each LiteLLM call as LiteLLM priced it (seo_llm_usage,
 *   deduplicated by request id) and each Phase 31 billing line (lab_cloud_charge, already stored once per line id).
 * - settled: what an invoice charged (lab_cost_invoice_line), with the invoice's currency and price date.
 *
 * Every charge has a key (llm:<request id>, cloud:<billing line id>, or invoice:<invoice>:<line> for an invoice line
 * that settles nothing accrued). Reconciliation, per key: invoice lines are counted once each (invoice id + line id);
 * several delayed partial lines for one key add up; until one of them is final the charge stays an estimate worth the
 * larger of the estimate and what has been invoiced so far (the Phase 31 rule, D-415); once one is final the invoiced
 * sum replaces the estimate. So a key is counted exactly once, whichever lines arrive, in whatever order, how often.
 * An unknown price (tokens but no cost from LiteLLM, the D-394 / reports convention) stays unknown: never 0.
 */

export const SOURCES = ["llm", "cloud", "cleanup", "other"] as const;
export type Source = (typeof SOURCES)[number];
export type Kind = "forecast" | "accrued_estimate" | "settled";

export type Attribution = { runId: string | null; experimentId: string | null; articleId: string | null };

export type AccruedLine = Attribution & {
  key: string;
  source: Source;
  /** null: the price is unknown (never read as 0). */
  amount: number | null;
  currency: string;
  /** The day the price applies to (YYYY-MM-DD, UTC). */
  priceDate: string | null;
  note?: string;
};

export type SettledLine = Attribution & {
  invoiceId: string;
  lineId: string;
  settlesKey: string | null;
  source: Source;
  amount: number;
  currency: string;
  priceDate: string;
  final: boolean;
};

export type ChargeStatus = "accrued" | "partially_settled" | "settled" | "unknown";

export type Charge = Attribution & {
  key: string;
  source: Source;
  status: ChargeStatus;
  /** accrued_estimate until a final invoice line settles it. */
  kind: Exclude<Kind, "forecast">;
  /** null when unknown. */
  amount: number | null;
  currency: string | null;
  priceDate: string | null;
  accrued: number | null;
  settledSoFar: number;
  invoiceLines: string[];
  note: string | null;
};

export type UsageRow = { id: string; requestId: string | null; runId: string | null; model: string; at: string; costUsd: number; tokens: number };

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const day = (iso: string) => new Date(iso).toISOString().slice(0, 10);

/**
 * LiteLLM usage rows to accrued lines, one per request id (a booking repeated by a retry counts once: the earliest row
 * with a known price wins, else the earliest). A row with tokens and no cost is an unknown price, never 0.
 */
export function llmLines(rows: UsageRow[], attribute: (runId: string | null) => Attribution): { lines: AccruedLine[]; duplicates: number } {
  const byKey = new Map<string, UsageRow[]>();
  for (const r of [...rows].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))) {
    const key = r.requestId ? `llm:${r.requestId}` : `llm-row:${r.id}`;
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  let duplicates = 0;
  const lines: AccruedLine[] = [];
  for (const [key, group] of byKey) {
    duplicates += group.length - 1;
    const pick = group.find((g) => g.costUsd > 0) ?? group[0]!;
    const unknown = !(pick.costUsd > 0) && pick.tokens > 0;
    lines.push({
      key,
      source: "llm",
      ...attribute(pick.runId),
      amount: unknown ? null : round6(Math.max(0, pick.costUsd)),
      currency: "USD",
      priceDate: day(pick.at),
      note: unknown ? `LiteLLM reported no price for ${pick.model}: unknown, not zero.` : undefined,
    });
  }
  return { lines, duplicates };
}

/** Reconcile accrued lines with invoice lines: one charge per key, nothing counted twice. */
export function reconcile(accrued: AccruedLine[], settled: SettledLine[]): { charges: Charge[]; duplicates: { accrued: number; settled: number } } {
  const acc = new Map<string, AccruedLine>();
  let dupA = 0;
  for (const a of accrued) {
    if (acc.has(a.key)) dupA += 1;
    else acc.set(a.key, a);
  }
  const seen = new Set<string>();
  const byKey = new Map<string, SettledLine[]>();
  let dupS = 0;
  for (const s of settled) {
    const id = `${s.invoiceId}\u0000${s.lineId}`;
    if (seen.has(id)) {
      dupS += 1;
      continue;
    }
    seen.add(id);
    const key = s.settlesKey ?? `invoice:${s.invoiceId}:${s.lineId}`;
    byKey.set(key, [...(byKey.get(key) ?? []), s]);
  }
  const keys = [...new Set([...acc.keys(), ...byKey.keys()])].sort();
  const charges = keys.map((key): Charge => {
    const a = acc.get(key) ?? null;
    const lines = byKey.get(key) ?? [];
    const first = lines[0];
    const who: Attribution = {
      runId: a?.runId ?? first?.runId ?? null,
      experimentId: a?.experimentId ?? first?.experimentId ?? null,
      articleId: a?.articleId ?? first?.articleId ?? null,
    };
    const base = { key, source: (a?.source ?? first!.source) as Source, ...who, accrued: a?.amount ?? null, invoiceLines: lines.map((l) => `${l.invoiceId}/${l.lineId}`) };
    if (!lines.length) {
      if (a!.amount === null) return { ...base, status: "unknown", kind: "accrued_estimate", amount: null, currency: a!.currency, priceDate: a!.priceDate, settledSoFar: 0, note: a!.note ?? "No price recorded: unknown." };
      return { ...base, status: "accrued", kind: "accrued_estimate", amount: a!.amount, currency: a!.currency, priceDate: a!.priceDate, settledSoFar: 0, note: null };
    }
    const currencies = new Set(lines.map((l) => l.currency));
    const settledSoFar = round6(lines.reduce((s, l) => s + l.amount, 0));
    const priceDate = lines.map((l) => l.priceDate).sort().at(-1)!;
    if (currencies.size > 1) return { ...base, status: "unknown", kind: "accrued_estimate", amount: null, currency: null, priceDate, settledSoFar, note: "Invoice lines in different currencies: no conversion is made, so the amount is unknown." };
    const currency = first!.currency;
    if (lines.some((l) => l.final)) return { ...base, status: "settled", kind: "settled", amount: settledSoFar, currency, priceDate, settledSoFar, note: a && a.amount !== null && a.amount !== settledSoFar ? `Invoiced ${settledSoFar} ${currency} replaces the estimate ${a.amount} ${a.currency}.` : null };
    // Partial: more lines may follow. The estimate holds its place until invoices exceed it.
    if (!a) return { ...base, status: "partially_settled", kind: "accrued_estimate", amount: null, currency, priceDate, settledSoFar, note: `Partly invoiced (${settledSoFar} ${currency} so far) with no estimate for the rest: unknown until a final line arrives.` };
    if (a.amount === null) return { ...base, status: "unknown", kind: "accrued_estimate", amount: null, currency, priceDate, settledSoFar, note: "Partly invoiced, and the estimate was unknown: unknown until a final line arrives." };
    if (a.currency !== currency) return { ...base, status: "unknown", kind: "accrued_estimate", amount: null, currency: null, priceDate, settledSoFar, note: "The estimate and the invoice are in different currencies: unknown until a final line arrives." };
    return { ...base, status: "partially_settled", kind: "accrued_estimate", amount: round6(Math.max(a.amount, settledSoFar)), currency, priceDate: a.priceDate, settledSoFar, note: `Partly invoiced: ${settledSoFar} of an estimated ${a.amount} ${currency}.` };
  });
  return { charges, duplicates: { accrued: dupA, settled: dupS } };
}

export type InvoiceHeader = { invoiceId: string; provider: string; currency: string; total: number; priceDate: string };
export type InvoiceCheck = InvoiceHeader & { lines: number; linesTotal: number; state: "complete" | "lines_missing" | "lines_exceed"; difference: number };

/** A known invoice against the lines recorded for it: complete when they add up to its total (within half a cent). */
export function checkInvoices(invoices: InvoiceHeader[], settled: SettledLine[]): InvoiceCheck[] {
  const once = new Map<string, SettledLine>();
  for (const s of settled) once.set(`${s.invoiceId}\u0000${s.lineId}`, s);
  return invoices.map((inv) => {
    const mine = [...once.values()].filter((s) => s.invoiceId === inv.invoiceId);
    const linesTotal = round6(mine.reduce((s, l) => s + l.amount, 0));
    const difference = round6(inv.total - linesTotal);
    return { ...inv, lines: mine.length, linesTotal, difference, state: Math.abs(difference) <= 0.005 ? "complete" : difference > 0 ? "lines_missing" : "lines_exceed" };
  });
}

export type Totals = Record<string, { accrued: number; settled: number; charges: number }>;

/** Known amounts by currency and kind, and how many charges are unknown (left out of every total, never as 0). */
export function totals(charges: Charge[]): { byCurrency: Totals; unknown: number } {
  const byCurrency: Totals = {};
  let unknown = 0;
  for (const c of charges) {
    if (c.amount === null || !c.currency) {
      unknown += 1;
      continue;
    }
    const t = (byCurrency[c.currency] ??= { accrued: 0, settled: 0, charges: 0 });
    if (c.kind === "settled") t.settled = round6(t.settled + c.amount);
    else t.accrued = round6(t.accrued + c.amount);
    t.charges += 1;
  }
  return { byCurrency, unknown };
}
