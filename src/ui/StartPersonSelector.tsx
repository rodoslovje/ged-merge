import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { KEY, keyHint } from "../keyboard/shortcuts";
import { useTranslation } from "react-i18next";
import type { Individual } from "../gedcom/types";
import { lifespanTooltipOf, lifespanWithAge } from "../gedcom/age";
import { xrefLabel } from "../gedcom/nameDisplay";
import { matchesTerms, nameCollator, personSearchText, queryTerms } from "./globalSearch";
import { useNameOf, useSettingsSlice } from "./SettingsContext";
import { sexClass } from "./sex";
import { YearsText } from "./YearsText";
import { lifespanApproxOf } from "../gedcom/lifespan";
import { SearchIcon } from "./icons/SearchIcon";
import { StartIcon } from "./icons/StartIcon";
import { homePlaceOf } from "../chart/nodeDisplay";
import { personOptionTitle } from "./edit/RelativePickerCard";

/** The preferences the rows read — the same the person cards honour, so a name
 *  reads identically wherever it appears. */
const SETTINGS_KEYS = ["showAge", "showXref"] as const;

interface Props {
  individuals: Map<string, Individual>;
  /** Bump on every edit. The dataset is mutated in place, so the map's identity
   *  never changes and the option labels would otherwise be built once and go
   *  stale — visibly so for a person named after they were picked, who would
   *  stay "(unnamed)" here while their card already reads their name. */
  version?: number;
  startId: string | undefined;
  onChange: (id: string) => void;
  onClear?: () => void;
  /** When it turns true, focus the input so the user can type right away. */
  autoFocus?: boolean;
  /** Called once after an autoFocus has been honoured, so it isn't repeated. */
  onAutoFocused?: () => void;
  /** Input placeholder shown when no person is selected. Defaults to the start-person wording. */
  placeholder?: string;
  /** Input tooltip. Defaults to the start-person wording. */
  tooltip?: string;
  /** Icon to show left of the input. Defaults to "start" (the target). */
  icon?: "start" | "search";
  /** When set (and a start person is chosen), the start icon becomes a button that
   *  navigates back to the start person. Only meaningful with `icon="start"`. */
  onStartClick?: () => void;
  /** The start button's hover text, where it does something other than go to the start person. */
  startClickTitle?: string;
  /** When true (default), the selected person's name is shown as the input
   * placeholder. Set false for a pure search field that should always show the
   * generic `placeholder` hint instead (e.g. Edit's "jump to person" search). */
  selectedAsPlaceholder?: boolean;
}

const MAX_RESULTS = 50;

/**
 * Optional, filterable picker for an individual. Originally built for setting
 * the main's start person (which makes the matcher compute each match's
 * relationship distance and sort by it); also reused in Edit mode as a
 * generic "jump to person" picker via the `placeholder`/`tooltip` props.
 */
