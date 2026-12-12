import { useState } from "react";
import { createPortal } from "react-dom";
import { useChartDock } from "./ChartPage";
import { usePopoverKeyboard } from "../keyboard/usePopoverKeyboard";
import { useTranslation } from "react-i18next";
import { GearIcon } from "./icons/GearIcon";
import { useMediaFolder } from "./MediaFolderContext";
import { KINSHIP_FROM, LIVING_NAMES, TIMELINE_TEXT_SCALES, useChartSettings, type ChartAlignment, type ChartSettings as Settings, type PedigreeType, type TimelineEventScope } from "./ChartSettingsContext";
import { colorAxesFor, type ColorAxisScope } from "../chart/nodeColor";

// The Chart-settings control for the full-page diagram toolbars: a gear button
// that opens a small popover for the layered-chart alignment (left→right /
// top→bottom, shown for the tree and the grid)
// and the per-person / marriage / privacy display toggles. The diagram kind
// itself lives in the ChartKindTabs switcher on the page, not in here. The
// settings are shared + persisted by ChartSettingsContext, so this is pure UI.

const ALIGNMENTS: ChartAlignment[] = ["lr", "tb"];

/** The boolean display toggles, in popover order — the per-person fields (the
 *  "Person" group). */
const DISPLAY_FIELDS: { key: "showLifespan" | "showAge" | "showPhoto" | "showKinship" | "emphasizeDirect" | "showPlace" | "showAddress" | "showFamilyCounts" | "showMarriedName"; label: string }[] = [
  { key: "showLifespan", label: "lifespan" },
  { key: "showAge", label: "age" },
  { key: "showPlace", label: "place" },
  { key: "showAddress", label: "address" },
  { key: "showPhoto", label: "photo" },
  { key: "showKinship", label: "kinship" },
  { key: "showFamilyCounts", label: "familyCounts" },
  { key: "showMarriedName", label: "marriedName" },
  { key: "emphasizeDirect", label: "emphasizeDirect" },
];

/** The per-person fields the compact tree has no line for. */
const COMPACT_OFF: ReadonlySet<string> = new Set(["showAddress", "showPhoto", "showKinship", "showFamilyCounts", "emphasizeDirect"]);

/** Per-couple marriage fields (the "Marriage" group — both default off). */
const MARRIAGE_FIELDS: { key: "showMarriageDate" | "showMarriagePlace"; label: string }[] = [
  { key: "showMarriageDate", label: "date" },
  { key: "showMarriagePlace", label: "place" },
];

/** Whose bars carry event dots on the Timeline (the timeline-only group). */
const EVENT_SCOPES: TimelineEventScope[] = ["person", "all", "off"];

/** `lockedType` pins the effective diagram type (used by the Relationship
 *  chart, which always lays out as a tree, and by the Timeline and the
 *  Ahnentafel report, the Contemporaries wheel and the places map) so the
 *  right option rows show
 *  even when the shared (persisted) type is something else. */
