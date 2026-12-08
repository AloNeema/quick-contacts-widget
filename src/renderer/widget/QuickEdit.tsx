import { useState } from "react";
import type { Contact } from "@shared/types";
import { finalizeContactDraft } from "@shared/contactDraft";
import { useContactsStore } from "@renderer/store/useContacts";

/**
 * Edit a contact's numbers, email and note right in its drawer, with the same rules as the full form
 * (Settings › Contacts). A later Microsoft 365 or Salesforce sync only fills blank fields, so what you
 * type here stays.
 */
export function QuickEdit({ contact, onDone }: { contact: Contact; onDone: () => void }) {
  const setContacts = useContactsStore((s) => s.setContacts);
  const showToast = useContactsStore((s) => s.showToast);
  const [mobile, setMobile] = useState(contact.mobilePhone ?? "");
  const [office, setOffice] = useState(contact.phone ?? "");
  const [email, setEmail] = useState(contact.email ?? "");
  const [company, setCompany] = useState(contact.company ?? "");
  const [title, setTitle] = useState(contact.title ?? "");
  const [notes, setNotes] = useState(contact.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const result = finalizeContactDraft({ ...contact, email, company, title, notes }, office, mobile, { keepHue: true });
    if ("error" in result) return setError(result.error);
    setSaving(true);
    try {
      setContacts(await window.contacts.upsertContact(result.contact));
      showToast(`Saved ${contact.name}.`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the contact.");
    } finally {
      setSaving(false);
    }
  };

  const field = (label: string, value: string, set: (v: string) => void, opts: { type?: string; placeholder?: string; autoFocus?: boolean } = {}) => (
    <label className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-muted-foreground">{label}</span>
      <input
        type={opts.type ?? "text"}
        value={value}
        placeholder={opts.placeholder}
        autoFocus={opts.autoFocus}
        onChange={(e) => {
          set(e.target.value);
          setError(null);
        }}
        className="h-7 min-w-0 flex-1 rounded-md border border-foreground/15 bg-transparent px-2 text-xs outline-none focus:border-foreground/40"
      />
    </label>
  );

  return (
    <form
      className="detail-card space-y-1.5 rounded-xl px-2.5 py-2"
      aria-label={`Edit ${contact.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onDone())}
    >
      {field("Cell", mobile, setMobile, { type: "tel", placeholder: "(555) 123-4567", autoFocus: true })}
      {field("Office", office, setOffice, { type: "tel", placeholder: "(555) 123-4567" })}
      {field("Email", email, setEmail, { type: "email" })}
      {field("Company", company, setCompany)}
      {field("Title", title, setTitle)}
      <label className="flex items-start gap-2">
        <span className="w-12 shrink-0 pt-1 text-muted-foreground">Note</span>
        <textarea
          value={notes}
          rows={2}
          onChange={(e) => {
            setNotes(e.target.value);
            setError(null);
          }}
          className="min-w-0 flex-1 resize-y rounded-md border border-foreground/15 bg-transparent px-2 py-1 text-xs outline-none focus:border-foreground/40"
        />
      </label>
      {error ? (
        <p role="alert" className="text-[11.5px] text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-1.5 pt-0.5">
        <button type="submit" className="fu-btn fu-btn-primary" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="fu-btn" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="ml-auto text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => void window.contacts.openSettings("contacts")}>
          All fields…
        </button>
      </div>
    </form>
  );
}
