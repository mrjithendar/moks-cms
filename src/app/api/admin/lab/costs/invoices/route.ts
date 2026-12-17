import { invoiceInput, recordInvoice } from "@/lib/lab-cost/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/costs/invoices `{invoiceId, provider, currency, total, priceDate, lines[]}` — record what a
 * provider invoiced (KAN-219, D-424). Each line is stored once per invoice and line id; a line may settle one accrued
 * charge key (llm:<request id>, cloud:<billing line id>), and delayed partial lines add up until one is final. A line
 * or invoice already recorded with other figures is refused (409). Records only: no money moves, no provider is
 * called. Admins only; audit-logged (lab.cost.invoice.record).
 */
export const POST = seoRoute("lab-costs-invoice", { mutating: true, rate: { max: 20, windowSeconds: 600 }, maxBody: 2_000_000 }, async (_req, ctx) => {
  const input = parse(invoiceInput, ctx.body ?? {});
  return json(await recordInvoice(ctx.actor, input), 201);
});
