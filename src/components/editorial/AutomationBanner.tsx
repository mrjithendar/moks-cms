import Link from "next/link";
import { POLICY_LABELS, type EditorialSettings } from "@/lib/editorial/policy";
import { PauseAutomationButton } from "./PauseAutomationButton";

/**
 * The editorial automation's state at the top of the calendar (D-148): which publishing policy is in force (or that
 * none is chosen, so nothing publishes by itself), whether automatic publishing is paused (with the Pause / Resume
 * button), and how many items need attention.
 */
export function AutomationBanner({ settings, failed, settingsHref }: { settings: EditorialSettings; failed: number; settingsHref: string }) {
  const tone = settings.paused
    ? "border-red-300 bg-red-50 text-red-950 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-100"
    : settings.policy === null
      ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"
      : "border-line bg-surface-muted text-fg";
  return (
    <section aria-label="Editorial automation" className={`mb-4 flex flex-wrap items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${tone}`}>
      <div className="min-w-0 space-y-1">
        <p>
          <span className="font-semibold">Publishing policy:</span>{" "}
          {settings.policy === null ? (
            <>
              not chosen, so nothing is scheduled or published automatically. <Link className="underline" href={settingsHref}>Choose one in Settings</Link>.
            </>
          ) : (
            <>
              {POLICY_LABELS[settings.policy]}. <Link className="underline" href={settingsHref}>Change</Link>
            </>
          )}
        </p>
        {settings.paused && (
          <p>
            <span className="font-semibold">Automatic publishing is paused</span>
            {settings.pauseReason ? `: ${settings.pauseReason}` : "."} Posts the automation scheduled wait; posts a person scheduled still go out.
          </p>
        )}
        {failed > 0 && (
          <p>
            {failed} item{failed === 1 ? " needs" : "s need"} attention (a failed step): open {failed === 1 ? "it" : "them"} below to see why.
          </p>
        )}
      </div>
      {settings.policy === "auto" || settings.paused ? <PauseAutomationButton paused={settings.paused} /> : null}
    </section>
  );
}
