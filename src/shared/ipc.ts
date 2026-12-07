import type { ClientEmailPreview, ClientsState, Contact, ContactContext, DialAction, EmailTrackingState, ImportFile, IncomingContact, M365Status, M365SyncSummary, MergeOptions, MergeSummary, PresenceMap, SalesforceDeals, SalesforceStatus, SalesforceSyncSummary, LendersState, PendingCall, ProposalAlertsState, Settings, TeamListStatus, TodosState, TrackedEmailsResult, UpdateStatus } from "./types";
import type { CallLogInput } from "./callLog";

export const IPC = {
  backupStatus: "backup:status",
  backupAction: "backup:action",
  contactsExport: "contacts:export",
  stateGet: "state:get",
  contactsSave: "contacts:save",
  contactsReorder: "contacts:reorder",
  contactsUpsert: "contacts:upsert",
  contactsDelete: "contacts:delete",
  settingsSet: "settings:set",
  photoPick: "photo:pick",
  photoDelete: "photo:delete",
  photoFromPath: "photo:from-path",
  photoFromUrl: "photo:from-url",
  importPickFile: "import:pick-file",
  importApply: "import:apply",
  dialOpen: "dial:open",
  emailOpen: "email:open",
  linkOpen: "link:open",
  windowResizeBy: "window:resize-by",
  windowHide: "window:hide",
  windowOpenSettings: "window:open-settings",
  windowCloseSettings: "window:close-settings",
  windowToggleAlwaysOnTop: "window:toggle-always-on-top",
  m365Status: "m365:status",
  m365SignIn: "m365:sign-in",
  m365SignOut: "m365:sign-out",
  m365Sync: "m365:sync",
  teamStatus: "team:status",
  teamSync: "team:sync",
  teamStatusChanged: "team:status-changed",
  presenceGet: "presence:get",
  updateStatus: "update:status",
  updateCheck: "update:check",
  updateInstall: "update:install",
  updateSetToken: "update:set-token",
  dockExpand: "dock:expand",
  contextGet: "context:get",
  logosRefresh: "logos:refresh",
  clientsGet: "clients:get",
  clientsScan: "clients:scan",
  clientsOpenEmail: "clients:open-email",
  clientsPreviewEmail: "clients:preview-email",
  clientsMark: "clients:mark",
  clientsMarkMany: "clients:mark-many",
  clientsAddContact: "clients:add-contact",
  clientsRestoreHidden: "clients:restore-hidden",
  clientsViewed: "clients:viewed",
  clientsChanged: "clients:changed",
  todosGet: "todos:get",
  todosRefresh: "todos:refresh",
  todosSetDone: "todos:set-done",
  todosUpdate: "todos:update",
  todosReply: "todos:reply",
  todosChanged: "todos:changed",
  callPendingGet: "call:pending-get",
  callLog: "call:log",
  callDismiss: "call:dismiss",
  callPendingChanged: "call:pending-changed",
  widgetShowTab: "widget:show-tab",
  sfStatus: "sf:status",
  sfSignIn: "sf:sign-in",
  sfSignOut: "sf:sign-out",
  sfSync: "sf:sync",
  sfDeals: "sf:deals",
  proposalsGet: "proposals:get",
  proposalsCheck: "proposals:check",
  proposalsDismiss: "proposals:dismiss",
  proposalsChanged: "proposals:changed",
  proposalReveal: "proposals:reveal",
  trackingGet: "tracking:get",
  trackingConnect: "tracking:connect",
  trackingDisconnect: "tracking:disconnect",
  trackingDismiss: "tracking:dismiss",
  trackingList: "tracking:list",
  trackingOpen: "tracking:open",
  trackingChanged: "tracking:changed",
  trackingReveal: "tracking:reveal",
  lendersGet: "lenders:get",
  lendersOpened: "lenders:opened",
  lendersRefresh: "lenders:refresh",
  lendersNudge: "lenders:nudge",
  lendersSetRep: "lenders:set-rep",
  lendersChanged: "lenders:changed",
  // main -> renderer
  stateChanged: "state:changed",
  presenceChanged: "presence:changed",
  focusSearch: "widget:focus-search",
  m365StatusChanged: "m365:status-changed",
  updateStatusChanged: "update:status-changed",
  sfStatusChanged: "sf:status-changed",
} as const;

/** The widget's tabs. */
export type WidgetTab = "contacts" | "clients" | "todos" | "lenders";