export function StartPersonSelector({
  individuals,
  version,
  startId,
  onChange,
  onClear,
  autoFocus,
  onAutoFocused,
  placeholder,
  tooltip,
  icon = "start",
  onStartClick,
  startClickTitle,
  selectedAsPlaceholder = true,
}: Props) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  // Index of the keyboard-highlighted option in `filtered`, for up/down nav.
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const { t } = useTranslation();
  const nameOf = useNameOf();
  const settings = useSettingsSlice(SETTINGS_KEYS);

  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus();
      onAutoFocused?.();
    }
  }, [autoFocus, onAutoFocused]);

  // The option text honours the user's name-display settings (order, uppercase,
  // married surname); `search` covers *all* of a person's names (married, aka,
  // maiden, nickname…) plus their years, so they're found however they're shown.
  // Only built while the picker is focused: this list is a map + sort over
  // every individual, and building it eagerly meant every Edit-mode commit
  // (which bumps `version`) re-sorted the whole file for a dropdown nobody
  // was looking at.
  const options = useMemo(
    () =>
      open
        ? [...individuals.values()]
            .map((i) => {
              const span = lifespanWithAge(i, settings.showAge);
              const name = nameOf(i);
              const search = personSearchText(i, name, span);
              return {
                id: i.id,
                name,
                span,
                sex: i.sex,
                xref: xrefLabel(i.id),
                text: span ? `${name} ${span}` : name,
                search,
              };
            })
            .sort((a, b) => nameCollator.compare(a.text, b.text))
        : [],
    // `version` is a cache-buster, not a value this reads — see the prop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [individuals, version, nameOf, settings.showAge, t, open],
  );

  const filtered = useMemo(() => {
    // Every whitespace-separated term must appear somewhere in the person's name
    // text, in any order — so "rezka jeko" finds someone with nick "Rezka" and
    // married name "Jekovec" even though those live in different name fields.
    const terms = queryTerms(query);
    const base = terms.length ? options.filter((o) => matchesTerms(o.search, terms)) : options;
    return base.slice(0, MAX_RESULTS);
  }, [options, query]);

  // The selected person's placeholder text — computed directly rather than via
  // `options`, which no longer exists while the picker is closed.
  const current = useMemo(() => {
    const indi = startId ? individuals.get(startId) : undefined;
    if (!indi) return undefined;
    const span = lifespanWithAge(indi, settings.showAge);
    const name = nameOf(indi);
    return { text: span ? `${name} ${span}` : name };
    // `version`: same cache-buster as `options` — the name can be edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [individuals, version, startId, nameOf, settings.showAge]);

  // Reset the highlight to the top whenever the result set changes.
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // Keep the highlighted option scrolled into view as it moves.
  // The list is as wide as its names, so beside a right edge that clips it
  // (the window, a panel that hides its overflow) it would be cut off: there
  // it opens leftward from the field's right edge instead.
  const [alignRight, setAlignRight] = useState(false);
  const showList = open && query.trim() !== "";
  useLayoutEffect(() => {
    const list = listRef.current;
    const field = list?.parentElement;
    if (!showList || !list || !field) return;
    let right = document.documentElement.clientWidth;
    for (let p = field.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== "visible") right = Math.min(right, p.getBoundingClientRect().right);
    }
    setAlignRight(field.getBoundingClientRect().left + list.offsetWidth > right);
  }, [showList, filtered]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  function confirm(id: string) {
    onChange(id);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur(); // deactivate the field once a person is chosen
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      const choice = filtered[activeIndex];
      if (choice) {
        e.preventDefault();
        confirm(choice.id);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const glyph = icon === "start" ? <StartIcon size={14} /> : <SearchIcon size={14} />;

  // When a start person is set and a handler is provided, the start icon is a
  // button that jumps back to that person; otherwise it's a static glyph.
  const clickableStart = icon === "start" && !!startId && !!onStartClick;

  return (
    <div className={startId ? "start-selector" : "start-selector unset"}>
      <div className="start-control">
        {clickableStart ? (
          <button type="button" className="start-icon start-icon-btn" title={startClickTitle ?? keyHint(t("start.goto"), KEY.home.toUpperCase())} aria-label={startClickTitle ?? t("start.goto")} onClick={onStartClick}>
            {glyph}
          </button>
        ) : (
          <span className="start-icon" aria-hidden="true">
            {glyph}
          </span>
        )}
        <input
          ref={inputRef}
          type="text"
          placeholder={selectedAsPlaceholder && current ? current.text : placeholder ?? t("start.set")}
          title={tooltip ?? t("start.tooltip")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
        />
        {startId && onClear && (
          <button
            className="start-clear"
            title={t("start.clear")}
            aria-label={t("start.clear")}
            onClick={() => {
              setQuery("");
              onClear();
            }}
          >
            ×
          </button>
        )}
        {showList && (
          <ul className={alignRight ? "start-options align-right" : "start-options"} ref={listRef}>
            {filtered.map((o, i) => {
              const cls = [
                "start-option",
                o.id === startId ? "active" : "",
                i === activeIndex ? "highlighted" : "",
              ]
                .filter(Boolean)
                .join(" ");
              // Where they lived, read for the rows on show only (see homePlaceOf).
              const indi = individuals.get(o.id);
              const home = homePlaceOf(indi);
              const title = personOptionTitle(lifespanTooltipOf(indi, settings.showAge, t), home, t);
              return (
                <li key={o.id}>
                  <button
                    className={cls}
                    data-index={i}
                    title={title || undefined}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => confirm(o.id)}
                  >
                    <span className={`person-label ${sexClass(o.sex)}`}>
                      <span className="person-name">{o.name}</span>
                      {settings.showXref && <span className="person-xref gm-data">{o.xref}</span>}
                      {o.span && <span className="person-years gm-data"><YearsText text={o.span} approx={lifespanApproxOf(individuals.get(o.id))} /></span>}
                      {home && <span className="person-place">{home.label}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
            {filtered.length === 0 && <li className="muted start-empty">{t("start.noMatches")}</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
