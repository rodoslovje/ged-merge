import { useMemo, useState } from "react";
import type { Dataset, Family, GedNode, Individual } from "../../gedcom/types";
import type { Translate } from "../../locales/i18n";
import { useModalKeyboard } from "../../keyboard/useModalKeyboard";
import { childValue } from "../../gedcom/node";
import { addressText, eventAddressNode } from "../../gedcom/address";
import { datesTooltipOf, lifespanApproxOf, lifespanOf } from "../../gedcom/lifespan";
import { YearsText } from "../YearsText";
import { individualCopyBlock, familyCopyBlock, type CopyEventBlock } from "../../gedcom/edit";
import { useVirtualList } from "../useVirtualList";
import { useNameOf } from "../SettingsContext";
import { foldSearch, matchesTerms, nameCollator, queryTerms } from "../globalSearch";
import { useSearchIndex } from "../useSearchIndex";
import { homePlaceOf } from "../../chart/nodeDisplay";
import { personOptionTitle } from "./RelativePickerCard";

/** An event the user asked to copy, and where it came from. */
export interface CopyEventRequest {
  /** Which record kind the event lives on — and therefore the only kind it can
   * be copied to (an individual event belongs on an individual, a family
   * event on a family). */
  kind: "individual" | "family";
  /** The event subtree to clone. Lives on the source record. */
  node: GedNode;
  /** The source record's xref, excluded from the target list. */
  sourceId: string;
  /** Localized event name ("Residence"), for the dialog's heading. */
  label: string;
}

/** One candidate target record. Built for every record of the kind, so it
 * holds only what the list order needs; the rest is read when a row is shown
 * or searched (see {@link RowFacts}). */
interface Row {
  id: string;
  name: string;
  indi?: Individual;
  fam?: Family;
  /** A person's search text, from the search index the rows come from. */
  search?: string;
}

/** The two sections of the individual list; families are one flat list. */
type GroupKey = "relatives" | "others";

interface Group {
  key: GroupKey;
  title: string;
  rows: Row[];
}

/** One line of the windowed list: a section heading or a record. */
type Item = { head: Group } | { row: Row };

/** Facts about a row worked out on first need and kept for the dialog's life —
 * a file of half a million people would otherwise pay for every person's
 * search text and copy check before the dialog could open. */
class RowFacts {
  private searchOf = new Map<Row, string>();
  private blockOf = new Map<Row, CopyEventBlock | null>();
  constructor(private node: GedNode) {}

  search(row: Row): string {
    if (row.search !== undefined) return row.search;
    let s = this.searchOf.get(row);
    if (s === undefined) {
      s = foldSearch(`${row.name} ${row.id}`);
      this.searchOf.set(row, s);
    }
    return s;
  }

  /** Set when this record can't take the copy — the reason is shown inline. */
  blocked(row: Row): CopyEventBlock | undefined {
    let b = this.blockOf.get(row);
    if (b === undefined) {
      b = (row.indi ? individualCopyBlock(row.indi, this.node) : row.fam ? familyCopyBlock(row.fam, this.node) : undefined) ?? null;
      this.blockOf.set(row, b);
    }
    return b ?? undefined;
  }
}

/** Name order for families, ties kept in file order (the sort is stable). */
const byName = (a: Row, b: Row) => (a.name === b.name ? 0 : nameCollator.compare(a.name, b.name));

/** The source person's household: partners, children, parents and siblings —
 * the targets a "copy this residence to the rest of the family" pass is really
 * after, so they lead the list instead of being buried alphabetically. */
function relativeIdsOf(dataset: Dataset, personId: string): Set<string> {
  const ids = new Set<string>();
  const person = dataset.individuals.get(personId);
  if (!person) return ids;
  for (const famId of person.spouseOf) {
    const fam = dataset.families.get(famId);
    if (!fam) continue;
    for (const id of [fam.husband, fam.wife, ...fam.children]) if (id) ids.add(id);
  }
  for (const famId of person.childOf) {
    const fam = dataset.families.get(famId);
    if (!fam) continue;
    for (const id of [fam.husband, fam.wife, ...fam.children]) if (id) ids.add(id);
  }
  ids.delete(personId);
  return ids;
}

/** "12 Mar 1920 · Kranj 14" — what the event carries, so the user can confirm
 * they're handing on the right one before picking targets. */
