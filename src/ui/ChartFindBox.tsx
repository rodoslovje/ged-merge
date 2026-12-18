import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { datesTooltipOf, lifespanApproxOf, lifespanOf } from "../gedcom/lifespan";
import { YearsText } from "./YearsText";
import { renderKeyToken } from "../keyboard/shortcuts";
import { useFindShortcutOn } from "../keyboard/useFindShortcut";
import { SearchIcon } from "./icons/SearchIcon";
import { useNameOf } from "./SettingsContext";
import type { ChartFind } from "./useChartFind";

/** The surface a find box searches. Each names its positions differently, so
 *  each has its own strings. */
export type FindScope = "chart" | "report" | "map";

/**
 * The find box: type a name, press ⌕ (or Enter) and the view moves to that
 * person *within what is currently open* — the counter says how many places
 * they occupy and ‹ › walk between them. The global search (`/`) answers a
 * different question: it re-roots on whoever is opened.
 *
 * Used by the charts (pan the canvas), the Report (scroll to a numbered entry)
 * and the Map (fly to a point), which differ only in what a "position" is and
 * how it is revealed — see {@link useChartFind}.
 *
 * When nobody by that name is here but somebody in the file matches, the box
 * says so and offers to re-root on them, so a miss ends in one click rather
 * than a dead end.
 */
export function ChartFindBox({
  find,
  scope = "chart",
  takesFindKey = true,
}: {
  find: ChartFind;
  /** Which surface the box searches — it picks the wording ("places on this
   *  chart" / "entries in this report" / "points on this map"), which
   *  Slovenian declines rather than interpolates. */
  scope?: FindScope;
  /** Whether ⌘/Ctrl+F focuses this box. False on the Report, whose entries are
   *  plain text the browser's own find searches better than we can. */
  takesFindKey?: boolean;
}) {
  const { t } = useTranslation();
  const nameOf = useNameOf();
  const inputRef = useRef<HTMLInputElement>(null);
  const { query, hits, position, step, miss, offChart } = find;
  const total = hits.length;
  const k = (name: string) => (scope === "chart" ? `chartFind.${name}` : `chartFind.${scope}.${name}`);
  const findKeyHint = takesFindKey ? { key: `${renderKeyToken("mod")}F` } : {};

  // ⌘/Ctrl+F focuses the box instead of the browser's own find, which can't pan
  // the canvas to what it matched. The chart page sits on top of everything
  // else, so while it is mounted the chord is always its.
  useFindShortcutOn(inputRef, () => takesFindKey);

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      // First Esc empties the box; a second one leaves it, so the chart's own
      // Esc-to-go-back stays reachable from the keyboard.
      e.stopPropagation();
      if (query) find.clear();
      else inputRef.current?.blur();
    }
  }

  const span = offChart ? lifespanOf(offChart) : "";

  return (
    <div className="chart-find">
      {/* Field and arrows never break apart; only the miss message drops to its
          own line, so a narrow controls row can't strand the ‹ › below the box. */}
      <div className="chart-find-row">
        <div className="chart-find-control">
          <button
            type="button"
            className="chart-find-go"
            title={t(k("tooltip"), findKeyHint)}
            aria-label={t(k("title"))}
            onClick={() => step(1)}
          >
            <SearchIcon size={14} />
          </button>
          <input
            ref={inputRef}
            type="text"
            placeholder={t(k("placeholder"))}
            title={t(k("tooltip"), findKeyHint)}
            value={query}
            onChange={(e) => find.setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {/* A *position*, so it appears with the jump the settled query makes —
              never as a bare match count for a search that hasn't moved yet. */}
          {position > 0 && (
            <span className="chart-find-count gm-data" title={t(k("matches"), { count: total })}>
              {position}/{total}
            </span>
          )}
          {query && (
            <button type="button" className="chart-find-clear" title={t("chartFind.clear")} aria-label={t("chartFind.clear")} onClick={find.clear}>
              ×
            </button>
          )}
        </div>
        {position > 0 && total > 1 && (
          <div className="chart-find-steps">
            <button type="button" title={t(k("prev"))} aria-label={t(k("prev"))} onClick={() => step(-1)}>
              ‹
            </button>
            <button type="button" title={t(k("next"))} aria-label={t(k("next"))} onClick={() => step(1)}>
              ›
            </button>
          </div>
        )}
      </div>
      {/* The map has no whole-file fallback to offer (its root belongs to the
          hub), so a miss there also has to explain the likeliest reason. */}
      {miss === "none" && (
        <span className="chart-find-msg">{t(scope === "map" ? "chartFind.map.none" : "chartFind.none")}</span>
      )}
      {miss === "offChart" && offChart && (
        <span className="chart-find-msg">
          {t(k("offChart"))}
          <button type="button" className="chart-find-goto" title={t("edit.tree.reroot")} onClick={find.goToOffChart}>
            {nameOf(offChart)}
            {span && (
              <span className="gm-data" title={datesTooltipOf(offChart) || undefined}>
                {" "}
                <YearsText text={span} approx={lifespanApproxOf(offChart)} />
              </span>
            )}
          </button>
        </span>
      )}
    </div>
  );
}
