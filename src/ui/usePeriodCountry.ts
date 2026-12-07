import { useCallback, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { dateToSortKey } from "../gedcom/date";
import type { GedDate, GeoCoord } from "../gedcom/types";
import { dateKeySpan, territoryAt, territoryName } from "../geo/periodTerritory";
import { requestTerritories, subscribeTerritories, territoryVersion } from "../geo/territoryLookup";
import { SUPPORTED_LANGUAGES } from "../locales/i18n";
import { useSettingsSlice } from "./SettingsContext";

const KEYS = ["allowMapTiles", "showPeriodCountry"] as const;

/** Names the land and country a coordinate belonged to at a date:
 *  "Duchy of Carniola, Austria-Hungary". Empty while it is being looked up,
 *  where the event has no coordinate or no year, and where OpenHistoricalMap
 *  has mapped no territory for that time. */
export type PeriodCountryOf = (
  coord: GeoCoord | undefined,
  date: GedDate | number | undefined,
  /** "country" names the state alone — what a count groups by. */
  part?: "country",
) => string;

const NONE: PeriodCountryOf = () => "";

/**
 * The lookup every view that shows "the country of the event's own time" draws
 * from, so that they all word it the same way: smallest first and
 * comma-separated, like a place value, in the interface language.
 *
 * Asking is all a view does. What the session already knows is answered at
 * once; the rest is fetched behind the paint (see territoryLookup) and the
 * view re-renders when it lands — the returned function changes identity then,
 * so a `useMemo` that depends on it rebuilds.
 *
 * `on` is the view's own switch; without it the app-wide display setting
 * decides. Either way nothing is asked unless map tiles are allowed: the
 * territories come from OpenHistoricalMap's tiles.
 */
export function usePeriodCountry(on?: boolean): PeriodCountryOf {
  const { i18n } = useTranslation();
  const settings = useSettingsSlice(KEYS);
  const enabled = settings.allowMapTiles && (on ?? settings.showPeriodCountry);
  const version = useSyncExternalStore(subscribeTerritories, territoryVersion);
  const lang = i18n.language;
  const lookup = useCallback<PeriodCountryOf>(
    (coord, date, part) => {
      if (!coord || date === undefined) return "";
      // A date key (`dateToSortKey`) as the map's rows carry it, or the date.
      const key = typeof date === "number" ? date : date.year == null ? undefined : dateToSortKey(date);
      if (key === undefined) return "";
      const history = requestTerritories(coord, SUPPORTED_LANGUAGES);
      if (!history) return "";
      const [from, to] = dateKeySpan(key);
      const period = territoryAt(history, from, to);
      return (part === "country" ? [period.country] : [period.region, period.country])
        .map((territory) => (territory ? territoryName(territory, lang) : ""))
        .filter(Boolean)
        .join(", ");
    },
    // `version` is what makes a landed lookup change the function's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lang, version],
  );
  return enabled ? lookup : NONE;
}
