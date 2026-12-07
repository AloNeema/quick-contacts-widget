import { powerMonitor } from "electron";
import { createAutoSyncScheduler } from "@shared/autoSync";
import { IPC } from "@shared/ipc";
import { refreshStatus, syncContacts } from "./m365";
import { syncTeamList } from "./teamList";
import { sfRefreshStatus, sfSync } from "./salesforce";
import { getState } from "./store";
import { broadcast } from "./windows";
import { refreshTrayMenu } from "./tray";
import { contactsChangedForLenders } from "./lenders";
import { proposalSettingsChanged } from "./proposalAlerts";
import { contactsChangedForClients } from "./clients";

// Same refresh as a manual sync: widget, tray menu and the Clients list's contact links.
function publishContacts() {
  const { settings, contacts } = getState();
  broadcast(IPC.stateChanged, { settings, contacts });
  refreshTrayMenu();
  contactsChangedForClients();
  // Salesforce links may have changed: who to call about a proposal, and lender reps, are matched again.
  proposalSettingsChanged();
  contactsChangedForLenders();
}

const scheduler = createAutoSyncScheduler([
  // Team list first, so people it adds get Microsoft and Salesforce details in the same pass.
  async () => {
    if (!getState().settings.m365.teamListUrl) return;
    const status = await refreshStatus();
    if (!status.configured || !status.signedIn) return;
    if ((await syncTeamList()).changed) publishContacts();
  },
  async () => {
    const status = await refreshStatus();
    if (!status.configured || !status.signedIn) return;
    await syncContacts();
    publishContacts();
  },
  async () => {
    const status = await sfRefreshStatus();
    if (!status.configured || !status.signedIn) return;
    await sfSync();
    publishContacts();
  },
], () => console.warn("Automatic contact sync could not finish; it will retry on the next scheduled refresh."));

let started = false;
export function startAutoSync(): void {
  if (started) return;
  started = true;
  scheduler.start();
  powerMonitor.on("resume", scheduler.request);
}
export function requestAutoSync(): void { scheduler.request(); }
export function stopAutoSync(): void {
  if (!started) return;
  started = false;
  powerMonitor.removeListener("resume", scheduler.request);
  scheduler.stop();
}
