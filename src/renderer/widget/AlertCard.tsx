import { useState, type ReactNode } from "react";
import { ChevronDown, X, type LucideIcon } from "lucide-react";
import { relativeTime } from "@shared/merge";
import { cn } from "@renderer/lib/utils";

/**
 * The alert card at the bottom of the panel (proposal views, email opens): the top alert with its
 * actions and X, and the rest folded under "N more" with "Close all".
 */
export function AlertCard<T extends { id: string }>({
  label,
  moreLabel,
  icon: Icon,
  items,
  top,
  at,
  headline,
  name,
  details,
  note,
  actions,
  onDismiss,
}: {
  /** The card's accessible name. */
  label: string;
  moreLabel: string;
  icon: LucideIcon;
  /** Every open alert, the top one included. */
  items: T[];
  top: T;
  /** When it happened (ISO), shown as "· 5m ago". */
  at: (a: T) => string;
  headline: (a: T) => ReactNode;
  /** A short name for the folded rows and the close buttons. */
  name: (a: T) => string;
  details: (a: T) => string;
  note?: (a: T) => ReactNode;
  actions: (a: T, small?: boolean) => ReactNode;
  onDismiss: (ids: string[]) => void;
}) {
  const [more, setMore] = useState(false);
  const others = items.filter((a) => a !== top);
  return (
    <section aria-label={label} className="no-drag glass-inset relative z-20 mx-3 mb-3 space-y-2 rounded-2xl px-3 py-2.5 animate-fade-up">
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-medium leading-snug">
            {headline(top)} <span className="font-normal text-muted-foreground">· {relativeTime(at(top))}</span>
          </p>
          <p className="truncate text-[11.5px] text-muted-foreground">{details(top)}</p>
          {note?.(top)}
        </div>
        <button type="button" onClick={() => onDismiss([top.id])} aria-label={`Close the alert for ${name(top)}`} title="Close" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {actions(top)}
        {others.length ? (
          <button type="button" className="fu-btn" aria-expanded={more} onClick={() => setMore((m) => !m)}>
            {others.length} more <ChevronDown className={cn("h-3 w-3 transition-transform", more && "rotate-180")} aria-hidden />
          </button>
        ) : null}
      </div>

      {more && others.length ? (
        <ul className="space-y-1.5 border-t border-foreground/10 pt-2" aria-label={moreLabel}>
          {others.map((a) => (
            <li key={a.id} className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px]">
                  {name(a)} <span className="text-muted-foreground">· {relativeTime(at(a)).replace(" ago", "")}</span>
                </p>
                <p className="truncate text-[11px] text-muted-foreground">{details(a)}</p>
              </div>
              {actions(a, true)}
              <button type="button" onClick={() => onDismiss([a.id])} aria-label={`Close the alert for ${name(a)}`} className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
          <li>
            <button type="button" className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => onDismiss([])}>
              Close all {items.length}
            </button>
          </li>
        </ul>
      ) : null}
    </section>
  );
}
