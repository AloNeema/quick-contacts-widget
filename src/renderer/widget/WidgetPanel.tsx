import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AtSign, ChevronRight, Inbox, Landmark, MoreHorizontal, Users, Plus, PanelLeftClose, PanelRightClose, Pin, PinOff, Reply, Search, Settings2, Upload, UserPlus, X } from "lucide-react";
import { ClientsList, type ClientFilter } from "./ClientsList";
import { SortMenu } from "./SortMenu";
import { QuickAdd } from "./QuickAdd";
import { CallLogCard } from "./CallLogCard";
import { ProposalAlertCard, type AlertFocus, type FocusDone } from "./ProposalAlertCard";
import { EmailOpenCard } from "./EmailOpenCard";
import { TodoList } from "./TodoList";
import { LendersList } from "./LendersList";
import type { WidgetTab } from "@shared/ipc";
import { filterContacts, groupsOf, recentContacts } from "@shared/merge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";
import { ContactRow } from "./ContactRow";
import { RecentsStrip } from "./RecentsStrip";
import { DockStrip } from "./DockStrip";
import { ResizeEdge, ResizeGrip } from "./ResizeGrip";
import { useContactReorder } from "@renderer/hooks/useContactReorder";
import { preferredPhone } from "@shared/phone";

function HeaderButton({ label, onClick, active, children }: { label: string; onClick: () => void; active?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          className={cn(
            "header-btn no-drag inline-flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
            active && "text-primary",
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** A tab's count; a dot when the panel is very narrow (the number stays in the tab's label). */
function TabBadge({ count, dot, className }: { count: number; dot: boolean; className: string }) {
  if (count <= 0) return null;
  if (dot) return <span className={cn(className, "h-2 w-2 shrink-0 rounded-full")} aria-hidden />;
  return (
    <span className={cn(className, "min-w-[18px] rounded-full px-1.5 text-center text-[11px] font-semibold leading-[18px]")} aria-hidden>
      {count > 99 ? "99+" : count}
    </span>
  );
}

export function WidgetPanel() {
  const contacts = useContactsStore((s) => s.contacts);
  const settings = useContactsStore((s) => s.settings);
  const photosBaseUrl = useContactsStore((s) => s.photosBaseUrl);
  const toast = useContactsStore((s) => s.toast);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | undefined>(undefined);
  const updateSettings = useContactsStore((s) => s.updateSettings);
  const dock = settings.dock;
  const [dockExpanded, setDockExpanded] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<WidgetTab>("contacts");
  const [clientFilter, setClientFilter] = useState<ClientFilter>("all");
  const clients = useContactsStore((s) => s.clients);
  const m365SignedIn = useContactsStore((s) => s.m365.signedIn);
  const waitingCount = clients.items.filter((i) => i.waitingOnYou).length;
  const todoCount = useContactsStore((s) => s.todos.openCount);
  const lenders = useContactsStore((s) => s.lenders);
  const showLenders = lenders.enabled;
  const lenderCount = lenders.staleCount + lenders.newCount;
  // Everything waiting in the panel: proposal opens and email opens.
  const alertCount = useContactsStore(
    (s) => (s.proposals.enabled ? s.proposals.alerts.length : 0) + (s.tracking.enabled && s.tracking.connection === "connected" ? s.tracking.alerts.length : 0),
  );
  const [alertFocus, setAlertFocus] = useState<AlertFocus | undefined>(undefined);
  // Checked against the latest focus, so a call finishing late can't clear a newer pop-up's focus.
  const alertFocusDone = useCallback<FocusDone>((closed) => setAlertFocus((f) => (f && (!closed || !closed.length || closed.includes(f.id)) ? undefined : f)), []);
  useEffect(() => window.contacts.onShowTab((t) => {
    setTab(t);
    if (dock.enabled) {
      setDockExpanded(true);
      void window.contacts.dockExpand(true);
    }
  }), [dock.enabled]);
  // Narrow widget: Clients, To-do and Lenders become icons and the secondary header buttons (Settings
  // included) fold into a menu, so four tabs with badges fit the default 340px window.
  // Measured: text tabs with badges and four header buttons need ~380px for three tabs and ~520px
  // for four. Below 320px (the widget can be 280px wide) Contacts is an icon and counts are dots.
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Start from the width-based guess, then step down while the tabs still don't fit (big counts,
  // fonts): 0 = text tabs and header buttons, 1 = icon tabs and a ⋯ menu, 2 = Contacts icon and dots.
  const guess = width >= (showLenders ? 530 : 380) ? 0 : width >= 320 ? 1 : 2;
  const [level, setLevel] = useState(guess);
  const tablistRef = useRef<HTMLDivElement>(null);
  const fitKey = `${guess}|${width}|${clients.newCount}|${todoCount}|${lenderCount}|${contacts.length}|${showLenders}`;
  useLayoutEffect(() => setLevel(guess), [fitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = tablistRef.current;
    if (el && level < 2 && el.scrollWidth > el.clientWidth + 1) setLevel(level + 1);
  }, [level, fitKey]);
  const narrow = level >= 1;
  const tiny = level >= 2;
  // Turning the Lenders tab off while it's open shows Contacts at once (and doesn't jump back later).
  const shownTab: WidgetTab = tab === "lenders" && !showLenders ? "contacts" : tab;
  useEffect(() => {
    if (!showLenders && tab === "lenders") setTab("contacts");
  }, [showLenders, tab]);
  // Narrow: tighter tabs, so four tabs with three badges still clear the header buttons.
  const tabBase = cn("no-drag title-display flex h-7 shrink-0 items-center whitespace-nowrap rounded-lg text-[14px] transition-colors", narrow ? "gap-1 px-1" : "gap-1.5 px-1.5");
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  // The ⋯ menu closes on a click outside it or Esc, not only when the pointer leaves it.
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Stop here so the search box's Esc (which hides the widget) doesn't also run.
        e.preventDefault();
        e.stopPropagation();
        setMoreOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [moreOpen]);
  const [quickAdd, setQuickAdd] = useState(false);
  const quickAddRef = useRef<HTMLButtonElement>(null);
  const closeQuickAdd = useCallback(() => {
    setQuickAdd(false);
    requestAnimationFrame(() => quickAddRef.current?.focus());
  }, []);
  const openWaiting = () => {
    setClientFilter("waiting");
    setTab("clients");
  };
  const expandDock = (contactId?: string) => {
    if (contactId) {
      setTab("contacts");
      setOpenId(contactId);
    }
    if (!dock.enabled || dockExpanded) return;
    setDockExpanded(true);
    void window.contacts.dockExpand(true);
  };
  const collapseDock = () => {
    setMoreOpen(false);
    setAlertFocus(undefined);
    setDockExpanded(false);
    void window.contacts.dockExpand(false);
  };
  useEffect(() => {
    if (!dock.enabled) setDockExpanded(false);
  }, [dock.enabled]);
  const toggleDock = () => {
    setDockExpanded(false);
    void updateSettings({ dock: { ...dock, enabled: !dock.enabled } });
  };
  const searchRef = useRef<HTMLInputElement>(null);
  const showToast = useContactsStore((s) => s.showToast);

  // The "client opened a proposal" pop-up was clicked: open the panel on that alert.
  useEffect(
    () =>
      window.contacts.onProposalReveal((id) => {
        setAlertFocus({ id, known: Object.fromEntries(useContactsStore.getState().proposals.alerts.map((a) => [a.id, a.lastViewedAt])) });
        if (dock.enabled) {
          setDockExpanded(true);
          void window.contacts.dockExpand(true);
        }
      }),
    [dock.enabled],
  );

  // A pop-up for several email opens was clicked: open the panel, where the open card lists them.
  useEffect(
    () =>
      window.contacts.onEmailOpenReveal(() => {
        if (dock.enabled) {
          setDockExpanded(true);
          void window.contacts.dockExpand(true);
        }
      }),
    [dock.enabled],
  );

  useEffect(
    () =>
      window.contacts.onFocusSearch(() => {
        setTab("contacts");
        setQuery("");
        if (dock.enabled) {
          setDockExpanded(true);
          void window.contacts.dockExpand(true);
        }
        requestAnimationFrame(() => searchRef.current?.focus());
      }),
    [dock.enabled],
  );
  const compact = settings.appearance.density === "compact";
  const acrylic = settings.appearance.acrylic && ["win32", "darwin"].includes(useContactsStore.getState().platform);

  const groups = useMemo(() => groupsOf(contacts), [contacts]);
  const activeGroup = group && groups.includes(group) ? group : undefined;
  const visible = useMemo(() => filterContacts(contacts, query, activeGroup, settings.sort), [contacts, query, activeGroup, settings.sort]);
  const reorder = useContactReorder(visible, settings.sort);
  const pinnedCount = visible.filter((c) => c.pinned).length;
  const showPinnedDivider = pinnedCount > 0 && !query;
  const recents = useMemo(() => recentContacts(contacts, 6), [contacts]);

  if (dock.enabled && !dockExpanded) {
    return (
      <div className="h-full w-full">
        <DockStrip contacts={visible} photosBaseUrl={photosBaseUrl} side={dock.side} alertCount={alertCount} onExpand={expandDock} onUndock={toggleDock} />
      </div>
    );
  }

  return (
    <div className={cn("h-full w-full", acrylic || dock.enabled ? "p-0" : "p-2")}>
      <div className="glass-panel flex h-full w-full flex-col">
        {/* Header: the only drag region */}
        {/* z-40: the header's ⋯ menu drops over the search row (z-30) and lists; at z-10 they covered it and took its clicks. */}
        <header className={cn("relative z-40 flex items-center gap-2 px-3.5 pb-1.5 pt-3.5", dock.enabled ? "no-drag" : "drag")}>
          {/* overflow-hidden lets the fit check measure; the padding (offset by negative margins) keeps focus rings and badge glows inside it. */}
          <div ref={tablistRef} className={cn("-my-1 -ml-3 -mr-1 flex min-w-0 flex-1 items-center overflow-hidden py-1 pl-3 pr-1", narrow ? "gap-0.5" : "gap-1")} role="tablist">
            <span className="status-dot mr-1 h-2 w-2 shrink-0 rounded-full" aria-hidden />
            <button
              type="button"
              role="tab"
              aria-selected={shownTab === "contacts"}
              aria-label={tiny ? `Contacts, ${contacts.length}` : undefined}
              title={tiny ? "Contacts" : undefined}
              onClick={() => setTab("contacts")}
              className={cn(tabBase, shownTab === "contacts" ? "text-foreground/95" : "text-muted-foreground hover:text-foreground")}
            >
              {tiny ? <Users className="h-4 w-4" aria-hidden /> : "Contacts"} {narrow ? null : <span className="text-[11px] tabular-nums text-muted-foreground">{contacts.length}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={shownTab === "clients"}
              aria-label={clients.newCount ? `Clients, ${clients.newCount} new since you last looked` : "Clients"}
              title={narrow ? "Clients: people outside the company who emailed you" : undefined}
              onClick={() => setTab("clients")}
              className={cn(tabBase, shownTab === "clients" ? "text-foreground/95" : "text-muted-foreground hover:text-foreground")}
            >
              {narrow ? <Inbox className="h-4 w-4" aria-hidden /> : "Clients"}
              <TabBadge count={clients.newCount} dot={tiny} className="due-badge text-white" />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={shownTab === "todos"}
              aria-label={todoCount ? `To-do, ${todoCount} open Chatter mentions` : "To-do"}
              title="To-do: Chatter posts that @mention you"
              onClick={() => setTab("todos")}
              className={cn(tabBase, shownTab === "todos" ? "text-foreground/95" : "text-muted-foreground hover:text-foreground")}
            >
              {narrow ? <AtSign className="h-4 w-4" aria-hidden /> : "To-do"}
              <TabBadge count={todoCount} dot={tiny} className="due-badge text-white" />
            </button>
            {showLenders ? (
              <button
                type="button"
                role="tab"
                aria-selected={shownTab === "lenders"}
                aria-label={lenderCount ? `Lenders, ${lenderCount} file${lenderCount === 1 ? "" : "s"} waiting too long` : "Lenders"}
                title="Lenders: your files out with lenders"
                onClick={() => setTab("lenders")}
                className={cn(tabBase, shownTab === "lenders" ? "text-foreground/95" : "text-muted-foreground hover:text-foreground")}
              >
                {narrow ? <Landmark className="h-4 w-4" aria-hidden /> : "Lenders"}
                <TabBadge count={lenderCount} dot={tiny} className="stale-badge" />
              </button>
            ) : null}
          </div>
          {narrow ? (
            <div ref={moreRef} className="relative">
              <HeaderButton label="More window options" active={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
                <MoreHorizontal className="h-3.5 w-3.5" />
              </HeaderButton>
              {moreOpen ? (
                <div role="menu" className="menu-glass no-drag absolute right-0 top-8 z-40 w-44 rounded-xl p-1 animate-fade-up" onMouseLeave={() => setMoreOpen(false)}>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => (setMoreOpen(false), void window.contacts.toggleAlwaysOnTop())}>
                    {settings.alwaysOnTop ? <Pin className="h-3.5 w-3.5 fill-current" /> : <PinOff className="h-3.5 w-3.5" />} {settings.alwaysOnTop ? "Unpin from top" : "Keep on top"}
                  </button>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => (setMoreOpen(false), toggleDock())}>
                    {dock.side === "right" ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />} {dock.enabled ? "Undock" : `Dock to ${dock.side} edge`}
                  </button>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => (setMoreOpen(false), void window.contacts.openSettings())}>
                    <Settings2 className="h-3.5 w-3.5" /> Settings
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <>
              <HeaderButton label={settings.alwaysOnTop ? "Unpin from top" : "Keep on top"} active={settings.alwaysOnTop} onClick={() => void window.contacts.toggleAlwaysOnTop()}>
                {settings.alwaysOnTop ? <Pin className="h-3.5 w-3.5 fill-current" /> : <PinOff className="h-3.5 w-3.5" />}
              </HeaderButton>
              <HeaderButton label={dock.enabled ? "Undock" : `Dock to ${dock.side} edge`} active={dock.enabled} onClick={toggleDock}>
                {dock.side === "right" ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
              </HeaderButton>
            </>
          )}
          {narrow ? null : (
            <HeaderButton label="Settings" onClick={() => void window.contacts.openSettings()}>
              <Settings2 className="h-3.5 w-3.5" />
            </HeaderButton>
          )}
          <HeaderButton label={dock.enabled ? "Collapse to contact bar" : "Hide (reopen from the tray)"} onClick={dock.enabled ? collapseDock : () => void window.contacts.hideWidget()}>
            <X className="h-3.5 w-3.5" />
          </HeaderButton>
        </header>

        {shownTab === "lenders" ? (
          <LendersList compact={compact} />
        ) : shownTab === "todos" ? (
          <TodoList compact={compact} />
        ) : shownTab === "clients" ? (
          <ClientsList photosBaseUrl={photosBaseUrl} compact={compact} filter={clientFilter} onFilterChange={setClientFilter} />
        ) : (
        <>
        {/* Search */}
        <div className="relative z-30 flex items-center gap-1.5 px-3 pb-2">
          <div className="no-drag glass-inset relative min-w-0 flex-1 rounded-xl">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (query) setQuery("");
                  else void window.contacts.hideWidget();
                } else if (e.key === "Enter" && query && visible[0]) {
                  const c = visible[0];
                  const action = e.altKey ? "sms" : "call";
                  const number = preferredPhone(c, action);
                  if (e.shiftKey && c.email) void window.contacts.email(c.email, c.id).then((r) => !r.ok && showToast(r.error, "error"));
                  else if (number) void window.contacts.dial({ action, phone: number.phone, contactId: c.id }).then((r) => { if (!r.ok) showToast(r.error, "error"); else if (r.message) showToast(r.message); });
                  else if (c.email) void window.contacts.email(c.email, c.id).then((r) => !r.ok && showToast(r.error, "error"));
                }
              }}
              placeholder="Search name, company, number…"
              className="h-8 w-full rounded-xl bg-transparent pl-8 pr-3 text-[13px] text-foreground placeholder:text-muted-foreground/80 focus:outline-none"
            />
          </div>
          <SortMenu value={settings.sort} onChange={(sort) => void updateSettings({ sort })} />
          <button
            ref={quickAddRef}
            type="button"
            aria-label="Add a contact from an email signature"
            title="Add a contact from an email signature"
            onClick={() => setQuickAdd(true)}
            className="no-drag glass-inset inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:text-foreground"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        {/* Answer "who's waiting on me?" from the first screen, and jump straight to those records. */}
        {m365SignedIn && waitingCount > 0 && !query ? (
          <div className="relative z-10 px-3 pb-2">
            <button type="button" onClick={openWaiting} className="waiting-banner no-drag flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left">
              <Reply className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                {waitingCount} {waitingCount === 1 ? "client is" : "clients are"} waiting on your reply
              </span>
              <span className="flex shrink-0 items-center text-[12px] font-medium opacity-90">
                Review <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </span>
            </button>
          </div>
        ) : null}
        {groups.length > 0 ? (
          <div className="no-drag relative z-10 flex gap-1.5 overflow-x-auto px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {[undefined, ...groups].map((g) => (
              <button
                key={g ?? "__all"}
                type="button"
                onClick={() => setGroup(g)}
                className={cn(
                  "chip inline-flex h-7 shrink-0 items-center rounded-full px-2.5 text-[11px] font-medium transition-colors",
                  activeGroup === g ? "chip-active" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {g ?? "All"}
              </button>
            ))}
          </div>
        ) : null}
        {recents.length > 0 && !query && !activeGroup ? <RecentsStrip contacts={recents} photosBaseUrl={photosBaseUrl} /> : null}

        {/* List */}
        <div className="relative z-10 min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
          {contacts.length === 0 ? (
            <EmptyState />
          ) : visible.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">{query ? <>No matches for “{query}”.</> : <>Nobody in {activeGroup}.</>}</p>
          ) : (
            <ul>
              {visible.map((c, i) => (
                <Fragment key={c.id}>
                  {i === pinnedCount && showPinnedDivider ? (
                    <li className="mx-2.5 my-1.5 h-px bg-foreground/10" role="separator" />
                  ) : null}
                  {/* ContactRow renders its own <li>. */}
                  <ContactRow contact={c} photosBaseUrl={photosBaseUrl} compact={compact} open={openId === c.id} onToggle={() => setOpenId(openId === c.id ? null : c.id)} reorder={reorder} />
                </Fragment>
              ))}
            </ul>
          )}
        </div>
        </>
        )}

        <ProposalAlertCard focus={alertFocus} onFocusDone={alertFocusDone} />
        <EmailOpenCard />
        <CallLogCard />

        {toast ? (
          <div
            role="status"
            className={cn(
              "toast-glass no-drag absolute inset-x-3 bottom-3 z-20 rounded-xl border px-3 py-2 text-xs animate-fade-up",
              toast.tone === "error" ? "border-destructive/40 bg-destructive/85 text-destructive-foreground" : "border-white/10 bg-card/70 text-foreground",
            )}
          >
            {toast.message}
          </div>
        ) : null}

        {quickAdd ? <QuickAdd onClose={closeQuickAdd} /> : null}

        {/* Resize from the inner edge: docked to the right, the panel grows leftwards. */}
        <ResizeEdge side={dock.enabled && dock.side === "right" ? "left" : "right"} />
        <ResizeGrip side={dock.enabled && dock.side === "right" ? "left" : "right"} />
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="no-drag flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
        <UserPlus className="h-6 w-6" />
      </div>
      <p className="text-sm font-medium">No contacts yet</p>
      <p className="text-xs text-muted-foreground">Import an Excel or CSV list, or add people one at a time in Settings.</p>
      <div className="mt-1 flex gap-2">
        <button
          type="button"
          onClick={() => void window.contacts.openSettings("import")}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow hover:bg-primary/90"
        >
          <Upload className="h-3.5 w-3.5" /> Import spreadsheet
        </button>
        <button
          type="button"
          onClick={() => void window.contacts.openSettings("contacts")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/15 px-3 py-1.5 text-xs font-medium hover:bg-foreground/10"
        >
          Add manually
        </button>
      </div>
    </div>
  );
}
