import { useState } from "react";
import { Link2, LogOut, MailOpen } from "lucide-react";
import { isTrackingKey } from "@shared/emailTracking";
import { relativeTime } from "@shared/merge";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { Switch } from "@renderer/components/ui/switch";
import { useContactsStore } from "@renderer/store/useContacts";

/**
 * Settings › Microsoft 365 › Email open tracking: on/off, and the personal tracking key from the Offer
 * Tool. The key goes to the main process once, to be checked and stored encrypted; it never comes back.
 */
export function EmailTrackingSettings() {
  const et = useContactsStore((s) => s.settings.emailTracking);
  const sf = useContactsStore((s) => s.settings.salesforce);
  const tracking = useContactsStore((s) => s.tracking);
  const m365SignedIn = useContactsStore((s) => s.m365.signedIn);
  const updateSettings = useContactsStore((s) => s.updateSettings);
  const showToast = useContactsStore((s) => s.showToast);
  const [key, setKey] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const connect = async () => {
    const k = key.trim();
    // Checked here and again in the main process: a malformed key is never sent anywhere.
    if (!isTrackingKey(k)) {
      setKeyError("That doesn't look like a tracking key. It starts with qcftk_ followed by 43 letters, numbers, dashes or underscores.");
      return;
    }
    setBusy(true);
    setKeyError(null);
    try {
      const r = await window.contacts.connectEmailTracking(k);
      if (!r.ok) {
        setKeyError(r.error);
        return;
      }
      setKey("");
      useContactsStore.setState({ tracking: r.state });
      if (!et.enabled) await updateSettings({ emailTracking: { ...et, enabled: true } });
      showToast(r.state.email ? `Connected as ${r.state.email}` : "Email tracking connected");
    } catch {
      setKeyError("Couldn't connect. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    useContactsStore.setState({ tracking: await window.contacts.disconnectEmailTracking() });
    setKeyError(null);
    showToast("Email tracking disconnected");
  };

  const status =
    tracking.connection === "connected" ? (
      <p className="text-sm font-medium">Connected as {tracking.email || "your Offer Tool account"}</p>
    ) : tracking.connection === "invalid" ? (
      <p className="text-sm font-medium text-destructive">Key invalid</p>
    ) : (
      <p className="text-sm font-medium">Not connected</p>
    );

  return (
    <section aria-labelledby="email-tracking-title" className="space-y-4 rounded-xl border p-4">
      <div className="flex items-center gap-2">
        <MailOpen className="h-4 w-4 text-muted-foreground" />
        <p id="email-tracking-title" className="text-sm font-medium">Email open tracking</p>
      </div>
      <div className="flex items-start justify-between gap-6">
        <div>
          <Label htmlFor="email-tracking-switch" className="text-sm">Tell me when a client opens a tracked email</Label>
          <p className="mt-1 text-xs text-muted-foreground">
            Send with <b>Track</b> on in Outlook and the widget checks for opens every minute while you&apos;re at your computer. A client&apos;s open pops up with the subject and who it went to, at most once per email per hour. Clients tab › <b>Email opens</b> lists your tracked emails from the last 30 days.
          </p>
        </div>
        <Switch id="email-tracking-switch" checked={et.enabled} onCheckedChange={(v) => void updateSettings({ emailTracking: { ...et, enabled: v } })} />
      </div>
      <p className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">An open means the email&apos;s images loaded. Some apps block images and Apple Mail loads them early, so treat it as a signal.</p>

      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {status}
            {tracking.connection === "connected" ? (
              <p className="text-xs text-muted-foreground">
                {tracking.trackingReady === false
                  ? "Tracking isn't switched on for your account in the Offer Tool yet; opens show up once it is."
                  : !et.enabled
                    ? "Turned off: no checks until you switch it on."
                    : tracking.lastCheckAt
                      ? `Last checked ${relativeTime(tracking.lastCheckAt)}`
                      : "Checking shortly."}
              </p>
            ) : tracking.connection === "invalid" ? (
              <p className="text-xs text-muted-foreground">The tracking service refused the key, so checks have stopped. It may have been revoked: create a new key in the Offer Tool and paste it below.</p>
            ) : (
              <p className="text-xs text-muted-foreground">Create your personal tracking key in the QCF Offer Tool and paste it here.</p>
            )}
            {tracking.connection === "connected" && et.enabled && tracking.error ? <p className="mt-1 text-xs text-destructive">Last check failed: {tracking.error}</p> : null}
          </div>
          {tracking.connection !== "none" ? (
            <Button variant="outline" size="sm" onClick={() => void disconnect()} disabled={busy}>
              <LogOut /> Disconnect
            </Button>
          ) : null}
        </div>
        {tracking.connection !== "connected" ? (
          <form
            className="space-y-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void connect();
            }}
          >
            <Label htmlFor="email-tracking-key" className="block text-xs text-muted-foreground">
              Personal tracking key
            </Label>
            <div className="flex gap-2">
              <Input
                id="email-tracking-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  setKeyError(null);
                }}
                placeholder="qcftk_…"
                aria-invalid={keyError ? true : undefined}
                aria-describedby="email-tracking-key-help"
                className="font-mono text-xs"
              />
              <Button type="submit" size="sm" className="h-9" disabled={busy || !key.trim()}>
                <Link2 /> {busy ? "Checking…" : "Connect"}
              </Button>
            </div>
            <p id="email-tracking-key-help" className={keyError ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role={keyError ? "alert" : undefined}>
              {keyError ?? "Checked with the tracking service, then stored encrypted on this PC. It isn't shown again."}
            </p>
          </form>
        ) : null}
      </div>

      {et.enabled ? (
        <>
          <div className="flex items-start justify-between gap-6">
            <div>
              <Label htmlFor="email-tracking-work-hours" className="text-sm">Pop-ups only during work hours</Label>
              <p className="mt-1 text-xs text-muted-foreground">Monday to Friday, 8am to 6pm on this computer&apos;s clock. Shared with proposal alerts.</p>
            </div>
            <Switch id="email-tracking-work-hours" checked={sf.proposalWorkHoursOnly === true} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, proposalWorkHoursOnly: v } })} />
          </div>
          <div className="flex items-start justify-between gap-6">
            <div>
              <Label htmlFor="email-tracking-dnd" className="text-sm">Do not disturb</Label>
              <p className="mt-1 text-xs text-muted-foreground">No pop-ups for proposals or emails. Opens still wait in the panel. Also in the tray menu.</p>
            </div>
            <Switch id="email-tracking-dnd" checked={sf.proposalMuted === true} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, proposalMuted: v } })} />
          </div>
          <p className="text-xs text-muted-foreground">
            Signed in to Microsoft 365, the widget also reads your Sent Items every 10 minutes and tells the tracking service the subject and recipients of tracked emails, using the Mail.Read permission you already gave.
            {m365SignedIn ? "" : " Sign in above to use this."}
          </p>
        </>
      ) : null}
    </section>
  );
}
