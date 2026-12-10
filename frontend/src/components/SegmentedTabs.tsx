import { useEffect, useRef, type KeyboardEvent } from "react";

export type SegmentedTabOption<Value extends string> = {
  /** A count after the label, part of the tab's name ("Problemen 4"). The warning tone marks a count that asks for action. */
  badge?: string;
  /** What a screen reader hears instead of the badge, such as "onbekend" for a dash. */
  badgeLabel?: string;
  badgeTone?: "warning";
  label: string;
  value: Value;
};

type SegmentedTabsProps<Value extends string> = {
  activeValue: Value;
  ariaLabel: string;
  idPrefix: string;
  onChange: (value: Value) => void;
  options: SegmentedTabOption<Value>[];
  variant?: "default" | "inventory";
};

export function getSegmentedTabId(idPrefix: string, value: string): string {
  return `${idPrefix}-tab-${value}`;
}

export function getSegmentedPanelId(idPrefix: string, value: string): string {
  return `${idPrefix}-panel-${value}`;
}

export function SegmentedTabs<Value extends string>({
  activeValue,
  ariaLabel,
  idPrefix,
  onChange,
  options,
  variant = "default",
}: SegmentedTabsProps<Value>) {
  const listRef = useRef<HTMLDivElement>(null);

  // On a phone the row scrolls sideways: a chosen tab that starts outside it is brought into view. Only the row
  // moves; scrollIntoView would also move the page.
  useEffect(() => {
    const list = listRef.current;
    const tab = list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!list || !tab) return;
    const row = list.getBoundingClientRect();
    const chosen = tab.getBoundingClientRect();
    if (chosen.left < row.left) list.scrollLeft += chosen.left - row.left;
    else if (chosen.right > row.right) list.scrollLeft += chosen.right - row.right;
  }, [activeValue]);

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;

    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % options.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    }

    if (nextIndex === null) {
      return;
    }

    event.preventDefault();
    const nextOption = options[nextIndex];
    onChange(nextOption.value);
    const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[nextIndex]?.focus();
  }

  return (
    <div
      aria-label={ariaLabel}
      className={variant === "inventory" ? "detail-tabs detail-tabs--inventory" : "detail-tabs"}
      ref={listRef}
      role="tablist"
    >
      {options.map((option, index) => {
        const isActive = option.value === activeValue;

        return (
          <button
            aria-controls={getSegmentedPanelId(idPrefix, option.value)}
            aria-selected={isActive}
            className={isActive ? "detail-tab detail-tab--active" : "detail-tab"}
            id={getSegmentedTabId(idPrefix, option.value)}
            key={option.value}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            role="tab"
            tabIndex={isActive ? 0 : -1}
            type="button"
          >
            {option.label}
            {option.badge == null ? null : <> <span className={option.badgeTone === "warning" ? "detail-tab__badge detail-tab__badge--warning" : "detail-tab__badge"}>
              {option.badgeLabel ? <><span aria-hidden="true">{option.badge}</span><span className="ds-visually-hidden">{option.badgeLabel}</span></> : option.badge}
            </span></>}
          </button>
        );
      })}
    </div>
  );
}