export interface DialRequest {
  action: DialAction;
  phone: string;
  /** When set, the contact's last-contacted stamp is updated on success. */
  contactId?: string;
}

/** API exposed on window.contacts by the preload script. */
export interface ContactsApi {
  backupStatus(): Promise<{ preview: boolean; error?: string }>;
  backupAction(action: "save" | "restore" | "regular" | "folder"): Promise<{ message?: string }>;
  /** Save every contact as a vCard (.vcf) file for Google Contacts, Outlook or a phone. */
  exportContacts(format?: "vcard" | "xlsx"): Promise<{ ok: true; count: number; fileName: string } | { ok: false; canceled: true } | { ok: false; error: string }>;
  getState(): Promise<{ settings: Settings; contacts: Contact[]; photosBaseUrl: string; platform: string; version: string }>;
  saveContacts(contacts: Contact[]): Promise<Contact[]>;
  reorderContact(id: string, targetId: string, side: "before" | "after", sort: Settings["sort"]): Promise<{ contacts: Contact[]; settings: Settings }>;
  upsertContact(contact: Contact): Promise<Contact[]>;
  deleteContact(id: string): Promise<Contact[]>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  pickPhoto(contactId: string): Promise<Contact[] | null>;
  setPhotoFromFile(contactId: string, file: File): Promise<Contact[]>;
  setPhotoFromUrl(contactId: string, url: string): Promise<Contact[]>;
  deletePhoto(contactId: string): Promise<Contact[]>;
  pickImportFile(): Promise<ImportFile | null>;
  applyImport(incoming: IncomingContact[], options: MergeOptions): Promise<{ contacts: Contact[]; summary: MergeSummary }>;
  dial(req: DialRequest): Promise<{ ok: true; message?: string } | { ok: false; error: string }>;
  email(address: string, contactId?: string): Promise<{ ok: true } | { ok: false; error: string }>;
  openLink(url: string): Promise<{ ok: true } | { ok: false; error: string }>;
  resizeBy(dx: number, dy: number): Promise<void>;
  hideWidget(): Promise<void>;
  openSettings(tab?: string): Promise<void>;
  closeSettings(): Promise<void>;
  toggleAlwaysOnTop(): Promise<boolean>;
  m365Status(): Promise<M365Status>;
  m365SignIn(): Promise<M365Status>;
  m365SignOut(): Promise<M365Status>;
  m365Sync(): Promise<{ summary: M365SyncSummary; status: M365Status }>;
  teamStatus(): Promise<TeamListStatus>;
  teamSync(): Promise<TeamListStatus>;
  onTeamStatusChanged(cb: (s: TeamListStatus) => void): () => void;
  getPresence(): Promise<PresenceMap>;
  updateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  installUpdate(): Promise<void>;
  setUpdateToken(token: string): Promise<UpdateStatus>;
  /** Dock mode: grow the strip into the full panel (true) or shrink back (false). */
  dockExpand(expanded: boolean): Promise<void>;
  /** Last email and next meeting with this person from Outlook (needs Microsoft 365 sign-in). */
  getContext(contactId: string): Promise<ContactContext>;
  /** Re-fetch company logos; force ignores the cache. Resolves to the number of contacts updated. */
  refreshLogos(force?: boolean): Promise<number>;
  getClients(): Promise<ClientsState>;
  scanClients(): Promise<ClientsState>;
  openClientEmail(email: string, messageId: string, action: "open" | "reply"): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Read a listed client's latest email (plain text) for the in-widget preview. */
  previewClientEmail(email: string, messageId: string): Promise<{ ok: true; preview: ClientEmailPreview } | { ok: false; error: string }>;
  /** hide: off the list until they email again; notClient: never show; restore: undo either. */
  markClient(email: string, action: "hide" | "notClient" | "restore"): Promise<ClientsState>;
  addClientContact(email: string): Promise<Contact[]>;
  /** Bring back everyone hidden or marked "not a client". Resolves to how many. */
  /** Clear all: hide every given client at once, or restore them (undo). */
  markClients(emails: string[], action: "hide" | "restore"): Promise<ClientsState>;
  restoreHiddenClients(): Promise<number>;
  /** The Clients tab was opened: clears the "new" badge. */
  markClientsViewed(): Promise<ClientsState>;
  onClientsChanged(cb: (state: ClientsState) => void): () => void;
  /** To-do tab: Chatter @mentions of you. */
  getTodos(): Promise<TodosState>;
  refreshTodos(): Promise<TodosState>;
  setTodoDone(id: string, done: boolean): Promise<{ state: TodosState; warning?: string }>;
  /** Check off, un-check, close with X, or bring back closed items ("restore" with no ids restores all). */
  getPendingCall(): Promise<PendingCall | null>;
  /** Save how the pending call went (and an optional follow-up) to Salesforce. */
  logCall(id: string, input: CallLogInput): Promise<{ ok: true; message: string } | { ok: false; error: string }>;
  dismissCall(id: string): Promise<PendingCall | null>;
  onPendingCallChanged(cb: (p: PendingCall | null) => void): () => void;
  updateTodos(ids: string[], action: "done" | "undone" | "dismiss" | "restore"): Promise<{ state: TodosState; warning?: string }>;
  replyToTodo(id: string, text: string): Promise<{ ok: true } | { ok: false; error: string }>;
  onTodosChanged(cb: (state: TodosState) => void): () => void;
  onShowTab(cb: (tab: WidgetTab) => void): () => void;
  /** Lenders tab: approvals from the last 30 days (newest first), then open files from the last 90 days. */
  getLenders(): Promise<LendersState>;
  /** The tab was opened: refreshes when the list is more than a minute old. */
  lendersOpened(): Promise<LendersState>;
  refreshLenders(): Promise<LendersState>;
  /** Open a follow-up email about one file (to that contact, or with no recipient). */
  nudgeLender(submissionId: string, contactId: string | null, remember: boolean): Promise<{ ok: true; state: LendersState } | { ok: false; error: string }>;
  setLenderRep(funderId: string, contactId: string | null): Promise<LendersState>;
  onLendersChanged(cb: (state: LendersState) => void): () => void;
  sfStatus(): Promise<SalesforceStatus>;
  sfSignIn(): Promise<SalesforceStatus>;
  sfSignOut(): Promise<SalesforceStatus>;
  sfSync(): Promise<{ summary: SalesforceSyncSummary; status: SalesforceStatus }>;
  sfDeals(contactId: string): Promise<SalesforceDeals>;
  /** A client opened a proposal: alerts from the Offer Tool's Chatter posts on your deals. */
  getProposalAlerts(): Promise<ProposalAlertsState>;
  checkProposalAlerts(): Promise<ProposalAlertsState>;
  /** Close alerts with X; no ids closes all of them. */
  dismissProposalAlerts(ids: string[]): Promise<ProposalAlertsState>;
  onProposalAlertsChanged(cb: (state: ProposalAlertsState) => void): () => void;
  /** The pop-up was clicked: show that alert. */
  onProposalReveal(cb: (dealId: string) => void): () => void;
  /** Email open tracking: status and open alerts. The tracking key never comes back from the main process. */
  getEmailTracking(): Promise<EmailTrackingState>;
  /** Check a pasted tracking key with the service and keep it encrypted on this PC. */
  connectEmailTracking(key: string): Promise<{ ok: true; state: EmailTrackingState } | { ok: false; error: string }>;
  disconnectEmailTracking(): Promise<EmailTrackingState>;
  /** Close open alerts with X; no ids closes all of them. */
  dismissEmailOpens(ids: string[]): Promise<EmailTrackingState>;
  /** Recent tracked emails with their open counts, newest activity first. */
  listTrackedEmails(): Promise<TrackedEmailsResult>;
  /** Open a tracked email in Outlook on the web (only Outlook links are opened). */
  openTrackedEmail(id: string): Promise<{ ok: true } | { ok: false; error: string }>;
  onEmailTrackingChanged(cb: (state: EmailTrackingState) => void): () => void;
  /** A pop-up for several opens was clicked: show the widget. */
  onEmailOpenReveal(cb: (emailId: string) => void): () => void;
  onSfStatusChanged(cb: (status: SalesforceStatus) => void): () => void;
  onUpdateStatusChanged(cb: (status: UpdateStatus) => void): () => void;
  onStateChanged(cb: (state: { settings: Settings; contacts: Contact[] }) => void): () => void;
  onPresenceChanged(cb: (presence: PresenceMap) => void): () => void;
  onFocusSearch(cb: () => void): () => void;
  onM365StatusChanged(cb: (status: M365Status) => void): () => void;
}