function eventSummary(node: GedNode): string {
  const parts = [
    node.value?.trim(),
    childValue(node, "DATE"),
    childValue(node, "PLAC"),
    addressText(eventAddressNode(node)),
  ].filter((p): p is string => !!p && !!p.trim());
  return parts.join(" · ");
}

/**
 * Pick the records an event is copied to. Individual events only ever offer
 * individuals and family events only families (a `RESI` belongs on a person, a
 * `MARR` on a couple), so the list never shows something the copy couldn't
 * land on. Records that already carry the event are listed but not selectable,
 * with the reason spelled out.
 */
export function CopyEventDialog({
  request,
  dataset,
  t,
  onCancel,
  onConfirm,
}: {
  request: CopyEventRequest;
  dataset: Dataset;
  t: Translate;
  onCancel: () => void;
  onConfirm: (ids: string[]) => void;
}) {
  const nameOf = useNameOf();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const modalRef = useModalKeyboard(true, onCancel, {
    onConfirm: selected.size > 0 ? () => onConfirm([...selected]) : undefined,
  });

  const { kind, node, sourceId } = request;

  // People come from the whole-file search index, built in slices while the
  // dialog paints its progress: sorting half a million names in one go held
  // the page for seconds. It is in name and then birth order already.
  const index = useSearchIndex(kind === "individual" ? dataset : undefined, nameOf, 0, true);
  // The first render comes before the build has started (an idle, empty index).
  const indexing = kind === "individual" && (!index.ready || (index.rows.length === 0 && dataset.individuals.size > 0));
  const groups = useMemo((): Group[] => {
    if (kind === "individual") {
      const relatives = relativeIdsOf(dataset, sourceId);
      const rows: Record<GroupKey, Row[]> = { relatives: [], others: [] };
      for (const r of index.rows) {
        const indi = dataset.individuals.get(r.id);
        if (!indi || r.id === sourceId) continue;
        rows[relatives.has(r.id) ? "relatives" : "others"].push({ id: r.id, name: r.name, indi, search: r.searchText });
      }
      return [
        { key: "relatives" as GroupKey, title: t("copyEvent.relatives"), rows: rows.relatives },
        { key: "others" as GroupKey, title: t("copyEvent.others"), rows: rows.others },
      ].filter((g) => g.rows.length > 0);
    }
    const rows: Row[] = [];
    for (const fam of dataset.families.values()) {
      if (fam.id === sourceId) continue;
      const spouses = [fam.husband, fam.wife]
        .map((id) => (id ? dataset.individuals.get(id) : undefined))
        .filter((i): i is Individual => !!i)
        .map((indi) => nameOf(indi));
      rows.push({ id: fam.id, name: spouses.join(" + ") || fam.id, fam });
    }
    rows.sort(byName);
    return [{ key: "others" as GroupKey, title: t("copyEvent.families"), rows }];
  }, [kind, dataset, sourceId, nameOf, t, index.rows]);
  const facts = useMemo(() => new RowFacts(node), [node]);

  // Filtered once per query — a checkbox toggle re-renders without rescanning.
  const termsKey = queryTerms(query).join(" ");
  const shown = useMemo(() => {
    const terms = termsKey ? termsKey.split(" ") : [];
    if (terms.length === 0) return groups;
    return groups
      .map((g) => ({ ...g, rows: g.rows.filter((r) => matchesTerms(facts.search(r), terms)) }))
      .filter((g) => g.rows.length > 0);
  }, [groups, facts, termsKey]);
  const items = useMemo(() => {
    const out: Item[] = [];
    for (const g of shown) {
      out.push({ head: g });
      for (const row of g.rows) out.push({ row });
    }
    return out;
  }, [shown]);
  // Only the lines near the viewport are mounted: the list holds everyone.
  const virtual = useVirtualList({ count: items.length, estimate: 26, itemsKey: items });

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Tick (or clear) every selectable row currently shown in a group — how a
   * whole household is handed the event in one click. */
  function toggleGroup(rows: Row[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of rows) {
        if (facts.blocked(r)) continue;
        if (on) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
  }

  /** Whether a group offers "select all" (two or more selectable rows), and
   * whether all of them are ticked. Both stop at the first row that decides
   * them, so a long group isn't checked row by row on every toggle. */
  function groupState(rows: Row[]): { offer: boolean; allOn: boolean } {
    let selectable = 0;
    let allOn = true;
    for (const r of rows) {
      if (facts.blocked(r)) continue;
      selectable++;
      if (!selected.has(r.id)) allOn = false;
      if (selectable >= 2 && !allOn) break;
    }
    return { offer: selectable > 1, allOn: selectable > 0 && allOn };
  }

  const summary = eventSummary(node);

  function renderItem(item: Item) {
    if ("head" in item) {
      const g = item.head;
      const { offer, allOn } = groupState(g.rows);
      return (
        <li key={`head-${g.key}`} className={"copy-event-head" + (g === shown[0] ? " copy-event-head--first" : "")}>
          <div className="copy-event-section">
            <span>{g.title}</span>
            {offer && (
              <label className="copy-event-all">
                <input
                  type="checkbox"
                  checked={allOn}
                  onChange={(e) => toggleGroup(g.rows, e.target.checked)}
                />
                {t("copyEvent.selectAll")}
              </label>
            )}
          </div>
        </li>
      );
    }
    const r = item.row;
    const blocked = facts.blocked(r);
    const detail = r.indi ? lifespanOf(r.indi) : t("copyEvent.childCount", { count: r.fam?.children.length ?? 0 });
    return (
      <li key={r.id}>
        <label className={"copy-event-row" + (blocked ? " copy-event-row--blocked" : "")}>
          <input
            type="checkbox"
            checked={selected.has(r.id)}
            disabled={!!blocked}
            onChange={() => toggle(r.id)}
          />
          <span className="copy-event-name">{r.name}</span>
          {detail && (
            <span className="copy-event-detail gm-data" title={r.indi ? datesTooltipOf(r.indi) || undefined : undefined}>
              <YearsText text={detail} approx={r.indi ? lifespanApproxOf(r.indi) : undefined} />
            </span>
          )}
          {r.indi && <HomePlaceLabel indi={r.indi} t={t} />}
          {blocked && <span className="copy-event-blocked">{t(`copyEvent.blocked.${blocked}`)}</span>}
        </label>
      </li>
    );
  }

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div
        className="modal copy-event-dialog"
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("copyEvent.title", { event: request.label })}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>{t("copyEvent.title", { event: request.label })}</h2>
          <div className="name-search-wrap copy-event-search">
            <input
              type="text"
              className="name-search"
              placeholder={kind === "individual" ? t("copyEvent.searchPeople") : t("copyEvent.searchFamilies")}
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                className="name-search-clear"
                onClick={() => setQuery("")}
                tabIndex={-1}
                aria-label={t("filter.clearSearch")}
              >
                ✕
              </button>
            )}
          </div>
          <button className="modal-close" onClick={onCancel} title={t("help.close")} aria-label={t("help.close")}>×</button>
        </div>
        <div className="modal-body copy-event-body">
          {summary && <div className="copy-event-summary gm-data">{summary}</div>}
          {indexing && (
            <div className="copy-event-empty">{t("globalSearch.indexing", { percent: Math.floor(index.progress * 100) })}</div>
          )}
          {!indexing && shown.length === 0 && <div className="copy-event-empty">{t("start.noMatches")}</div>}
          {items.length > 0 && (
            <ul className="copy-event-list">
              <li className="v-spacer" style={{ height: virtual.padTop }} ref={virtual.topRef} aria-hidden />
              {items.slice(virtual.start, virtual.end).map(renderItem)}
              <li className="v-spacer" style={{ height: virtual.padBottom }} ref={virtual.bottomRef} aria-hidden />
            </ul>
          )}
        </div>
        <div className="copy-event-footer">
          <button className="tree-open-btn" onClick={onCancel}>{t("copyEvent.cancel")}</button>
          <button
            className="tree-open-btn"
            disabled={selected.size === 0}
            onClick={() => onConfirm([...selected])}
          >
            {t("copyEvent.confirm", { count: selected.size })}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Where a person lived, to tell namesakes apart — read for the rows on show
 *  only (see {@link homePlaceOf}), not for every person the list is built from. */
function HomePlaceLabel({ indi, t }: { indi: Individual | undefined; t: Translate }) {
  const home = homePlaceOf(indi);
  return home ? <span className="copy-event-place" title={personOptionTitle("", home, t)}>{home.label}</span> : null;
}
