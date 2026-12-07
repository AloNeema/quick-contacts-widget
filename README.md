# QCF Contacts desktop widget

A transparent, frameless Windows widget that floats on your desktop with your key work contacts and one-click **Call**, **Text** and **Email** actions. Contacts come from an Excel/CSV import or are typed in by hand; everything lives on your PC (no server, no accounts).

![icon](resources/icon.png)

## Paste an email signature

Version 0.1.4-beta.4 adds **Settings → Contacts → Paste signature**. Copy one person's signature text from Outlook, paste it, and choose **Review contact**. Name, title, company, email, labeled Office/Cell numbers, website and LinkedIn are suggested locally; edit everything and choose the call/text stars before **Add contact**. Ambiguous numbers and possible existing contacts are flagged. Fax numbers are excluded; extensions go in Notes. Nothing is saved by parsing or canceling, and existing contacts are never merged automatically. Image-only signatures and non-US-format numbers need manual entry. No AI service or API key is required. See [signature import](docs/SIGNATURE-IMPORT.md).

For a faster path, click **+** next to the widget's search box. Paste the signature and the details fill in right there; fix anything that looks off and click **Add contact**. Esc cancels. The quick sheet skips photos and call/text stars (defaults apply); use **Settings → Contacts** to change those afterward.

**Export to Google, Outlook or a phone:** Settings → Contacts → **Export** saves every contact as a vCard (`.vcf`) file with name, title, company, email, Office/Cell numbers, website, LinkedIn, group and notes. In Google Contacts choose **Import** and pick the file; Outlook, iPhone and Mac Contacts open it too. It is a one-time copy, so export again after adding contacts (Google's **Merge & fix** cleans up any duplicates from re-importing).

## Talkdesk preview

Version 0.1.4-beta.3 simplifies **Talkdesk** to **Copy for call** and **Copy for text**. Paste the starred number into Workspace Desktop. No browser page is opened and copying does not update contact history. Settings → General now includes **Save backup**, **Restore backup**, automatic checkpoints and **Copy setup from regular app** in previews. Backups preserve Microsoft app ID/tenant, Salesforce consumer key, contacts, preferences, images and Clients hide/not-client choices. Sign-ins and the updater token are not exported. Preview builds use a separate **QCF Contacts Preview** profile, leave the regular app's OS startup setting unchanged and are updated manually. Use the portable preview for testing; the installer still shares the regular app's identity. See [setup and testing](docs/TALKDESK-PILOT.md).

If Talkdesk Workspace is your computer's default calling app, choose **Settings → Call & Text → Talkdesk app** instead: **Call** opens the number in Talkdesk through its `tel:` link, and **Copy for text** copies the texting number to paste into a new Talkdesk SMS. Talkdesk doesn't register a link for starting texts, so an `sms:` link would open a different app.

## What it does

- Glass panel you drag anywhere; remembers position and size; hides to the tray instead of closing; optional *Keep on top* and *Start with Windows*.
- Hover a contact to reveal Call / Text / Email (and LinkedIn when a profile URL is saved). Search by name, company, email or number. Pinned contacts stay on top.
- **Call & Text providers**: RingCentral app (`rcapp://` links), Windows Phone Link (`tel:` / `sms:`), the Windows default app, or your own link templates.
- **Import**: pick an `.xlsx`, `.xls` or `.csv`; the column mapping is guessed from headers (Name, Title, Company, Email, Phone, LinkedIn, Photo URL) and can be corrected before importing. Re-imports match on email, then phone, and keep photos, pins and order. Rows missing both phone and email are skipped.
- **Photos and company logos**: drop an image on a contact, pick a file, or paste an image URL. Without a photo, the widget shows the company's website logo, taken from the work email domain (or a Website column/field) and cached per company; personal addresses like Gmail fall back to coloured initials. Toggle or refresh under Settings › Appearance. LinkedIn does not allow fetching other people's photos, so for a LinkedIn picture right-click it in the browser, *Copy image address*, and paste the URL (or save it and drop the file).
- **Appearance**: liquid-glass panel with Windows 11 acrylic blur (on by default), dark/light, accent colour, opacity, blur and density.
- **Microsoft 365**: sign in once with your own Azure app registration; sync pulls photos, titles and companies for anyone with a work email from the company directory and your Outlook contacts, and shows Teams presence dots. Never overwrites a photo you set yourself.
- **Summon hotkey**: `Ctrl+Shift+C` (configurable) pops the widget up with search focused. Type a name, `Enter` calls the top match, `Alt+Enter` texts, `Shift+Enter` emails, `Esc` hides.
- **Recent strip**: the six people you most recently called, texted or emailed, one click away above the list.
- **Groups and notes**: a Group column (Lenders, Brokers, Internal…) becomes filter chips; a Notes column or the edit form adds a one-line note shown on hover. Rows also show when you last contacted someone.
- **Click to copy**: hover a row and click the phone or email to copy it.
- **Auto-update**: checks GitHub Releases, downloads in the background and installs on quit.
- **Context drawer**: click a row to see the person's note, your most recent email with them and your next meeting together (from Outlook via the Microsoft 365 sign-in), with one-click open in Outlook or join in Teams.
- **Salesforce**: connect your own Connected App; sync links contacts by email to Salesforce Contacts or Leads. Under each name: the QCF Offer Tool's offer step (Offer Pitched / Accepted) or the deal stage, then, where the org uses the MCA app's lender records, the best usable offer and the lenders ("Offer Pitched · best $50k of 2 · 4 lenders, 1 declined"); the offer step shows only while the deal is Approved, since that's when the Offer Tool keeps it current. An offer is usable only by the Offer Tool War Room's rule: its lender submission is Approved or Contracts, it is from that same lender (both sides name the lender), it has an approval date and it isn't Rejected, Removed or Revision. Opening a row lists up to five open deals (nearest close date first) with their usable offers (best first, with payback, term, payment and factor), other offers marked not usable with their status, and every lender's status. Fields or objects the org doesn't have are skipped; a failed lender read keeps what was shown before and says so in the drawer, and lender records you can no longer see are dropped.
- **Team contact list**: one Excel file in OneDrive that every teammate's widget reads through their own Microsoft 365 sign-in, every 30 minutes (Settings › Microsoft 365 › Team contact list). Whoever keeps the list uses **Export contacts to Excel** (or Settings › Contacts › Excel), saves the file in OneDrive and shares a view link with the company; everyone pastes that link once and approves the one-time Microsoft prompt to read shared files (Files.Read.All, delegated). People the list adds are removed again when they leave the file; people you already had are only linked, and your pins, notes and photos are never overwritten. An empty or unreadable file changes nothing. Removing the link keeps everyone as your own contacts.
- **Log the call**: after you call someone from the widget (including Talkdesk "Copy for call"), a card asks how it went. Pick Spoke, No answer, Voicemail, Wrong number or one of the others under More, add a note and optionally a follow-up day, then Save to Salesforce. The widget writes a completed call task on the person's Salesforce Contact (on their open deal) or Lead, in the same format as the QCF Offer Tool's Today tab, plus an open follow-up task if you picked one. A save that times out is checked before it is retried, so a call is never logged twice. People not linked to Salesforce get a short note instead. Turn it off in Settings › Salesforce › Log my calls.
- **Proposal opened alerts**: when a client opens a proposal you sent from the QCF Offer Tool, a pop-up says "Dana just opened the proposal", and the widget shows a card with **Call Dana** and **Open deal** (the docked strip shows a count). It reads the Offer Tool's "Proposal link opened" Chatter post on your Salesforce deals, checking every minute while your computer is awake and unlocked, with the same Salesforce sign-in; nothing new to connect. At most one pop-up per deal per hour; opens from more than 10 minutes ago (say, while the PC was asleep) wait quietly in the card. Calling from the card closes that alert, X closes it, and a later open brings it back. Only proposals linked to a deal you own are covered. Settings › Salesforce has the on/off switch, **Pop-ups only during work hours** (Mon–Fri, 8am–6pm) and **Do not disturb** (also in the tray menu).
- **Email open alerts**: send a client email from Outlook with the QCF add-in's **Track** on, and when the client's mail app loads it a pop-up says "Opened: *subject*" with who it went to and where it was opened ("via Gmail" or "via Yahoo" when their image proxy fetched it, so no location). The widget shows a card like proposal alerts and follows the same rules: checked every minute while your computer is awake and unlocked, only opens from the last 10 minutes pop up, at most one pop-up per email per hour, and **Do not disturb** and **Pop-ups only during work hours** apply. Your own opens, coworkers, security scanners and quoted copies are ignored. Clients tab › **Email opens** lists your tracked emails from the last 30 days with how often each was opened; "maybe" counts mail apps that load images early. Turn it on in Settings › Microsoft 365 › **Email open tracking** and paste your personal tracking key from the QCF Offer Tool: it is checked with the tracking service, stored encrypted on this PC, never shown again and not included in backups. With Microsoft 365 signed in, Sent Items from the last two days are read every 10 minutes to tell the tracking service the subject and recipients of tracked emails (Mail.Read, already granted). An open means the email's images loaded. Some apps block images and Apple Mail loads them early, so treat it as a signal.
- **Lenders tab** (bank icon in a narrow panel): every file you have out with a lender on your open Salesforce deals, oldest wait first. It reads the MCA app's lender submissions and offers the way the Offer Tool's War Room does, refreshed every 5 minutes. Each row shows the merchant, lender, status and how long the lender has had it, counted from the later of the submit date and the last status date. Files still in underwriting turn amber after 2 business days (weekends and bank holidays skipped), with a count on the tab and in the tray menu. "Needs your items" files never turn amber, and approved files show the best usable offer. **Nudge** opens a follow-up email to the lender's rep in your mail app, pre-filled with the merchant and submit date, for you to review and send. The rep is a contact in a "Lenders" group linked to that lender in Salesforce; otherwise you choose one, and the widget can remember the choice for that lender. Opening a follow-up resets the amber clock. Settings › Salesforce: on/off, the number of days, and business or calendar days.
- **To-do tab** (@ icon): every Chatter post or reply where someone @mentions you, newest first, refreshed every 5 minutes while Salesforce is connected. Each item shows who tagged you, what they wrote and which record it's on, with Reply (posts a Chatter comment), Open in Salesforce, and Call/Email for the person who tagged you. Check an item off when it's handled, or close it with **X** to ignore it (closed items can be brought back from the bottom of the list); the select button picks several at once to check off or clear together; Chatter has no "done" state, so checked items are remembered on this PC (Done section, with undo). Optional: Settings › Salesforce › **Like the post when I check off a to-do** so the person sees it was handled. Only mentions in the most recent posts and their inline replies are picked up; checked-off items older than 90 days are cleared.
- **Clients tab**: reads your Outlook Inbox and Sent Items (last 60 days by default, every 15 minutes) and lists people outside the company who look like clients, newest contact first. Anyone in Salesforce as a Contact or open Lead counts automatically; otherwise it takes two or more of: replied to your email, sent attachments, emailed more than once, or a back-and-forth. Coworkers, your lender list (Settings, plus any contact in a "Lenders" group), no-reply senders, newsletters and calendar replies never appear. Each row shows why, flags "Waiting on you" when they wrote last, and has Reply, Call, Keep (add to contacts) and an X to remove them (they return only if they email again; "Not a client" hides them for good). The tab badge counts clients added since you last opened it. **Clear all** (next to the last-checked time) empties the list in one step, or just the clients matching the current search or filter; Undo brings them back, and anyone cleared returns only if they email you again.
- **Sort**: the sort button beside search orders the list by your own order, A to Z, recently contacted, or most contacted (calls, texts and emails from the widget). Pinned contacts stay on top.
- **Dock mode**: collapse to a slim strip of avatars on the left or right screen edge. Click the expand arrow to open the panel, or an avatar to open that contact’s details. Hovering never expands it; click **Collapse to contact bar** to shrink it again. The search hotkey and tray Clients command also open the panel. On Windows the docked strip also reserves its screen edge like the taskbar (Settings → Appearance → **Keep other windows beside the dock**, on by default): maximized and snapped windows stop where the dock begins. Windows that aren't maximized stay where they are until you maximize or snap them; the expanded panel still opens over other windows, and hiding, undocking or quitting gives the space back. macOS has no equivalent, so there the dock simply stays on top.

## macOS (Apple Silicon and Intel)

The same app builds for macOS: the CI workflow produces a `.dmg` and `.zip` for `arm64` (M-series) and `x64`. It runs as a menu-bar app (no Dock icon), uses macOS vibrancy for the glass, `⌘⇧C` as the summon hotkey, and the *FaceTime & Messages* dialer preset (`tel:` / `sms:`); RingCentral's Mac app understands the same `rcapp://` links.

Builds are ad-hoc signed (free, no Apple account) unless you add an Apple Developer certificate (`CSC_LINK` / `CSC_KEY_PASSWORD`, plus `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` for notarization) to the workflow secrets. Apple Silicon Macs refuse to run an app whose signature is broken, so earlier unsigned builds did nothing when opened; CI now verifies the signature and launches the packaged arm64 app.

Installing an ad-hoc signed build:

1. Open the `.dmg` for your Mac (`arm64` for M-series, `x64` for Intel) and drag **QCF Contacts** into **Applications**.
2. Open it once. macOS says it can't verify the developer; choose **Done**, then go to **System Settings › Privacy & Security**, scroll down and click **Open Anyway** (on macOS 14 and earlier, **right-click › Open** also works). Alternatively, in Terminal: `xattr -dr com.apple.quarantine "/Applications/QCF Contacts.app"`.
3. Look for the icon in the menu bar (top right); there is no Dock icon. `⌘⇧C` shows the panel.

macOS auto-update requires a Developer ID signed and notarized build, so until then Mac users update by downloading the new dmg.

To build locally on a Mac: `npm install`, `npm run dev`, or `npx electron-vite build && npx electron-builder --mac`.

## Run it on your Windows PC

Prerequisites: [Node.js 22](https://nodejs.org) (the installer includes npm). No Rust, no Visual Studio.

```powershell
npm install
npm run dev          # launches the widget with hot reload
```

Build an installer and a portable exe (both land in `release\`):

```powershell
npm run dist:win
```

`QCF Contacts-<version>-x64.exe` is the installer; `QCF Contacts-<version>-portable.exe` runs without installing. The GitHub Actions `CI` workflow builds the same artifacts on `windows-latest` and `macos-latest` for every push.

The widget's data (`state.json` and the `photos/` folder) is in `%APPDATA%\QCF Contacts\`. Delete that folder to reset the app.

## Setting up Call and Text

| Provider | What to install / configure |
| --- | --- |
| RingCentral app | Install and sign in to the RingCentral desktop app. The widget opens `rcapp://r/call?number=…` and `rcapp://r/sms?type=new&number=…` ([RingCentral URI schemes](https://developers.ringcentral.com/guide/basics/uri-schemes)). |
| Phone Link | Pair your phone in **Phone Link**, then in **Settings › Apps › Default apps › Phone Link** make it the default for the `TEL` and `SMS` link types. If no app handles `sms:`, the widget copies the number to the clipboard and tells you. |
| Windows default | Whatever app owns `tel:` / `sms:` today (Teams, Zoom Phone, Skype…). |
| Custom | Any templates using `{e164}` (+15551234567), `{digits}` (15551234567) or `{national}` (5551234567). Only the scheme you type is allowed to open. |

Email always uses `mailto:` and opens your default mail app (Outlook).

## Microsoft 365 setup (one time)

1. In the Azure portal open **Microsoft Entra ID › App registrations › New registration**. Name it "QCF Contacts", pick *Accounts in this organizational directory only*, and register.
2. **Authentication › Add a platform › Mobile and desktop applications**, tick `http://localhost`, and set *Allow public client flows* to **Yes**.
3. Copy the **Application (client) ID** into Settings › Microsoft 365, save, then **Sign in with Microsoft**. The delegated permissions (User.Read, User.ReadBasic.All, Contacts.Read, People.Read, Presence.Read.All, Mail.Read, Calendars.Read) are consented at sign-in; none need an admin.
4. Click **Sync now**. Re-run it whenever people change roles; presence refreshes on its own every 45 seconds while the widget is signed in.

Tokens are cached in `%APPDATA%\QCF Contacts\m365-token-cache.bin`, encrypted with Windows DPAPI.

## Salesforce setup (one time)

1. **Setup › App Manager › New Connected App**, enable OAuth settings, callback URL exactly `http://localhost:48217/callback`.
2. Scopes: *Manage user data via APIs (api)*, *Perform requests at any time (refresh_token, offline_access)*, *Access unique identifiers (openid)*. Tick **Require Proof Key for Code Exchange (PKCE)** and untick **Require Secret for Web Server Flow**.
3. Paste the **Consumer Key** into Settings › Salesforce, set the login URL to your My Domain (or `https://login.salesforce.com`), save, then **Connect Salesforce** and **Sync now**.

The widget only reads Contacts, Leads, Accounts and Opportunities with your own user's permissions. Tokens are stored encrypted in `%APPDATA%\QCF Contacts\salesforce-tokens.bin`.

## Releasing an update

First complete the [native acceptance gates](docs/TALKDESK-PILOT.md#native-acceptance-gates-before-a-stable-release) for the final candidate. Update `version` in both `package.json` and `package-lock.json`, obtain fresh green CI, then merge and run the **Release** workflow from the Actions tab when release creation is approved. It builds on Windows and uploads the installer, portable exe and `latest.yml` to a **draft** release tagged `v<version>`; publish the draft and installed widgets pick it up within six hours (or via *Check now*). While the repository is private, each PC needs a fine-grained personal access token with read-only *Contents* permission pasted once under Settings › General › Private repository token; it is stored encrypted on that PC.

## Spreadsheet format

Any sheet with a header row works. Recognised header words (case-insensitive): *name / full name / contact*, *first*, *last*, *title / position / role*, *company / business / account / lender*, *email*, *phone / mobile / cell / direct*, *group / tag / category*, *notes / comments*, *linkedin*, *photo / headshot / avatar*. Phone numbers are stored as US E.164 (`+1XXXXXXXXXX`). A row needs a name plus an email or phone.

## Development

```
npm run typecheck   # main + renderer
npm test            # vitest: import mapping, merge rules, groups, recents, dial URI building
npm run lint
npm run build       # electron-vite bundles into out/
```

Layout: `src/main` (Electron main: windows, tray, JSON store, photos, spreadsheet reading, Microsoft 365 sync and Outlook context, Salesforce, hotkey, dock layout, updater, IPC), `src/preload` (typed `window.contacts` bridge), `src/renderer` (React UI: `widget/` and `settings/`), `src/shared` (data model and pure logic used by both sides, with tests). The selected icon is Blue Reach; artwork masters and alternatives are in `resources/icon-options`. Windows ICO files include sizes from 16 through 256 pixels. Runtime tray/window images are shipped with `extraResources`. The old `scripts/make-icons.mjs` is a legacy fallback generator; running it replaces the selected artwork.

Security posture: context isolation on, node integration off, a CSP in `index.html`, every IPC payload validated with zod in the main process, and `shell.openExternal` limited to `tel:`, `sms:`, `mailto:`, `rcapp:`, `msteams:`, `callto:`, `sip:`, `https://linkedin.com` and the scheme of a custom template.

This is a standalone desktop app. It does not depend on the QCF Offer Tool web app; it talks to Microsoft 365, Salesforce and your dialer directly. Optional email open tracking reads the QCF tracking service with your personal tracking key.

## Automatic contact syncing (0.1.4-beta.6)

Connected Microsoft 365 and Salesforce accounts sync shortly after launch or sign-in, every 30 minutes while the app is running (including in the tray), and shortly after the computer resumes from sleep. Sync now remains available; concurrent manual and automatic requests share the same in-flight operation. A temporary failure is retried on the next scheduled refresh. The Clients inbox scan keeps its separate 15-minute schedule. Quit stops syncing; an expired or revoked login can still require signing in again. No new app IDs, permissions or backup format changes are required.

## Readable Clients and record shortcuts (0.1.4-beta.7)

Dark and acrylic panel backgrounds now use valid color values with a minimum 86% opacity; new setups default to 90%. Solid menus and inline client options prevent text from other rows showing through. The opacity slider reports the effective value for older low-opacity settings.

Clients show a two-line preview of the latest email. Click the subject or preview to read the whole email in the widget: sender, recipients, attachment names and the newest message, with earlier messages one click away. Reply and Open in Outlook sit at the bottom; Esc goes back. On Windows these use Classic Outlook and fall back to Outlook on the web (or a new email) when it isn't available. The ⋯ menu still opens the message in Outlook directly.

To read more at once, drag the panel's edge or corner grip to make it wider. Docked to the right edge, the grip and edge handle sit on the left and the panel grows into the screen; the docked width is remembered. Salesforce buttons open matched Contacts or Leads, including inbox clients not yet saved to the widget. Inbox-only record shortcuts appear after the next inbox scan. Existing contact detail cards also offer the Salesforce shortcut before deal loading finishes.

## Classic Outlook desktop opening (0.1.4-beta.8)

On Windows, clicking a Clients email subject opens the actual message in Classic Outlook; Reply opens its reply editor without sending. This uses Graph ID translation and Outlook's existing-item API, matching the signed-in mailbox to an Outlook account. Follow-ups to sent messages use Reply All to retain the conversation participants. Keep the same Microsoft account connected in both apps.

New Outlook does not support this Classic Outlook automation path. The three-dot options retain an explicit Open email in browser action. Other platforms continue to use the web link. After upgrading, the next inbox scan adds message IDs needed for desktop opening. A moved message or unavailable Classic Outlook profile produces a retry message rather than silently opening a different email or a browser.
