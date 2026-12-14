"use client";

import { useEffect } from "react";
import { labBlockAnchor, type LabBlock, type LabOutcome } from "@/lib/editorial/lab-transcript";
import { Badge, type Tone } from "./badges";

const OUTCOME: Record<LabOutcome, [Tone, string]> = {
  passed: ["green", "Passed"],
  failed: ["red", "Failed"],
  not_verified: ["amber", "Not verified"],
  not_run: ["gray", "Not run"],
  skipped: ["gray", "Skipped"],
  syntax_checked: ["amber", "Syntax checked only"],
  output_mismatch: ["amber", "Output differs"],
};

/** Opens a block's entry and scrolls to it (a closed <details> is not opened by a #fragment in every browser). */
export function openLabBlock(block: number) {
  const el = document.getElementById(labBlockAnchor(block));
  if (el instanceof HTMLDetailsElement) el.open = true;
  el?.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** "Transcript" link next to a lab flag: jumps to its block's entry. */
export function LabTranscriptLink({ block }: { block: number }) {
  return (
    <a
      href={`#${labBlockAnchor(block)}`}
      className="ml-1 whitespace-nowrap text-xs underline"
      onClick={(e) => {
        e.preventDefault();
        openLabBlock(block);
        history.replaceState(null, "", `#${labBlockAnchor(block)}`);
      }}
    >
      Transcript (block {block})
    </a>
  );
}

function Output({ label, text }: { label: string; text: string }) {
  if (!text) return <p className="text-xs text-fg-subtle">{label}: (empty)</p>;
  return (
    <div>
      <p className="text-xs font-medium text-fg-subtle">{label}</p>
      {/* Untrusted command output: a text child only (React escapes it), never HTML. */}
      <pre className="mt-0.5 max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-canvas p-2 font-mono text-xs text-fg [overflow-wrap:anywhere]">{text}</pre>
    </div>
  );
}

/**
 * KAN-127: what each marked block printed in the lab, one closed row per block (failed ones open), so an editor sees
 * why a block failed without opening Jaeger.
 */
export function LabTranscript({ transcript }: { transcript: LabBlock[] }) {
  useEffect(() => {
    // A link from elsewhere (the post editor's notes) lands on #lab-block-N: open that entry.
    const m = /^#lab-block-(\d+)$/.exec(window.location.hash);
    if (m) openLabBlock(Number(m[1]));
  }, []);
  if (!transcript.length) return null;
  const failed = transcript.filter((b) => b.outcome === "failed").length;
  return (
    <section aria-labelledby="lab-transcript" className="rounded-xl border border-line bg-surface p-4 sm:p-5">
      <h2 id="lab-transcript" className="text-sm font-semibold text-fg">
        Lab run transcript ({transcript.length} {transcript.length === 1 ? "block" : "blocks"}{failed ? `, ${failed} failed` : ""})
      </h2>
      <p className="mt-1 text-xs text-fg-subtle">Each marked command as the lab ran it, with what it printed (secrets masked, long output cut).</p>
      <ul className="mt-2 space-y-1.5">
        {transcript.map((b) => {
          const [t, label] = OUTCOME[b.outcome];
          return (
            <li key={b.block}>
              <details id={labBlockAnchor(b.block)} open={b.outcome === "failed"} className="scroll-mt-20 rounded-lg border border-line">
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="text-fg-subtle">Block {b.block}</span>
                  <Badge t={t}>{label}</Badge>
                  <code className="min-w-0 flex-1 truncate font-mono text-xs text-fg">{b.command.split("\n")[0]}</code>
                  <span className="text-xs text-fg-subtle">
                    {b.exitCode === null ? "no exit code" : `exit ${b.exitCode}`}
                    {b.timedOut ? " (timed out)" : ""}
                    {b.seconds !== null ? ` · ${b.seconds.toFixed(1)} s` : ""}
                    {` · ${b.mode}`}
                  </span>
                </summary>
                <div className="space-y-2 border-t border-line px-3 py-2">
                  {b.notes.length > 0 && (
                    <ul className="list-disc pl-5 text-xs text-fg-muted">
                      {b.notes.map((n, i) => <li key={i}>{n}</li>)}
                    </ul>
                  )}
                  <Output label="Command" text={b.command} />
                  {b.outcome !== "not_run" && (
                    <>
                      <Output label="stdout" text={b.stdout} />
                      <Output label="stderr" text={b.stderr} />
                    </>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
