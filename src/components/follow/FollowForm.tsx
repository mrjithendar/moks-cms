"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { newsletterSignupAction, pushSubscribeAction, pushUnsubscribeAction } from "@/app/_actions/follow";
import { Turnstile } from "@/components/Turnstile";
import { authClient } from "@/lib/auth-client";
import { Alert, Button, Input } from "@/components/ui/form";

type Note = { ok: boolean; text: string } | null;
type PushState = "unsupported" | "blocked" | "off" | "on" | "loading";

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function pushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/**
 * "Get new posts": an email box (Mailchimp, double opt-in) and a browser notification switch, and, when the server
 * passes `ask`, the Ask the Blog card in the same box ("Follow and ask", D-333). A browser that cannot get
 * notifications (iPhone Safari tabs) sees no notification offer; with no email form either, only the Ask part is
 * shown, or nothing at all. The Turnstile script is
 * loaded only once the reader starts typing an address, so reading an article loads no third-party script. The
 * service worker is registered only when the reader turns notifications on (or already had them on).
 */
export function FollowForm({
  siteKey,
  pushKey,
  placement = "article",
  ask = null,
}: {
  siteKey: string | null;
  pushKey: string | null;
  placement?: "article" | "home";
  /** The embedded Ask the Blog card, rendered on the server (AskLauncher with `embedded`). */
  ask?: ReactNode;
}) {
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session?.user);
  const [engaged, setEngaged] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [mailNote, setMailNote] = useState<Note>(null);
  const [pushNote, setPushNote] = useState<Note>(null);
  const [push, setPush] = useState<PushState>("loading");
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!pushKey) return;
    let cancelled = false;
    (async () => {
      if (!pushSupported()) return setPush("unsupported");
      if (Notification.permission === "denied") return setPush("blocked");
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (!cancelled) setPush(sub ? "on" : "off");
    })().catch(() => !cancelled && setPush("off"));
    return () => {
      cancelled = true;
    };
  }, [pushKey]);

  function signup(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (!signedIn && !token) {
      setMailNote({ ok: false, text: "Please complete the human verification." });
      return;
    }
    start(async () => {
      const r = await newsletterSignupAction(String(data.get("email") ?? ""), token, String(data.get("follow_hp") ?? ""));
      setMailNote(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
      setToken(null);
      setResetKey((k) => k + 1);
      if (r.ok) form.reset();
    });
  }

  function togglePush() {
    if (!pushKey) return;
    start(async () => {
      try {
        if (push === "on") {
          const reg = await navigator.serviceWorker.getRegistration("/");
          const sub = reg ? await reg.pushManager.getSubscription() : null;
          if (sub) {
            await pushUnsubscribeAction(sub.endpoint);
            await sub.unsubscribe();
          }
          setPush("off");
          setPushNote({ ok: true, text: "Notifications are off for this browser." });
          return;
        }
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          setPush(permission === "denied" ? "blocked" : "off");
          setPushNote({ ok: false, text: "Notifications were not allowed. You can change this in your browser's site settings." });
          return;
        }
        const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(pushKey) }));
        const r = await pushSubscribeAction(sub.toJSON());
        if (!r.ok) {
          await sub.unsubscribe().catch(() => undefined);
          setPush("off");
          setPushNote({ ok: false, text: r.error });
          return;
        }
        setPush("on");
        setPushNote({ ok: true, text: r.message });
      } catch {
        setPush("off");
        setPushNote({ ok: false, text: "This browser could not turn on notifications." });
      }
    });
  }

  // Until the browser has been checked ("loading") the notification offer is not shown, so a browser that cannot get
  // notifications never sees a box that empties itself.
  const showPush = Boolean(pushKey) && push !== "unsupported" && push !== "loading";
  const follow = Boolean(siteKey) || showPush;
  if (!follow && !ask) return null;
  const title = follow && ask ? "Follow and ask" : follow ? "Get new posts" : "Ask the Blog";

  return (
    <section aria-labelledby="follow-title" className={`rounded-2xl border border-line bg-surface-muted p-4 sm:p-6 ${placement === "home" ? "" : "mt-12"}`}>
      <h2 id="follow-title" className="text-lg font-semibold text-fg">
        {title}
      </h2>
      {siteKey && (
        <form onSubmit={signup} className="mt-4 space-y-3">
          <label htmlFor="follow-email" className="block text-sm text-fg-muted">
            New articles by email. Unsubscribe from any email.
          </label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Input
              id="follow-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              maxLength={200}
              placeholder="you@example.com"
              onFocus={() => setEngaged(true)}
              className="sm:flex-1"
            />
            <Button type="submit" disabled={pending}>
              Subscribe
            </Button>
          </div>
          {/* Hidden from people; a bot that fills it is told it worked and nothing is sent. */}
          <input type="text" name="follow_hp" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
          {engaged && !signedIn && <Turnstile siteKey={siteKey} onToken={setToken} resetKey={resetKey} />}
          {mailNote && <Alert tone={mailNote.ok ? "success" : "error"}>{mailNote.text}</Alert>}
        </form>
      )}
      {showPush && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-fg-muted">
            {push === "blocked"
              ? "Notifications are blocked for this site in your browser's settings."
              : `${siteKey ? "Or get" : "Get"} a browser notification when a new post goes live.`}
          </p>
          {push !== "blocked" && (
            <Button type="button" variant="secondary" onClick={togglePush} disabled={pending}>
              {push === "on" ? "Turn off notifications" : "Notify me in this browser"}
            </Button>
          )}
          {pushNote && <Alert tone={pushNote.ok ? "success" : "error"}>{pushNote.text}</Alert>}
        </div>
      )}
      {ask && <div className={follow ? "mt-5 border-t border-line pt-5" : "mt-3"}>{ask}</div>}
    </section>
  );
}
