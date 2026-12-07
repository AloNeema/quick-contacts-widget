import { create } from "zustand";
import { DEFAULT_SETTINGS } from "@shared/defaults";
import type { ClientsState, Contact, EmailTrackingState, M365Status, LendersState, PendingCall, PresenceMap, ProposalAlertsState, SalesforceStatus, Settings, TodosState, UpdateStatus } from "@shared/types";

interface ContactsState {
  ready: boolean;
  contacts: Contact[];
  settings: Settings;
  photosBaseUrl: string;
  version: string;
  platform: string;
  presence: PresenceMap;
  m365: M365Status;
  update: UpdateStatus;
  sf: SalesforceStatus;
  clients: ClientsState;
  todos: TodosState;
  pendingCall: PendingCall | null;
  proposals: ProposalAlertsState;
  tracking: EmailTrackingState;
  lenders: LendersState;
  toast: { id: number; message: string; tone: "info" | "error" } | null;
  hydrate: () => Promise<void>;
  setContacts: (contacts: Contact[]) => void;
  setSettings: (settings: Settings) => void;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  showToast: (message: string, tone?: "info" | "error") => void;
}

let unsubscribe: (() => void) | null = null;
let unsubscribePresence: (() => void) | null = null;
let unsubscribeM365: (() => void) | null = null;
let unsubscribeUpdate: (() => void) | null = null;
let unsubscribeSf: (() => void) | null = null;
let unsubscribeClients: (() => void) | null = null;
let unsubscribeTodos: (() => void) | null = null;
let unsubscribeCall: (() => void) | null = null;
let unsubscribeProposals: (() => void) | null = null;
let unsubscribeTracking: (() => void) | null = null;
let unsubscribeLenders: (() => void) | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useContactsStore = create<ContactsState>((set, get) => ({
  ready: false,
  contacts: [],
  settings: DEFAULT_SETTINGS,
  photosBaseUrl: "",
  version: "",
  platform: "",
  presence: {},
  m365: { configured: false, signedIn: false },
  update: { state: "idle", currentVersion: "", hasToken: false },
  sf: { configured: false, signedIn: false },
  clients: { items: [], newCount: 0, hiddenCount: 0, scanning: false },
  todos: { items: [], openCount: 0, dismissedCount: 0, signedIn: false, fetching: false },
  pendingCall: null,
  proposals: { alerts: [], enabled: false, signedIn: false },
  tracking: { enabled: false, connection: "none", alerts: [], changeSeq: 0 },
  lenders: { files: [], staleCount: 0,
    newCount: 0, enabled: false, signedIn: false, availability: "unknown", offersAvailable: true, fetching: false, staleDays: 2, dayMode: "business" },
  toast: null,
  hydrate: async () => {
    const state = await window.contacts.getState();
    set({ ready: true, contacts: state.contacts, settings: state.settings, photosBaseUrl: state.photosBaseUrl, version: state.version, platform: state.platform });
    unsubscribe?.();
    unsubscribe = window.contacts.onStateChanged((next) => set({ contacts: next.contacts, settings: next.settings }));
    unsubscribePresence?.();
    unsubscribePresence = window.contacts.onPresenceChanged((presence) => set({ presence }));
    unsubscribeM365?.();
    unsubscribeM365 = window.contacts.onM365StatusChanged((m365) => set({ m365 }));
    void window.contacts.getPresence().then((presence) => set({ presence }));
    void window.contacts.m365Status().then((m365) => set({ m365 }));
    unsubscribeUpdate?.();
    unsubscribeUpdate = window.contacts.onUpdateStatusChanged((update) => set({ update }));
    void window.contacts.updateStatus().then((update) => set({ update }));
    unsubscribeSf?.();
    unsubscribeSf = window.contacts.onSfStatusChanged((sf) => set({ sf }));
    void window.contacts.sfStatus().then((sf) => set({ sf }));
    unsubscribeClients?.();
    unsubscribeClients = window.contacts.onClientsChanged((clients) => set({ clients }));
    void window.contacts.getClients().then((clients) => set({ clients }));
    unsubscribeTodos?.();
    unsubscribeTodos = window.contacts.onTodosChanged((todos) => set({ todos }));
    void window.contacts.getTodos().then((todos) => set({ todos }));
    unsubscribeCall?.();
    unsubscribeCall = window.contacts.onPendingCallChanged((pendingCall) => set({ pendingCall }));
    void window.contacts.getPendingCall().then((pendingCall) => set({ pendingCall }));
    unsubscribeProposals?.();
    unsubscribeProposals = window.contacts.onProposalAlertsChanged((proposals) => set({ proposals }));
    void window.contacts.getProposalAlerts().then((proposals) => set({ proposals }));
    unsubscribeTracking?.();
    unsubscribeTracking = window.contacts.onEmailTrackingChanged((tracking) => set({ tracking }));
    void window.contacts.getEmailTracking().then((tracking) => set({ tracking }));
    unsubscribeLenders?.();
    unsubscribeLenders = window.contacts.onLendersChanged((lenders) => set({ lenders }));
    void window.contacts.getLenders().then((lenders) => set({ lenders }));
  },
  setContacts: (contacts) => set({ contacts }),
  setSettings: (settings) => set({ settings }),
  updateSettings: async (patch) => {
    // optimistic for sliders; main echoes the saved value
    set({ settings: { ...get().settings, ...patch } });
    const saved = await window.contacts.setSettings(patch);
    set({ settings: saved });
  },
  showToast: (message, tone = "info") => {
    if (toastTimer) clearTimeout(toastTimer);
    const id = Date.now();
    set({ toast: { id, message, tone } });
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, tone === "error" ? 5000 : 2500);
  },
}));

export function logoSrc(contact: Contact, photosBaseUrl: string, enabled: boolean): string | undefined {
  if (!enabled || !contact.logo) return undefined;
  return `${photosBaseUrl}${encodeURIComponent(contact.logo.fileName)}`;
}

export function photoSrc(contact: Contact, photosBaseUrl: string): string | undefined {
  if (!contact.photo) return undefined;
  if (contact.photo.kind === "url") return contact.photo.url;
  return `${photosBaseUrl}${encodeURIComponent(contact.photo.fileName)}`;
}
