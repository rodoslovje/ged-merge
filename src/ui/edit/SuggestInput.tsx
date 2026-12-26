import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ClearableInput } from "./ClearableInput";
import { applyCanonical, foldedCombos, foldedRows, suggestQuery, type FoldedCombo } from "./fieldSuggestions";
import { foldSearch } from "../globalSearch";
import { placeCollator } from "../../gedcom/place";
import { proposalKey, type PlaceProposal } from "../../geo/placeProposal";
import { placeCompareKey } from "../../match/place";

/** One dropdown entry: a plain place, a place+address combo (shown as
 *  "place · address", filling both fields when picked), or a register's offer
 *  for a place the file does not have yet. */
interface Item {
  place: string;
  addr?: string;
  proposal?: PlaceProposal;
  /** A place offered on its own from a field that is not the place field (the
   *  address field, which reaches other settlements through the pair list):
   *  picking it sets the place and clears the address, rather than writing the
   *  place's name into the field the user is typing in. */
  movesPlace?: boolean;
}

type ComboRow = FoldedCombo;

type SearchState = { state: "idle" | "loading" | "error" | "done"; query: string; results: PlaceProposal[] };

const IDLE: SearchState = { state: "idle", query: "", results: [] };

/** How long the typing must pause before the offline directories are asked. */
const SUGGEST_DELAY_MS = 200;

/** A text input with dropdown autocomplete from a pre-built suggestion list —
 * the one control behind every Edit field that completes from what the file
 * already writes: places and addresses, agencies, causes, an attribute's value,
 * an event's type.
 *
 * When the user selects a suggestion or blurs, the canonical form is applied.
 * The remaining props serve the place and address fields alone: with `combos`,
 * known place+address pairs are offered too — matched by their address text —
 * and picking one reports the pair through `onPickCombo`; with
 * `onPickProposal`, the typed place can be looked up in the gazetteer and the
 * online registers, which supply its full jurisdiction chain, its house
 * address and its coordinate. */