export function ChartSettings({
  lockedType,
  availableGenerations,
  colorAxes = "all",
  kinshipFrom = false,
  compact = false,
}: {
  lockedType?: PedigreeType | "timeline" | "report" | "map" | "kin" | "network";
  /** How many generations the current view actually has to offer. Passing it
   *  opts the view into the generation limit — the stepper only shows for the
   *  views that honour it, and reads "of N" against the real depth. */
  availableGenerations?: number;
  /** Which Color axes this chart can honour — the ones it is offered. A chart
   *  that colours by something of its own takes "none" and is offered no Color
   *  setting at all (see {@link ColorAxisScope}). */
  colorAxes?: ColorAxisScope;
  /** The chart can measure its kinship labels from its own root instead of
   *  the start person, and so offers the choice. */
  kinshipFrom?: boolean;
  /** The chart is the compact tree: lines of text, always left to right, with
   *  no room for a photo, an address, a kinship line or the family counts. */
  compact?: boolean;
} = {}) {
  const { t } = useTranslation();
  const { settings, setAlignment, set } = useChartSettings();
  // Photos need a loaded media folder; without one the toggle governs nothing,
  // so it isn't offered (the stored preference is kept, and comes back with the
  // folder).
  const { folderName } = useMediaFolder();
  // Beside the chart there is a dock for the options (ChartPage): they stand
  // open there as a panel, through chart kinds and visits, until closed. With
  // no dock — a phone — they are a popover under the button.
  const dock = useChartDock();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const open = dock ? settings.panelOpen : popoverOpen;
  const setOpen = (next: boolean) => (dock ? set({ panelOpen: next }) : setPopoverOpen(next));
  // A panel is not a popover: a click on the chart must not close it.
  const { containerRef, triggerRef, onTriggerKeyDown } = usePopoverKeyboard(open && !dock, setPopoverOpen);
  // The effective type drives which extra rows show; with a locked type it wins
  // even if the shared (persisted) type is something else.
  const effectiveType = lockedType ?? settings.type;
  const bars = settings.timelineLayout === "bars";
  // The Contemporaries surname rings draw one mark per band of people, so they
  // only offer the axes a band can answer for all of them at once — on Sex or
  // Living a band holds both, and one fill would have to pick a side.
  const axes = colorAxesFor(effectiveType === "kin" && settings.kinLayout === "surnames" ? "group" : colorAxes);
  // An axis chosen elsewhere that this chart cannot answer is not the one in
  // force here: the chart fell back to Plain, so Plain is what shows as chosen.
  // Leaving none of them lit reads as a broken control.
  const axisHere = axes.includes(settings.colorAxis) ? settings.colorAxis : "plain";
  // Generations currently drawn: the limit, or — with no limit — everything this
  // view has. Stepping starts from what the user sees, so "−" from "All" lands
  // one generation shallower than the tree in front of them.
  const shownGenerations = settings.maxGenerations ?? (availableGenerations ?? 1);

  const groups = (
    <>
          {/* How far from the root to draw — one shared choice across every
              view that fans out from a person. Only offered where there is a
              generation to drop; "All" is one step up from the deepest one. */}
          {availableGenerations !== undefined && availableGenerations > 1 && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("tree.settings.generations")}</span>
              <div className="chart-settings-segmented chart-settings-stepper">
                <button
                  onClick={() => set({ maxGenerations: Math.max(1, shownGenerations - 1) })}
                  disabled={shownGenerations <= 1}
                  aria-label={t("tree.settings.generations.fewer")}
                  title={t("tree.settings.generations.fewer")}
                >
                  −
                </button>
                <span className="chart-settings-value" aria-live="polite">
                  {settings.maxGenerations === null
                    ? t("tree.settings.generations.all")
                    : t("tree.settings.generations.of", { n: settings.maxGenerations, of: availableGenerations })}
                </span>
                <button
                  onClick={() =>
                    set({
                      maxGenerations:
                        shownGenerations + 1 >= availableGenerations ? null : shownGenerations + 1,
                    })
                  }
                  disabled={settings.maxGenerations === null}
                  aria-label={t("tree.settings.generations.more")}
                  title={t("tree.settings.generations.more")}
                >
                  +
                </button>
              </div>
            </div>
          )}
          {/* Per-person fields — each independent (multi-select). The report
              always prints its facts, and the map, the Contemporaries wheel and
              the 3D network draw no node boxes, so only the generation + privacy
              groups apply to those four. */}
          {effectiveType !== "report" && effectiveType !== "map" && effectiveType !== "kin" && effectiveType !== "network" && (<>
          <div className="chart-settings-group">
            <span className="chart-settings-heading">{t("tree.settings.person")}</span>
            <div className="chart-settings-segmented chart-settings-toggles">
              {DISPLAY_FIELDS.filter(({ key }) => key !== "showPhoto" || folderName).map(({ key, label }) => {
                // The radial fan / circle charts don't draw a kinship line, nor
                // set a wedge's name in bold.
                const radialOff = (key === "showKinship" || key === "emphasizeDirect" || key === "showFamilyCounts") && effectiveType === "fan";
                // The compact tree writes a name, a lifespan and a place, and nothing else.
                const compactOff = compact && COMPACT_OFF.has(key);
                const disabled = radialOff || compactOff;
                return (
                  <button
                    key={key}
                    className={settings[key] && !disabled ? "active" : ""}
                    aria-pressed={settings[key] && !disabled}
                    disabled={disabled}
                    title={compactOff ? t("tree.settings.notForCompact") : radialOff ? t("tree.settings.notForRadial") : undefined}
                    onClick={() => set({ [key]: !settings[key] } as Partial<Settings>)}
                  >
                    {t(`tree.settings.display.${label}`)}
                  </button>
                );
              })}
            </div>
          </div>
          {/* Per-couple marriage fields (date / place) — drawn on the couple's
              connector (tree / grid), the fan collar, or beside the timeline's
              ⚭ markers; both default off. */}
          <div className="chart-settings-group">
            <span className="chart-settings-heading">{t("tree.settings.marriage")}</span>
            <div className="chart-settings-segmented chart-settings-toggles">
              {MARRIAGE_FIELDS.map(({ key, label }) => (
                <button
                  key={key}
                  className={settings[key] ? "active" : ""}
                  aria-pressed={settings[key]}
                  onClick={() => set({ [key]: !settings[key] } as Partial<Settings>)}
                >
                  {t(`tree.settings.marriage.${label}`)}
                </button>
              ))}
            </div>
          </div>
          {/* How a date is written wherever a chart draws one — the lifespan and
              the marriage alike: its year, or the whole date. */}
          <div className="chart-settings-group">
            <span className="chart-settings-heading">{t("tree.settings.dates")}</span>
            <div className="chart-settings-segmented" role="radiogroup" aria-label={t("tree.settings.dates")}>
              {([false, true] as const).map((full) => (
                <button
                  key={String(full)}
                  role="radio"
                  className={settings.fullDates === full ? "active" : ""}
                  aria-checked={settings.fullDates === full}
                  onClick={() => set({ fullDates: full })}
                >
                  {t(full ? "tree.settings.dates.full" : "tree.settings.dates.year")}
                </button>
              ))}
            </div>
          </div>
          </>)}
          {/* Timeline-only: whose bars carry event dots, the under-bar event
              labels, and the residence strip. */}
          {effectiveType === "timeline" && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("tree.settings.timeline.events")}</span>
              {/* The Lines layout draws no bars: only the historical events apply. */}
              {bars && <div className="chart-settings-segmented">
                {EVENT_SCOPES.map((scope) => (
                  <button
                    key={scope}
                    className={settings.timelineEvents === scope ? "active" : ""}
                    onClick={() => set({ timelineEvents: scope })}
                  >
                    {t(`tree.settings.timeline.events.${scope}`)}
                  </button>
                ))}
              </div>}
              <div className="chart-settings-segmented chart-settings-toggles">
                {bars && <>
                <button
                  className={settings.timelineEventLabels ? "active" : ""}
                  aria-pressed={settings.timelineEventLabels}
                  onClick={() => set({ timelineEventLabels: !settings.timelineEventLabels })}
                >
                  {t("tree.settings.timeline.labels")}
                </button>
                <button
                  className={settings.showResidence ? "active" : ""}
                  aria-pressed={settings.showResidence}
                  onClick={() => set({ showResidence: !settings.showResidence })}
                >
                  {t("tree.settings.timeline.residence")}
                </button>
                </>}
                <button
                  className={settings.timelineHistory ? "active" : ""}
                  aria-pressed={settings.timelineHistory}
                  title={t("tree.settings.timeline.history.title")}
                  onClick={() => set({ timelineHistory: !settings.timelineHistory })}
                >
                  {t("tree.settings.timeline.history")}
                </button>
                {!bars && (
                  <button
                    className={settings.timelineLifelines ? "active" : ""}
                    aria-pressed={settings.timelineLifelines}
                    title={t("tree.settings.timeline.lifelines.title")}
                    onClick={() => set({ timelineLifelines: !settings.timelineLifelines })}
                  >
                    {t("tree.settings.timeline.lifelines")}
                  </button>
                )}
              </div>
            </div>
          )}
          {/* Timeline-only: how large the people are written — a poster is read
              from further away than a screen. */}
          {effectiveType === "timeline" && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("tree.settings.timeline.textSize")}</span>
              <div className="chart-settings-segmented" role="radiogroup" aria-label={t("tree.settings.timeline.textSize")}>
                {TIMELINE_TEXT_SCALES.map((scale) => (
                  <button
                    key={scale}
                    role="radio"
                    className={settings.timelineTextScale === scale ? "active" : ""}
                    aria-checked={settings.timelineTextScale === scale}
                    onClick={() => set({ timelineTextScale: scale })}
                  >
                    {scale * 100} %
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* Contemporaries-only: whether the closest kin are named on the chart. */}
          {effectiveType === "kin" && (
            <div className="chart-settings-group">
              <div className="chart-settings-segmented chart-settings-toggles">
                <button
                  className={settings.kinNames ? "active" : ""}
                  aria-pressed={settings.kinNames}
                  onClick={() => set({ kinNames: !settings.kinNames })}
                >
                  {t("kin.settings.names")}
                </button>
              </div>
            </div>
          )}
          {/* Report-only: the optional fact lines. Residence is the same shared
              choice the Timeline's strip uses — one semantic, per-view drawing. */}
          {effectiveType === "report" && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("tree.settings.report.facts")}</span>
              <div className="chart-settings-segmented chart-settings-toggles">
                <button
                  className={settings.showAge ? "active" : ""}
                  aria-pressed={settings.showAge}
                  onClick={() => set({ showAge: !settings.showAge })}
                >
                  {t("tree.settings.report.age")}
                </button>
                <button
                  className={settings.showOccupation ? "active" : ""}
                  aria-pressed={settings.showOccupation}
                  onClick={() => set({ showOccupation: !settings.showOccupation })}
                >
                  {t("tree.settings.report.occupation")}
                </button>
                <button
                  className={settings.showEducation ? "active" : ""}
                  aria-pressed={settings.showEducation}
                  onClick={() => set({ showEducation: !settings.showEducation })}
                >
                  {t("tree.settings.report.education")}
                </button>
                <button
                  className={settings.showResidence ? "active" : ""}
                  aria-pressed={settings.showResidence}
                  onClick={() => set({ showResidence: !settings.showResidence })}
                >
                  {t("tree.settings.report.residence")}
                </button>
                <button
                  className={settings.reportPeriodCountry ? "active" : ""}
                  aria-pressed={settings.reportPeriodCountry}
                  title={t("tree.settings.report.periodCountry.tooltip")}
                  onClick={() => set({ reportPeriodCountry: !settings.reportPeriodCountry })}
                >
                  {t("tree.settings.report.periodCountry")}
                </button>
                <button
                  className={settings.reportShortPlace ? "active" : ""}
                  aria-pressed={settings.reportShortPlace}
                  title={t("tree.settings.report.shortPlace.tooltip")}
                  onClick={() => set({ reportShortPlace: !settings.reportShortPlace })}
                >
                  {t("tree.settings.report.shortPlace")}
                </button>
                <button
                  className={settings.showNotes ? "active" : ""}
                  aria-pressed={settings.showNotes}
                  onClick={() => set({ showNotes: !settings.showNotes })}
                >
                  {t("tree.settings.report.notes")}
                </button>
                <button
                  className={settings.showSources ? "active" : ""}
                  aria-pressed={settings.showSources}
                  onClick={() => set({ showSources: !settings.showSources })}
                >
                  {t("tree.settings.report.sources")}
                </button>
              </div>
            </div>
          )}
          {/* Report-only: the table of contents up top (one linked line per
              generation), on the page and in every export. */}
          {effectiveType === "report" && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("tree.settings.report.structure")}</span>
              <div className="chart-settings-segmented chart-settings-toggles">
                <button
                  className={settings.reportToc ? "active" : ""}
                  aria-pressed={settings.reportToc}
                  onClick={() => set({ reportToc: !settings.reportToc })}
                >
                  {t("tree.settings.report.toc")}
                </button>
              </div>
            </div>
          )}
          {/* Who the kinship labels are measured from — offered while they show,
              which the radial fan / circle charts never do. Last in its column,
              so that nothing moves when it comes and goes. */}
          {kinshipFrom && settings.showKinship && effectiveType !== "fan" && !compact && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("tree.settings.kinshipFrom")}</span>
              <div className="chart-settings-segmented">
                {KINSHIP_FROM.map((from) => (
                  <button
                    key={from}
                    className={settings.kinshipFrom === from ? "active" : ""}
                    aria-pressed={settings.kinshipFrom === from}
                    onClick={() => set({ kinshipFrom: from })}
                  >
                    {t(`tree.settings.kinshipFrom.${from}`)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* What a person's fill says — one shared choice for every chart
              that draws people. The report has no fills and the map colours
              its markers by event kind. */}
          {effectiveType !== "report" && effectiveType !== "map" && axes.length > 0 && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("chartColor.heading")}</span>
              <div className="chart-settings-segmented chart-settings-toggles chart-settings-axes">
                {axes.map((axis) => (
                  <button
                    key={axis}
                    className={axisHere === axis ? "active" : ""}
                    aria-pressed={axisHere === axis}
                    title={t(`chartColor.axis.${axis}.tip`)}
                    onClick={() => set({ colorAxis: axis })}
                  >
                    {t(`chartColor.axis.${axis}`)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* Privacy: what is left of people inferred to be living — the
              family website's choices, in its order: no name (their
              relationship), the initials, the given name, the whole name, or
              everything (privacy off). */}
          <div className="chart-settings-group">
            <span className="chart-settings-heading">{t("tree.settings.privacy")}</span>
            <div className="chart-settings-segmented chart-settings-toggles" role="radiogroup" aria-label={t("tree.settings.privacy")} title={t("tree.settings.privacy.hint")}>
              {LIVING_NAMES.map((mode) => {
                const active = settings.privacyLiving && settings.livingName === mode;
                return (
                  <button
                    key={mode}
                    role="radio"
                    className={active ? "active" : ""}
                    aria-checked={active}
                    onClick={() => set({ privacyLiving: true, livingName: mode })}
                  >
                    {t(`tree.settings.privacy.living.${mode}`)}
                  </button>
                );
              })}
              <button
                role="radio"
                className={settings.privacyLiving ? "" : "active"}
                aria-checked={!settings.privacyLiving}
                onClick={() => set({ privacyLiving: false })}
              >
                {t("tree.settings.privacy.living.all")}
              </button>
            </div>
          </div>
          {/* Alignment applies to every layered chart — the tidy tree, the grid
              that shares its layout axes, and the relationship diagram (which
              reaches here as a locked "tree"); radial charts ignore it. Last in its
              column, as only those charts have it. */}
          {effectiveType === "tree" && !compact && (
            <div className="chart-settings-group">
              <span className="chart-settings-heading">{t("tree.settings.alignment")}</span>
              <div className="chart-settings-segmented">
                {ALIGNMENTS.map((a) => (
                  <button
                    key={a}
                    className={settings.alignment === a ? "active" : ""}
                    onClick={() => setAlignment(a)}
                  >
                    {t(`tree.settings.alignment.${a}`)}
                  </button>
                ))}
              </div>
            </div>
          )}
    </>
  );

  return (
    <div className="chart-settings" ref={containerRef}>
      <button
        ref={triggerRef}
        className={`tree-open-btn chart-settings-btn${open ? " open" : ""}`}
        onClick={() => setOpen(!open)}
        onKeyDown={dock ? undefined : onTriggerKeyDown}
        title={t("tree.settings.tooltip")}
        aria-label={t("tree.settings.button")}
        aria-expanded={open}
      >
        <GearIcon /> <span className="chart-settings-label">{t("tree.settings.button")}</span>
      </button>
      {open && !dock && (
        <div className="chart-settings-popover" role="dialog" aria-label={t("tree.settings.button")}>
          {groups}
        </div>
      )}
      {open && dock && createPortal(
        <section className="chart-settings-panel" aria-label={t("tree.settings.panelTitle")}>
          <header className="chart-settings-panel-head">
            <h3>{t("tree.settings.panelTitle")}</h3>
            <button className="modal-close" onClick={() => setOpen(false)} title={t("help.close")} aria-label={t("help.close")}>×</button>
          </header>
          {groups}
        </section>,
        dock,
      )}
    </div>
  );
}
