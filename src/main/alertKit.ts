/**
 * Pieces every alert poller shares (proposal views, email opens): desktop pop-ups that stay clickable,
 * and pausing while the computer sleeps or is locked.
 */
import { Notification, powerMonitor } from "electron";

/** Keep shown notifications referenced so their click handlers survive garbage collection. */
const shown = new Set<Notification>();

export function showAlertNotification(opts: { title: string; body: string; onClick?: () => void }): void {
  const n = new Notification({ title: opts.title, body: opts.body });
  shown.add(n);
  const forget = () => shown.delete(n);
  n.on("click", () => {
    forget();
    opts.onClick?.();
  });
  n.on("close", forget);
  n.on("failed", forget);
  n.show();
  setTimeout(forget, 10 * 60_000);
}

/** No checks while the computer sleeps or is locked; `back` runs on resume and unlock. */
export function watchAway(away: () => void, back: () => void): void {
  powerMonitor.on("suspend", away);
  powerMonitor.on("lock-screen", away);
  powerMonitor.on("resume", back);
  powerMonitor.on("unlock-screen", back);
}
