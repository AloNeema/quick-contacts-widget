import { useState } from "react";
import { CloudCog, LogIn, LogOut, RefreshCw } from "lucide-react";
import { SALESFORCE_REDIRECT_URI } from "@shared/defaults";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { Switch } from "@renderer/components/ui/switch";
import { useContactsStore } from "@renderer/store/useContacts";

export function SalesforceSettings() {
  const sf = useContactsStore((s) => s.settings.salesforce);
  const status = useContactsStore((s) => s.sf);
  const proposals = useContactsStore((s) => s.proposals);
  const contacts = useContactsStore((s) => s.contacts);
  const updateSettings = useContactsStore((s) => s.updateSettings);
  const setContacts = useContactsStore((s) => s.setContacts);
  const showToast = useContactsStore((s) => s.showToast);
  const [consumerKey, setConsumerKey] = useState(sf.consumerKey);
  const [loginUrl, setLoginUrl] = useState(sf.loginUrl);
  const [busy, setBusy] = useState<"signin" | "sync" | null>(null);
  const linked = contacts.filter((c) => c.sf).length;
  const dirty = consumerKey.trim() !== sf.consumerKey || loginUrl.trim() !== sf.loginUrl;

  const save = () => {
    let url = loginUrl.trim() || "https://login.salesforce.com";
    if (!/^https:\/\//.test(url)) url = `https://${url}`;
    void updateSettings({ salesforce: { ...sf, consumerKey: consumerKey.trim(), loginUrl: url.replace(/\/$/, "") } }).then(() => {
      setLoginUrl(url.replace(/\/$/, ""));
      showToast("Saved");
    });
  };
  const signIn = async () => {
    setBusy("signin");
    try {
      const s = await window.contacts.sfSignIn();
      useContactsStore.setState({ sf: s });
      showToast(s.lastError ?? `Connected to ${s.instanceUrl?.replace(/^https:\/\//, "")}`, s.lastError ? "error" : "info");
    } finally {
      setBusy(null);
    }
  };
  const signOut = async () => {
    useContactsStore.setState({ sf: await window.contacts.sfSignOut() });
    showToast("Disconnected from Salesforce");
  };
  const sync = async () => {
    setBusy("sync");
    try {
      const r = await window.contacts.sfSync();
      useContactsStore.setState({ sf: r.status });
      setContacts(useContactsStore.getState().contacts);
      showToast(r.status.lastError ?? `Linked ${r.summary.linked}, ${r.summary.unmatched} not in Salesforce`, r.status.lastError ? "error" : "info");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-2xl space-y-6 pt-2">
      <section className="space-y-3 rounded-xl border p-4">
        <div className="flex items-center gap-2">
          <CloudCog className="h-4 w-4 text-muted-foreground" />
          <p className="text-sm font-medium">Connected App</p>
        </div>
        <p className="text-xs text-muted-foreground">
          One-time setup in Salesforce <b>Setup › App Manager › New Connected App</b>: enable OAuth, set the callback URL to exactly <code>{SALESFORCE_REDIRECT_URI}</code>,
          select the scopes <i>Manage user data via APIs (api)</i>, <i>Perform requests at any time (refresh_token, offline_access)</i> and <i>Access unique identifiers (openid)</i>,
          tick <b>Require Proof Key for Code Exchange (PKCE)</b> and untick <b>Require Secret for Web Server Flow</b>. Paste the <b>Consumer Key</b> below. Read access to Contacts, Leads, Accounts and Opportunities comes from your own user permissions.
        </p>
        <div className="grid gap-3 md:grid-cols-[1fr_260px]">
          <div>
            <Label className="mb-1.5 block text-xs text-muted-foreground">Consumer Key</Label>
            <Input value={consumerKey} onChange={(e) => setConsumerKey(e.target.value)} placeholder="3MVG9…" className="font-mono text-xs" />
          </div>
          <div>
            <Label className="mb-1.5 block text-xs text-muted-foreground">Login URL</Label>
            <Input value={loginUrl} onChange={(e) => setLoginUrl(e.target.value)} placeholder="https://yourcompany.my.salesforce.com" />
          </div>
        </div>
        <Button size="sm" onClick={save} disabled={!dirty}>Save</Button>
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium">{status.signedIn ? `Connected${status.username ? ` as ${status.username}` : ""}` : "Not connected"}</p>
            <p className="text-xs text-muted-foreground">
              {status.lastSyncAt ? `Last sync ${new Date(status.lastSyncAt).toLocaleString()} · ${linked} contacts linked` : linked ? `${linked} contacts linked` : "Connect to automatically link contacts by email and show their open deals."}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Automatically syncs after sign-in, when the app opens, every 30 minutes while running, and after your computer wakes. Sync now is always available.</p>
            {status.lastError ? <p className="mt-1 text-xs text-destructive">{status.lastError}</p> : null}
          </div>
          <div className="flex gap-2">
            {status.signedIn ? (
              <>
                <Button onClick={() => void sync()} disabled={busy !== null}><RefreshCw className={busy === "sync" ? "animate-spin" : ""} /> {busy === "sync" ? "Syncing…" : "Sync now"}</Button>
                <Button variant="outline" onClick={() => void signOut()} disabled={busy !== null}><LogOut /> Disconnect</Button>
              </>
            ) : (
              <Button onClick={() => void signIn()} disabled={!sf.consumerKey || busy !== null}><LogIn /> {busy === "signin" ? "Waiting for browser…" : "Connect Salesforce"}</Button>
            )}
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border p-4">
        <div className="flex items-start justify-between gap-6">
          <div>
            <Label className="text-sm">Show top open deal under the name</Label>
            <p className="mt-1 text-xs text-muted-foreground">The nearest-closing open deal on the person's account: the Offer Tool's offer step (Offer Pitched, Accepted) or the stage, the best usable lender offer and how many lenders have the file. Opening a row lists every usable offer, any offer that isn't usable with its status, and every lender. Offers count the way the Offer Tool's War Room counts them. Refreshed on sync and whenever you open their row.</p>
          </div>
          <Switch checked={sf.showDeals} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, showDeals: v } })} />
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <Label className="text-sm">Log my calls</Label>
            <p className="mt-1 text-xs text-muted-foreground">After you call someone from the widget, a card asks how it went (spoke, no answer, voicemail…) and saves it to their Salesforce record, with an optional follow-up task. Same format as the Offer Tool&apos;s Today tab.</p>
          </div>
          <Switch checked={sf.logCalls !== false} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, logCalls: v } })} />
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <Label className="text-sm">Like the post when I check off a to-do</Label>
            <p className="mt-1 text-xs text-muted-foreground">The To-do tab lists Chatter posts and replies that @mention you. With this on, checking one off also likes it in Chatter, so the person who tagged you sees it was handled.</p>
          </div>
          <Switch checked={sf.likeOnDone === true} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, likeOnDone: v } })} />
        </div>
        <div className="flex items-start justify-between gap-6">
          <div>
            <Label className="text-sm">Tell me when a client opens a proposal</Label>
            <p className="mt-1 text-xs text-muted-foreground">
              The Offer Tool posts &ldquo;Proposal link opened&rdquo; in Chatter on the deal each time a client opens their link. The widget checks your deals every minute while you&apos;re at your computer, pops up a notice with the client&apos;s name and shows a card with Call and Open deal. At most one pop-up per deal per hour. Only proposals sent from a Salesforce deal you own are covered.
              {sf.proposalAlerts !== false && status.signedIn && proposals.error ? <span className="mt-1 block text-destructive">Last check failed: {proposals.error}</span> : null}
            </p>
          </div>
          <Switch checked={sf.proposalAlerts !== false} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, proposalAlerts: v } })} />
        </div>
        {sf.proposalAlerts !== false ? (
          <>
            <div className="flex items-start justify-between gap-6 pl-4">
              <div>
                <Label className="text-sm">Pop-ups only during work hours</Label>
                <p className="mt-1 text-xs text-muted-foreground">Monday to Friday, 8am to 6pm on this computer&apos;s clock. Opens outside those hours wait in the panel.</p>
              </div>
              <Switch checked={sf.proposalWorkHoursOnly === true} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, proposalWorkHoursOnly: v } })} />
            </div>
            <div className="flex items-start justify-between gap-6 pl-4">
              <div>
                <Label className="text-sm">Do not disturb</Label>
                <p className="mt-1 text-xs text-muted-foreground">No pop-ups. Alerts still wait in the panel, with a count on the docked strip. Also in the tray menu.</p>
              </div>
              <Switch checked={sf.proposalMuted === true} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, proposalMuted: v } })} />
            </div>
          </>
        ) : null}
        <div className="flex items-start justify-between gap-6">
          <div>
            <Label className="text-sm">Lenders tab</Label>
            <p className="mt-1 text-xs text-muted-foreground">
              Your files with lenders on your open deals: approvals from the last 30 days (newest first), then files waiting on you, then files still with the lender from the last 90 days (longest wait first): the MCA app&apos;s lender submissions, read the way the Offer Tool&apos;s War Room reads them. Files still with the lender turn amber when they wait too long, and Nudge opens a follow-up email to the lender&apos;s rep for you to send. Reps come from contacts in a &ldquo;Lenders&rdquo; group. Refreshed every 5 minutes.
            </p>
          </div>
          <Switch checked={sf.lenderBoard !== false} onCheckedChange={(v) => void updateSettings({ salesforce: { ...sf, lenderBoard: v } })} />
        </div>
        {sf.lenderBoard !== false ? (
          <div className="flex flex-wrap items-center gap-2 pl-4 text-sm">
            <Label htmlFor="lender-stale-days" className="text-sm">
              Amber after
            </Label>
            <Input
              id="lender-stale-days"
              type="number"
              min={1}
              max={30}
              className="h-8 w-16"
              defaultValue={sf.lenderStaleDays ?? 2}
              key={sf.lenderStaleDays ?? 2}
              onBlur={(e) => {
                const n = Math.min(30, Math.max(1, Math.round(Number(e.target.value) || 2)));
                e.target.value = String(n);
                if (n !== (sf.lenderStaleDays ?? 2)) void updateSettings({ salesforce: { ...sf, lenderStaleDays: n } });
              }}
            />
            <select
              aria-label="Count days as"
              className="h-8 rounded-md border bg-background px-2 text-sm"
              value={sf.lenderDayMode ?? "business"}
              onChange={(e) => void updateSettings({ salesforce: { ...sf, lenderDayMode: e.target.value === "calendar" ? "calendar" : "business" } })}
            >
              <option value="business">business days (skip weekends and bank holidays)</option>
              <option value="calendar">days (every day counts)</option>
            </select>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Tokens are stored encrypted on this PC. The widget only writes to Salesforce when you ask it to: a call you log, a Chatter reply you send from the To-do tab, or a like if that setting is on. It never edits existing records.
        </p>
      </section>
    </div>
  );
}
