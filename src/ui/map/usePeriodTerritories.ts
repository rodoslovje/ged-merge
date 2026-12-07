import { useCallback, useEffect, useState } from "react";
import type { MapPoint } from "../../geo/points";
import { dateKeySpan, territoryAt, type PeriodTerritory } from "../../geo/periodTerritory";
import { knownTerritories, loadTerritories } from "../../geo/territoryLookup";
import { SUPPORTED_LANGUAGES } from "../../locales/i18n";

/**
 * The country and land each of these events' places belonged to when the event
 * happened, as a lookup for the render.
 *
 * It answers from what the session already knows and fills the rest in behind
 * the paint (the browser's store, then OpenHistoricalMap — see
 * territoryLookup), so a row shows its territory a moment after it appears the
 * first time and at once ever after. `enabled` is the consent to load map
 * tiles: without it nothing is asked and nothing is shown.
 */
export function usePeriodTerritories(
  points: readonly MapPoint[],
  enabled: boolean,
): (point: MapPoint) => PeriodTerritory | undefined {
  // Bumped when a lookup lands, to re-render the rows it answered.
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const missing = points.filter((p) => p.dateKey !== undefined && !knownTerritories(p.coord)).map((p) => p.coord);
    if (!missing.length) return;
    let live = true;
    void loadTerritories(missing, SUPPORTED_LANGUAGES).then(() => {
      if (live) setLoaded((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [points, enabled]);

  return useCallback(
    (point) => {
      if (!enabled || point.dateKey === undefined) return undefined;
      const history = knownTerritories(point.coord);
      if (!history) return undefined;
      const [from, to] = dateKeySpan(point.dateKey);
      return territoryAt(history, from, to);
    },
    [enabled],
  );
}
