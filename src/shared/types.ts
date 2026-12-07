import type { DealOffer, DealSubmission, DealSummary } from "./dealStatus";
import type { ChatterTodo } from "./chatterTodo";
import type { ProposalAlertRecord } from "./proposalViews";
import type { EmailOpenRecord, TrackedEmail } from "./emailTracking";
import type { DayMode, LenderFile } from "./lenderBoard";
/** Shared data model for the QCF Contacts widget (main, preload and renderer). */

export type DialAction = "call" | "sms";
export type PhoneLabel = "office" | "cell";

export type DialerProviderId = "ringcentral" | "phonelink" | "system" | "custom" | "talkdesk" | "talkdeskApp";

export interface DialerProvider {
  id: DialerProviderId;
  label: string;
  /** URI template. Placeholders: {e164} (+15551234567), {digits} (15551234567), {national} (5551234567). */
  callTemplate: string;
  smsTemplate: string;
}

export type ContactPhoto =
  | { kind: "file"; fileName: string }
  | { kind: "url"; url: string };

export interface Contact {
  id: string;
  name: string;
  title?: string;
  company?: string;
  /** Office number, E.164. Retains the original phone field for existing contacts. */
  phone?: string;
  mobilePhone?: string;
  defaultCallPhone?: PhoneLabel;
  defaultTextPhone?: PhoneLabel;
  /** Lower-cased. */
  email?: string;
  linkedinUrl?: string;
  /** Free-form group such as "Lenders" or "Brokers"; drives the filter chips. */
  group?: string;
  /** One-line personal note. */
  notes?: string;
  photo?: ContactPhoto;
  /** Company website, used for the logo when the email is on a personal domain. */
  website?: string;
  /** Company logo fetched from the email / website domain; shown when there is no personal photo. */
  logo?: { domain: string; fileName: string };
  /** Microsoft Graph user id (organization directory) or contact id, set by M365 sync. */
  m365?: { kind: "user" | "contact"; id: string; syncedAt: string };
  /** Salesforce link set by sync: the Contact (or Lead) and its Account, plus a snapshot of the top open deal. */
  sf?: {
    kind: "contact" | "lead";
    id: string;
    accountId?: string;
    accountName?: string;
    syncedAt: string;
    topDeal?: {
      id: string;
      name: string;
      stage: string;
      amount?: number;
      closeDate?: string;
      /** The Offer Tool's offer step on the deal (Approval_Substage__c), e.g. "Offer Pitched". */
      substage?: string;
      /** Lender offers and submissions on the deal, when the org has the MCA app's objects. */
      summary?: DealSummary;
    };
  };
  /**
   * Set by the team list sync: "added" when the team list created this contact (removed again if it
   * leaves the list), "matched" when it was already in this person's own contacts (kept, just unmarked).
   */
  team?: "added" | "matched";
  /** Deterministic hue (0-359) used for the initials avatar. */
  hue: number;
  pinned: boolean;
  order: number;
  /** Set whenever a Call / Text / Email action is used for this person. */
  lastContactedAt?: string;
  contactCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface Appearance {
  /** Legacy values below 0.86 render at the minimum readable opacity. */
  opacity: number;
  /** 0 - 40 px backdrop blur. */
  blur: number;
  /** Accent hue 0-359. */
  accentHue: number;
  theme: "dark" | "light";
  /** Try the Windows 11 acrylic material behind the window. */
  acrylic: boolean;
  /** Avatar + row size. */
  density: "comfortable" | "compact";
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface M365Settings {
  /** Azure app registration (public client) client id. */
  clientId: string;
  /** "organizations", "common", or a tenant id / domain. */
  tenant: string;
  /** Poll Teams presence for synced organization users while the widget is visible. */
  presence: boolean;
  /** Also sync Outlook personal contacts (/me/contacts). */
  includeOutlookContacts: boolean;
  /** OneDrive / SharePoint share link to the team's Excel contact list, read through this sign-in. */
  teamListUrl?: string;
}

export interface TeamListStatus {
  /** A link is saved in settings. */
  configured: boolean;
  syncing: boolean;
  lastSyncAt?: string;
  fileName?: string;
  /** Contacts the list holds now. */
  count?: number;
  /** The sign-in hasn't been allowed to read shared files yet. */
  needsPermission?: boolean;
  error?: string;
}

export interface M365Status {
  configured: boolean;
  signedIn: boolean;
  account?: { name?: string; username: string };
  lastSyncAt?: string;
  lastError?: string;
}

export type PresenceAvailability = "Available" | "Busy" | "DoNotDisturb" | "Away" | "BeRightBack" | "Offline" | "PresenceUnknown";
export type PresenceMap = Record<string, { availability: PresenceAvailability; activity: string }>;

/** Live Outlook context for one person, fetched on demand and cached briefly. */
export interface ContactContext {
  contactId: string;
  fetchedAt: string;
  available: boolean;
  error?: string;
  lastEmail?: { subject: string; receivedAt: string; direction: "in" | "out"; preview: string; webLink?: string };
  nextMeeting?: { subject: string; start: string; end: string; webLink?: string; joinUrl?: string; location?: string };
}

export interface SalesforceSettings {
  /** Connected App consumer key (public client with PKCE, no secret). */
  consumerKey: string;
  /** https://login.salesforce.com, https://test.salesforce.com or your My Domain URL. */
  loginUrl: string;
  /** Show the top open deal under the name. */
  showDeals: boolean;
  /** To-do tab: like the Chatter post when you check it off, so the person who tagged you sees it. */
  likeOnDone?: boolean;
  /** After a call from the widget, ask how it went and save it to Salesforce. Absent = on. */
  logCalls?: boolean;
  /** Watch your deals for the Offer Tool's "Proposal link opened" post. Absent = on. */
  proposalAlerts?: boolean;
  /** Pop-ups only Monday to Friday, 8am to 6pm; other alerts wait in the panel. */
  proposalWorkHoursOnly?: boolean;
  /** Do not disturb: no pop-ups at all; alerts wait in the panel. */
  proposalMuted?: boolean;
  /** Lenders tab: your files out with lenders. Absent = on. */
  lenderBoard?: boolean;
  /** A file waiting on the lender for more than this many days turns amber. Absent = 2. */
  lenderStaleDays?: number;
  /** Count those days as business days (weekdays, skipping bank holidays) or every day. Absent = business. */
  lenderDayMode?: DayMode;
}

/** A call placed from the widget that hasn't been logged or dismissed yet. */
export interface PendingCall {
  id: string;
  contactId: string;
  name: string;
  /** The contact is linked to a Salesforce Contact or Lead, so the call can be saved. */
  linked: boolean;
  startedAt: string;
}

export interface SalesforceStatus {
  configured: boolean;
  signedIn: boolean;
  instanceUrl?: string;
  username?: string;
  lastSyncAt?: string;
  lastError?: string;
}

export interface SalesforceDeal {
  id: string;
  name: string;
  stage: string;
  amount?: number;
  closeDate?: string;
  url: string;
  substage?: string;
  offers?: DealOffer[];
  submissions?: DealSubmission[];
}

export interface SalesforceDeals {
  contactId: string;
  fetchedAt: string;
  linked: boolean;
  recordUrl?: string;
  accountUrl?: string;
  accountName?: string;
  deals: SalesforceDeal[];
  error?: string;
  /** The deals loaded but their lender offers/submissions didn't; shown under the deals. */
  lenderError?: string;
}

export interface SalesforceSyncSummary {
  linked: number;
  unmatched: number;
}

export interface M365SyncSummary {
  matched: number;
  photos: number;
  updated: number;
  unmatched: number;
}

export interface UpdateStatus {
  state: "idle" | "checking" | "available" | "downloading" | "ready" | "up-to-date" | "error" | "disabled";
  currentVersion: string;
  version?: string;
  percent?: number;
  error?: string;
  checkedAt?: string;
  hasToken: boolean;
}

export interface DockSettings {
  enabled: boolean;
  side: "left" | "right";
  /** Strip position/height on the docked display; unset = centred, 70% of the work area. */
  y?: number;
  height?: number;
  /** Width of the expanded panel while docked; unset = the floating width. */
  width?: number;
  /** Windows: reserve the strip's edge like the taskbar so other windows stop at it. Unset = on. */
  reserveSpace?: boolean;
}

export type ContactSort = "manual" | "name" | "recent" | "frequent";

export interface ClientSettings {
  enabled: boolean;
  /** How far back to read Inbox and Sent Items; the list scrolls back this far. */
  lookbackDays: number;
  /** Your own company domains (never clients). Empty = your sign-in domain. */
  internalDomains: string[];
  /** Lender and partner domains (never clients). Domains of contacts in a "Lenders" group are added automatically. */
  lenderDomains: string[];
  /** Treat anyone whose email is a Salesforce Contact or Lead as a client. */
  useSalesforce: boolean;
}

/** One message reduced to what client detection needs. */
export interface MailMessageLite {
  id: string;
  conversationId?: string;
  subject: string;
  at: string;
  direction: "in" | "out";
  from?: { name?: string; address: string };
  to: { name?: string; address: string }[];
  hasAttachments?: boolean;
  webLink?: string;
  preview?: string;
}

/** Everything recent with one outside person, plus why they look like a client. */
export interface ClientCandidate {
  email: string;
  name: string;
  domain: string;
  lastInboundAt?: string;
  lastOutboundAt?: string;
  /** Latest message either way; the list is sorted by this. */
  lastActivityAt: string;
  lastSubject: string;
  /** Graph ID of exactly the message shown by lastSubject/lastPreview. */
  lastMessageId?: string;
  lastPreview?: string;
  lastDirection: "in" | "out";
  webLink?: string;
  inboundCount: number;
  outboundCount: number;
  /** Inbound messages that carried attachments. */
  attachmentMessages: number;
  /** They answered something you sent them. */
  repliedToYou: boolean;
}

export type ClientReason = "salesforce" | "replied" | "attachments" | "repeat" | "conversation";

export interface SalesforceRecordLink {
  kind: "contact" | "lead";
  id: string;
  url: string;
}

/** One client email, read on demand for the in-widget preview. Plain text only. */
export interface ClientEmailPreview {
  messageId: string;
  subject: string;
  at: string;
  direction: "in" | "out";
  from?: { name?: string; address: string };
  to: { name?: string; address: string }[];
  cc: { name?: string; address: string }[];
  /** The newest message text, with the quoted thread split off into `quoted`. */
  body: string;
  quoted?: string;
  truncated: boolean;
  attachments: { name: string; size: number }[];
  webLink?: string;
}

export interface ClientItem extends ClientCandidate {
  salesforceRecord?: SalesforceRecordLink;
  contactId?: string;
  inSalesforce: boolean;
  reasons: ClientReason[];
  /** They wrote last. */
  waitingOnYou: boolean;
  /** Appeared since you last opened the Clients tab. */
  isNew: boolean;
}

export interface ClientMark {
  /** Hidden from the list; comes back only if they email again after this time. */
  hiddenAt?: string;
  /** "Not a client": never show again. */
  notClient?: boolean;
}

export interface ClientsState {
  items: ClientItem[];
  newCount: number;
  hiddenCount: number;
  lastScanAt?: string;
  scanning: boolean;
  error?: string;
}

/** Email open tracking (Outlook add-in + tracking service). The key itself is stored encrypted, never here. */
export interface EmailTrackingSettings {
  enabled: boolean;
  /** The tracking service; the saved key is only ever sent to the base it was connected with. */
  apiBase: string;
}

export interface Settings {
  schemaVersion: 1;
  /** Order of the widget list. Pinned contacts always stay on top. */
  sort: ContactSort;
  clients: ClientSettings;
  /** Show the company website logo when a contact has no photo. */
  companyLogos: boolean;
  dock: DockSettings;
  /** Check GitHub Releases for new versions (packaged app only). */
  autoUpdate: boolean;
  salesforce: SalesforceSettings;
  emailTracking: EmailTrackingSettings;
  dialer: DialerProvider;
  /** Electron accelerator that shows the widget and focuses search, "" to disable. */
  hotkey: string;
  m365: M365Settings;
  alwaysOnTop: boolean;
  launchAtLogin: boolean;
  appearance: Appearance;
  bounds?: WindowBounds;
}

export interface PersistedState {
  settings: Settings;
  contacts: Contact[];
}

/** Columns a spreadsheet column can map to during import. */
export type ImportField =
  | "name"
  | "firstName"
  | "lastName"
  | "title"
  | "company"
  | "email"
  | "phone"
  | "mobilePhone"
  | "linkedinUrl"
  | "photoUrl"
  | "website"
  | "group"
  | "notes"
  | "ignore";

export interface IncomingContact {
  name: string;
  title?: string;
  company?: string;
  phone?: string;
  mobilePhone?: string;
  email?: string;
  linkedinUrl?: string;
  photoUrl?: string;
  website?: string;
  group?: string;
  notes?: string;
}

export interface ImportSheet {
  name: string;
  rows: string[][];
}

export interface ImportFile {
  fileName: string;
  sheets: ImportSheet[];
}

export interface MergeOptions {
  removeMissing: boolean;
}

export interface MergeSummary {
  added: number;
  updated: number;
  skipped: number;
  removed: number;
}

/** A Chatter @mention on the To-do tab, with whether you've checked it off. */
/** A client opened a proposal: one per deal, newest first. */
export interface ProposalAlert extends ProposalAlertRecord {
  /** The widget contact to call, when one is on that deal or at that company. */
  contactId?: string;
  dealUrl?: string;
}

export interface ProposalAlertsState {
  /** Open alerts (closed ones are left out), newest first. */
  alerts: ProposalAlert[];
  enabled: boolean;
  signedIn: boolean;
  lastCheckAt?: string;
  error?: string;
}

/** A client opened a tracked email: one per email, newest first. The link stays in the main process. */
export interface EmailOpenAlert extends Omit<EmailOpenRecord, "webLink"> {
  /** The email has an Outlook on the web link the widget may open. */
  canOpen: boolean;
}

export interface EmailTrackingState {
  enabled: boolean;
  /** none: no key saved; connected: a key is saved for this service; invalid: the service refused it. */
  connection: "none" | "connected" | "invalid";
  /** The account the key belongs to, as the service names it. */
  email?: string | null;
  trackingReady?: boolean;
  /** Open alerts (closed ones are left out), newest first. */
  alerts: EmailOpenAlert[];
  lastCheckAt?: string;
  error?: string;
  /** Goes up after a check that found new opens, so an open list re-reads. */
  changeSeq: number;
}

/** A tracked email for the opens list (the link stays in the main process). */
export interface TrackedEmailRow extends Omit<TrackedEmail, "webLink"> {
  canOpen: boolean;
}

export type TrackedEmailsResult = { ok: true; emails: TrackedEmailRow[]; fetchedAt: string } | { ok: false; error: string };

/** One file on the Lenders tab, with what the panel needs to draw and act on it. */
export interface LenderBoardFile extends LenderFile {
  /** Days the lender has had it (business or calendar days, per settings). */
  days?: number;
  /** Waiting on the lender too long. */
  stale: boolean;
  /** The submission in Salesforce. */
  url?: string;
  /** The lender rep a follow-up email goes to. */
  rep?: { contactId: string; name: string; email: string; picked: boolean };
  /** Possible reps when there's no single one: you choose. */
  choices: { contactId: string; name: string; company?: string; email: string }[];
  /** The day you last opened a follow-up email for this file. */
  draftOpenedOn?: string;
  /** The client on the deal (a contact in the widget), for Call/Email on approved and items files. */
  clientContactId?: string;
  /** Approved, or the lender asked for items, since you last opened the tab. */
  isNew: boolean;
}

export interface LendersState {
  files: LenderBoardFile[];
  /** Files waiting too long: on the lender, or on you for items. */
  staleCount: number;
  /** New approvals and item requests since you last opened the tab. */
  newCount: number;
  enabled: boolean;
  signedIn: boolean;
  /** "unavailable": this Salesforce has no lender submissions you can see; never shown as "nothing waiting". */
  availability: "ok" | "unavailable" | "unknown";
  reason?: string;
  offersAvailable: boolean;
  fetching: boolean;
  lastFetchAt?: string;
  error?: string;
  staleDays: number;
  dayMode: DayMode;
}

export interface TodoItem extends ChatterTodo {
  doneAt?: string;
  authorEmail?: string;
  authorPhone?: string;
}

export interface TodosState {
  /** Open and done items; dismissed ones are left out. */
  items: TodoItem[];
  openCount: number;
  /** Items you closed with X; they can be brought back. */
  dismissedCount: number;
  signedIn: boolean;
  fetching: boolean;
  lastFetchAt?: string;
  error?: string;
}
