import Link from "next/link";
import type { GuideEntry } from "@/lib/user-guide";
import type { SettingsGroup } from "@/lib/user-guide-settings";

/**
 * Pieces of the user manual shared by its home page (GuideBrowser, in the browser) and its article and print pages
 * (rendered on the server): an entry's text, its diagram, the link to the admin page it describes and a settings table.
 * No state and no hooks, so both sides can use them.
 */

/** An entry's paragraphs; consecutive lines starting with "- " become one list. */
export function GuideBody({ lines, className = "mt-3" }: { lines: string[]; className?: string }) {
  const blocks: (string | string[])[] = [];
  for (const line of lines) {
    if (line.startsWith("- ")) {
      const last = blocks.at(-1);
      if (Array.isArray(last)) last.push(line.slice(2));
      else blocks.push([line.slice(2)]);
    } else blocks.push(line);
  }
  return (
    <div className={`${className} space-y-3 text-sm leading-6 text-fg-muted`}>
      {blocks.map((b, i) =>
        Array.isArray(b) ? (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {b.map((li) => <li key={li}>{li}</li>)}
          </ul>
        ) : (
          <p key={i}>{b}</p>
        ),
      )}
    </div>
  );
}

/** In the admin, a link to the page an entry describes; on the public manual only its path is named. */
export function GuidePageLink({ href, linkToAdmin }: { href?: string; linkToAdmin: boolean }) {
  if (!href) return null;
  return linkToAdmin ? (
    <Link href={href} className="link mt-3 inline-block text-sm font-medium">Open this page →</Link>
  ) : (
    <p className="mt-3 text-xs text-fg-subtle">In the admin: <span className="font-mono">{href}</span></p>
  );
}

/** `eager`: load the image at once (article and print pages), so it is there when the page is printed. */
export function GuideDiagram({ d, eager = false }: { d: NonNullable<GuideEntry["diagram"]>; eager?: boolean }) {
  const src = `/guide/${d.name}.drawio.svg`;
  return (
    <figure className="mt-4">
      {/* The SVG carries its draw.io source: open it in draw.io (app.diagrams.net) to edit. */}
      {/* Dark mode (D-333): the diagram is drawn light (color-scheme: light) and inverted with its hues kept, so it
          sits on a dark background instead of a bright white box. Printing keeps the light drawing. */}
      {/* It fits the column at every width (D-337: it was at least 640px wide and scrolled sideways on a phone); a reader
          who needs the small print opens it full size. */}
      <a href={src} target="_blank" rel="noopener" className="block rounded-lg border border-line bg-white p-2 dark:bg-surface print:bg-white">
        {/* eslint-disable-next-line @next/next/no-img-element -- static SVG, no optimisation needed */}
        <img
          src={src}
          alt={d.alt}
          loading={eager ? "eager" : "lazy"}
          style={{ colorScheme: "light" }}
          className="h-auto w-full max-w-full dark:invert-[0.92] dark:hue-rotate-180 print:filter-none"
        />
      </a>
      <figcaption className="mt-1 text-xs text-fg-subtle">Diagram (draw.io). Select it to open full size<span className="sm:hidden"> and zoom in</span>.</figcaption>
    </figure>
  );
}

/**
 * One settings group as a table: the setting, what it does and its default (never a value saved on a site). On a phone
 * each setting is a short block, its name, what it does and "Default: …" one under another (D-337), instead of a
 * 560px table scrolled sideways.
 */
export function SettingsTable({ group }: { group: SettingsGroup }) {
  return (
    <div className="mt-3 sm:overflow-x-auto">
      <table className="w-full text-left text-sm max-sm:block sm:min-w-[560px]">
        <thead className="max-sm:sr-only">
          <tr className="text-xs text-fg-subtle">
            <th className="py-2 pr-4 font-semibold">Setting</th>
            <th className="py-2 pr-4 font-semibold">What it does</th>
            <th className="py-2 font-semibold">Default</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line max-sm:block">
          {group.rows.map((r) => (
            <tr key={`${r.key ?? ""}${r.name}`} className="align-top max-sm:block max-sm:py-2">
              <td className="py-2 pr-4 font-medium text-fg max-sm:block max-sm:p-0">
                {r.name}
                {r.key && <span className="mt-0.5 block font-mono text-xs font-normal text-fg-subtle [overflow-wrap:anywhere]">{r.key}</span>}
              </td>
              <td className="py-2 pr-4 text-fg-muted max-sm:block max-sm:p-0 max-sm:pt-1">{r.help ?? "—"}</td>
              <td className="py-2 font-mono text-xs text-fg-muted max-sm:block max-sm:p-0 max-sm:pt-1 sm:min-w-24 [overflow-wrap:anywhere]"><span className="font-sans font-semibold sm:hidden">Default: </span>{r.default ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