export function SuggestInput({
  value,
  suggestions,
  canonical,
  combos,
  matchCombosByPlace,
  addresses,
  offerAllWhenEmpty,
  isDirty,
  isMerge,
  className,
  wrapClassName,
  wrapStyle,
  placeholder,
  title,
  autoFocus,
  preserveCase,
  dataDetail,
  onChange,
  onCommit,
  onClear,
  onPickCombo,
  onPickProposal,
  onSuggest,
  onLookup,
  lookupNote,
}: {
  value: string;
  suggestions: string[];
  canonical: Map<string, string>;
  /** Known place+address pairs, offered when the query matches the address. */
  combos?: { place: string; addr: string }[];
  /** Also offer a combo when the query matches its *place* text. For the
   *  address field, where the pair list is the only route to another
   *  settlement: "Breg ob K…" must reach Breg ob Kokri's houses even though
   *  no address text contains it. The place field keeps this off — there a
   *  plain place query should list places, not every known address at them. */
  matchCombosByPlace?: boolean;
  /** The plain suggestions are addresses — the houses at the field's own
   *  place — and are shown in the address style, so an address reads the same
   *  whether it stands alone or beside the other place it would move to. */
  addresses?: boolean;
  /** Offer the suggestion list on focus, before anything is typed — for a
   *  short list the file keeps reusing (the cause of death), where the point
   *  is to pick one of the few values already in use rather than to narrow
   *  thousands of them down by typing. The place and address fields keep it
   *  off: a dropdown of eight arbitrary settlements answers nothing. */
  offerAllWhenEmpty?: boolean;
  isDirty: boolean;
  isMerge?: boolean;
  className?: string;
  wrapClassName?: string;
  wrapStyle?: React.CSSProperties;
  placeholder?: string;
  title?: string;
  autoFocus?: boolean;
  /** Commit the text exactly as typed — no canonical-casing snap on blur.
   *  For rename fields, whose very purpose may be a casing fix the canonical
   *  map would otherwise undo (picking a suggestion still applies it). */
  preserveCase?: boolean;
  /** `data-detail` for the input itself — how Edit's event row finds a field to
   *  focus, and reads which field a key was pressed in. */
  dataDetail?: string;
  onChange: (value: string) => void;
  onCommit: (value: string) => void;
  onClear: () => void;
  onPickCombo?: (place: string, addr: string) => void;
  /** Called with the register offer the user picked. Required, with `onLookup`
   *  or `lookupNote`, for the lookup row to appear at all. */
  onPickProposal?: (proposal: PlaceProposal) => void;
  /** The directories held in this browser, asked for the typed text as it is
   *  typed: they answer at once and ask nobody, so their offers need no button
   *  — unlike `onLookup`, which is the button. */
  onSuggest?: (query: string) => Promise<PlaceProposal[]>;
  /** Runs the register search for the typed text. The host supplies it, since
   *  what "look this up" means differs per field: a place is searched on its
   *  own, an address within the event's place. */
  onLookup?: (query: string) => Promise<PlaceProposal[]>;
  /** Why the lookup can do less than usual (e.g. online lookups are off).
   *  Shown in the lookup row; on its own it makes the row appear with no
   *  button, which is how a field says the search is unavailable and why. */
  lookupNote?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [search, setSearch] = useState<SearchState>(IDLE);
  /** What `onSuggest` answered, and for which text. */
  const [suggested, setSuggested] = useState<{ query: string; results: PlaceProposal[] }>({ query: "", results: [] });
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // The text now in the field, for an answer that arrives after it was typed.
  const valueRef = useRef(value);
  useEffect(() => { valueRef.current = value; }, [value]);

  // The offline directories are asked once the typing pauses; an answer for a
  // text the field no longer holds is dropped. `onSuggest` is a fresh closure
  // on every render of the host, so it is read through a ref rather than
  // restarting the wait.
  const suggestRef = useRef(onSuggest);
  useEffect(() => { suggestRef.current = onSuggest; }, [onSuggest]);
  const canSuggest = !!onSuggest && !!onPickProposal && open;
  useEffect(() => {
    const query = value.trim();
    if (!canSuggest || query.length < 2) return;
    let stale = false;
    const timer = setTimeout(() => {
      suggestRef.current?.(query).then(
        (results) => { if (!stale) setSuggested({ query, results }); },
        () => {},
      );
    }, SUGGEST_DELAY_MS);
    return () => { stale = true; clearTimeout(timer); };
  }, [value, canSuggest]);

  /** The lookup stands at the foot of every dropdown, familiar text or not:
   *  even a place the file already writes may want what rides *with* the text
   *  — the register's coordinate, its municipality, its official spelling. */
  const canSearch = !!onPickProposal && (!!onLookup || !!lookupNote) && value.trim().length >= 2;

  // Folded once per list rather than per keystroke — and once for every field
  // showing that list, not once each: a large file's pair list runs to tens of
  // thousands of houses.
  const plainRows = useMemo(() => foldedRows(suggestions), [suggestions]);
  const comboRows = useMemo(() => (combos ? foldedCombos(combos) : []), [combos]);

  const fromFile = useMemo((): Item[] => {
    // The query is read like a name: each typed part matches on its own, in
    // any order and accent-blind — "Zg Bitnj" reaches Zgornje Bitnje.
    const q = suggestQuery(value);
    // Nothing typed: the whole list, capped like a filtered one, for a field
    // that offers it (see offerAllWhenEmpty) — and nothing at all otherwise.
    if (!q.terms.length) {
      return offerAllWhenEmpty ? plainRows.slice(0, 8).map((r) => ({ place: r.place })) : [];
    }
    // A match at the start of the text reads as "the one you meant" more than
    // a hit buried inside a longer name ("Sv. Peter" before "Pokopališče ob
    // cerkvi sv. Martin"), so texts opening with the first term lead, list
    // order otherwise. `text` returns the item's folded search text.
    const byPrefix = <T,>(items: T[], text: (item: T) => string): T[] => [
      ...items.filter((item) => q.leads(text(item))),
      ...items.filter((item) => !q.leads(text(item))),
    ];
    const plain: Item[] = byPrefix(
      plainRows.filter((r) => q.hits(r.fold)),
      (r) => r.fold,
    ).map((r) => ({ place: r.place }));
    // Combos when the query matches the address text (or, where the host
    // opted in, the place text — see matchCombosByPlace).
    const comboHits = onPickCombo
      ? byPrefix(
          comboRows.filter((cb) => q.hits(cb.addrFold) || (matchCombosByPlace && q.hits(cb.placeFold))),
          (cb) => cb.addrFold,
        )
      : [];
    // Naming a place here means the place itself, so offer it plainly before
    // any of its houses: picking it moves the event and takes the place's own
    // coordinate, leaving the address empty. Only for combos matched on their
    // place text — someone typing a house number means the house.
    const barePlaces: Item[] = [];
    if (matchCombosByPlace && onPickCombo) {
      const seen = new Set(plain.map((item) => placeCompareKey(item.place)));
      for (const cb of byPrefix(
        comboHits.filter((cb) => q.hits(cb.placeFold)),
        (cb) => cb.placeFold,
      )) {
        const key = placeCompareKey(cb.place);
        if (seen.has(key)) continue;
        seen.add(key);
        barePlaces.push({ place: cb.place, movesPlace: true });
      }
      barePlaces.sort(
        (a, b) =>
          Number(q.leads(foldSearch(b.place))) - Number(q.leads(foldSearch(a.place))) ||
          placeCollator.compare(a.place, b.place),
      );
    }
    // Round-robin across places: the pair list is grouped per place, so one
    // place with many matching houses (Breg ob Savi's "Breg 2…22") would
    // otherwise crowd every other matching place (Breg ob Kokri's) out of the
    // capped list below.
    const byPlace = new Map<string, ComboRow[]>();
    for (const cb of comboHits) {
      const bucket = byPlace.get(cb.place);
      if (bucket) bucket.push(cb);
      else byPlace.set(cb.place, [cb]);
    }
    const buckets = [...byPlace.values()];
    const picked: ComboRow[] = [];
    const rounds = buckets.length ? Math.max(...buckets.map((b) => b.length)) : 0;
    for (let i = 0; i < rounds; i++) {
      for (const b of buckets) {
        if (i < b.length) picked.push(b[i]);
      }
    }
    // Shown grouped, though: a place's houses stand together and in house-number
    // order ("Breg 2" before "Breg 11"), and the places named by what was typed
    // — or holding a house named by it — lead. Round-robin decides *which* pairs
    // fit the cap; it is no order to read a list in.
    const shownOrder = (pairs: ComboRow[]): Item[] => {
      const groups = new Map<string, ComboRow[]>();
      for (const cb of pairs) {
        const bucket = groups.get(cb.place);
        if (bucket) bucket.push(cb);
        else groups.set(cb.place, [cb]);
      }
      return [...groups.values()]
        .map((items) => ({
          items: [...items].sort((a, b) => placeCollator.compare(a.addr, b.addr)),
          lead: q.leads(items[0].placeFold) || items.some((cb) => q.leads(cb.addrFold)) ? 0 : 1,
        }))
        .sort((a, b) => a.lead - b.lead || placeCollator.compare(a.items[0].place, b.items[0].place))
        .flatMap((g) => g.items.map((cb) => ({ place: cb.place, addr: cb.addr })));
    };
    // The address field puts its own place's addresses (the plain list) first,
    // in full: they are the answers "from here", and pairs at other places only
    // fill what room is left. The place field instead reserves room for combo
    // hits — with 8+ matching places the address pairs would otherwise never
    // surface at all.
    const comboRoom = matchCombosByPlace ? 0 : Math.min(picked.length, 3);
    const plainPart = plain.slice(0, 8 - comboRoom);
    const room = Math.max(0, 8 - barePlaces.length - plainPart.length);
    return [...barePlaces, ...plainPart, ...shownOrder(picked.slice(0, room))];
  }, [value, plainRows, comboRows, matchCombosByPlace, onPickCombo, offerAllWhenEmpty]);

  const filtered = useMemo((): Item[] => {
    // Register offers sit below the file's own places: what the file already
    // uses is the better answer whenever it fits, and only the rest needs a
    // register. An offer repeating a familiar text still earns its row — the
    // search was an explicit ask, and the offer carries the register's
    // coordinate and chain. They are shown for the query they were fetched
    // for, so an edited query doesn't leave the previous place's answers
    // standing.
    // The offline directories' offers lead — they were there before the search
    // was asked — and the search adds what they did not already say.
    const query = value.trim();
    const proposals = new Map<string, PlaceProposal>();
    for (const from of [suggested, search]) {
      if (from.query !== query) continue;
      for (const p of from.results) if (!proposals.has(proposalKey(p))) proposals.set(proposalKey(p), p);
    }
    const offers: Item[] = [...proposals.values()].map((p) => ({ place: p.plac, addr: p.addr, proposal: p }));
    return [...fromFile, ...offers];
  }, [value, fromFile, search, suggested]);

  const showDropdown = open && (filtered.length > 0 || canSearch);
  /** The lookup row's place in the arrow-key walk — one step past the last
   *  suggestion — or -1 when there is no search to run. */
  const lookupIndex = canSearch && onLookup ? filtered.length : -1;

  function selectSuggestion(item: Item) {
    // A register offer carries its own place, address and coordinate; a combo
    // pick is handled entirely by onPickCombo (it sets both fields — this
    // component may be hosted by either of them); a plain place goes through
    // the usual change+commit pair.
    if (item.proposal && onPickProposal) {
      onPickProposal(item.proposal);
    } else if ((item.addr || item.movesPlace) && onPickCombo) {
      // "" for a bare place: the pair pick writes both fields, so the address
      // this field holds is cleared as the event moves.
      onPickCombo(item.place, item.addr ?? "");
    } else {
      onChange(item.place);
      onCommit(item.place);
    }
    setOpen(false);
    setHighlighted(-1);
    setSearch(IDLE);
  }

  function runSearch() {
    const query = value.trim();
    if (!onLookup || query.length < 2) return;
    if (search.state === "loading" && search.query === query) return;
    // The keyboard goes back to the field before the button disables itself:
    // a button reached with Tab would otherwise lose its focus to nowhere as it
    // disabled, which reads as leaving the field and closes the dropdown — and
    // the answers are picked with the field's own arrow keys anyway.
    inputRef.current?.focus();
    const firstOffer = fromFile.length;
    setSearch({ state: "loading", query, results: [] });
    onLookup(query).then(
      (results) => {
        setSearch({ state: "done", query, results });
        // The first answer is highlighted, so Enter takes it — unless the text
        // has moved on, and these answers are not shown at all.
        if (results.length && valueRef.current.trim() === query) setHighlighted(firstOffer);
      },
      () => setSearch({ state: "error", query, results: [] }),
    );
  }

  function handleBlur(e: React.FocusEvent) {
    if (containerRef.current?.contains(e.relatedTarget as Node)) return;
    setOpen(false);
    setHighlighted(-1);
    const norm = preserveCase ? value.trim() : applyCanonical(value, canonical);
    if (norm !== value) onChange(norm);
    onCommit(norm);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      // One step past the last suggestion stands the lookup row.
      setHighlighted((h) => Math.min(h + 1, lookupIndex >= 0 ? lookupIndex : filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter" && highlighted >= 0 && showDropdown) {
      e.preventDefault();
      if (highlighted === lookupIndex) runSearch();
      else if (filtered[highlighted]) selectSuggestion(filtered[highlighted]);
    } else if (e.key === "Escape") {
      // With the dropdown open, Escape only dismisses it — preventDefault
      // tells hosting editors (e.g. the geocode rename row) to stay open,
      // mirroring how a consumed Enter is signalled.
      if (showDropdown) e.preventDefault();
      setOpen(false);
      setHighlighted(-1);
    }
  }

  // Keep the row the arrow keys reach in view: the list scrolls, the
  // highlight alone would walk off its bottom edge.
  useEffect(() => {
    if (!showDropdown || highlighted < 0) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${highlighted}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlighted, showDropdown]);

  /** Whether the lookup state on screen belongs to the text now in the field. */
  const searchedThis = search.query === value.trim();

  return (
    <div ref={containerRef} className={`suggest-wrap${wrapClassName ? ` ${wrapClassName}` : ""}`} style={wrapStyle} onBlur={handleBlur}>
      <ClearableInput
        ref={inputRef}
        data-detail={dataDetail}
        className={`${isMerge ? "edit-input--merge " : isDirty ? "edit-input--dirty " : ""}${className ?? ""}`}
        value={value}
        placeholder={placeholder}
        title={title}
        autoFocus={autoFocus}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setHighlighted(-1); }}
        onFocus={() => { if (value.trim() || offerAllWhenEmpty) setOpen(true); }}
        onKeyDown={handleKeyDown}
        onBlur={() => {}}
        onClear={() => { onClear(); setOpen(false); setSearch(IDLE); }}
      />
      {showDropdown && (
        <ul ref={listRef} className="suggest-list" role="listbox">
          {filtered.map((s, i) => (
            <li
              key={s.proposal ? `reg-${proposalKey(s.proposal)}` : s.addr ? `${s.place}|${s.addr}` : s.place}
              role="option"
              data-index={i}
              aria-selected={i === highlighted}
              title={s.proposal?.detail}
              className={
                (i === highlighted ? "suggest-item suggest-item--hi" : "suggest-item") +
                (s.proposal ? " suggest-item--register" : "")
              }
              onMouseDown={(e) => { e.preventDefault(); selectSuggestion(s); }}
            >
              {addresses && !s.addr && !s.movesPlace && !s.proposal ? (
                <span className="addr-muted">{s.place}</span>
              ) : (
                s.place
              )}
              {/* A renumbered house's offer writes every number the value lists;
                  the row names the one house the register found. */}
              {(s.proposal?.house ?? s.addr) && <span className="addr-muted"> · {s.proposal?.house ?? s.addr}</span>}
              {s.proposal && (
                <span className={`tools-reshape-badge ${s.proposal.official ? "official" : "reuse"}`}>
                  {s.proposal.source}
                </span>
              )}
            </li>
          ))}
          {/* The register lookup: on demand only — the online registers are
              opt-in and rate limited, so they are never queried per
              keystroke. */}
          {canSearch && (
            <li data-index={lookupIndex} className={highlighted === lookupIndex ? "suggest-list-foot suggest-list-foot--hi" : "suggest-list-foot"}>
              {onLookup && (
                <button
                  type="button"
                  className="tools-issue-link"
                  disabled={search.state === "loading"}
                  // The mousedown is swallowed so the input keeps focus — a
                  // click would blur it first, and the wrapper's blur handler
                  // would have closed the dropdown. The search itself is the
                  // click, so the row reached with Tab runs it on Enter too
                  // (as does Enter in the field, with the row highlighted).
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={runSearch}
                >
                  {search.state === "loading" && searchedThis
                    ? t("event.place.lookup.searching")
                    : t("event.place.lookup.search")}
                </button>
              )}
              {searchedThis && search.state === "error" && (
                <span className="suggest-item-note">{t("event.place.lookup.error")}</span>
              )}
              {searchedThis && search.state === "done" && !filtered.some((f) => f.proposal) && (
                <span className="suggest-item-note">{t("event.place.lookup.none")}</span>
              )}
              {lookupNote && <span className="suggest-item-note">{lookupNote}</span>}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
