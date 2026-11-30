import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Dataset } from "../gedcom/types";
import { datesTooltipOf, isPresumedLiving, lifespanApproxOf, lifespanOf } from "../gedcom/lifespan";
import { lifespanAge, lifespanTooltipOf } from "../gedcom/age";
import { PAD, nodeHeight } from "../chart/treeLayout";
import { ageStandalone, formatMarriage, lifespanLine, livingLabelFor, marriageApprox, addressLabel, familyCounts, placeLabel } from "../chart/nodeDisplay";
import { useTreeCanvas } from "./useTreeCanvas";
import { ChartZoom } from "./ChartZoom";
import { SelectMenu } from "./DropdownMenu";
import { ChartFindBox } from "./ChartFindBox";
import { useChartFind } from "./useChartFind";
import { createKinshipResolver, lineageClass } from "../match/kinship";
import { assocLinks, assocPaths, labelPaths, shortestPath, type RelationshipPath } from "../match/relationshipPath";
import { roleLabel } from "./edit/EventAssociates";
import { buildRelationshipChart, type ChartBox } from "../chart/relationshipLayout";
import { assocKind } from "../chart/familyGraph";
import { individualFieldRows } from "../review/fields";
import { useNameOf } from "./SettingsContext";
import { sexClass } from "./sex";
import { StartPersonSelector } from "./StartPersonSelector";
import { TreeNodeBox } from "./TreeNodeBox";
import { TreeNodePanel } from "./TreeNodePanel";
import { ChartMinimap } from "./ChartMinimap";
import { ZoomControls } from "./ZoomControls";
import { chartSlug } from "./exportSvg";
import { ChartExportMenu } from "./ChartExportMenu";
import { ChartPage } from "./ChartPage";
import { ChartSettings } from "./ChartSettings";
import { marriedNameOverride, useChartSettings } from "./ChartSettingsContext";
import { useChartShortcuts } from "../keyboard/useChartShortcuts";
import { useNodeColorer } from "./useNodeColorer";
import { ChartLegend } from "./ChartLegend";
import { AXIS_TINT } from "../chart/nodeColor";
import { OWN_BRANCH } from "../chart/kinshipWheel";
import { hoverInfoFrom, type HoverInfo } from "./useChartHover";
import { useAssocHover, useAssociationIndex } from "./useAssocHover";
import { hiddenName, useLivingNameOf } from "./useLivingName";
import { ChartHoverCard } from "./ChartHoverCard";
import { YearsText } from "./YearsText";
import { ArrowIcon } from "./icons/ArrowIcon";

const COLOR_SPINE = "var(--node-main)";
const COLOR_CONTEXT = "var(--faint)";

interface Props {
  mainDs: Dataset;
  startId: string;
  targetId: string;
  /** Main ids with unsaved edits — those boxes show the "M" badge. */
  /** Translated label for where Back lands (from the hub / App). */
  backLabel: string;
  onBack: () => void;
  /** Jump to a person in Edit mode (closes the chart). */
  onNavigate: (id: string) => void;
  /** The Charts-hub kind switcher, rendered under the toolbar. */
  kindSwitcher?: React.ReactNode;
  /** Reports target swaps up to the Charts hub, so switching to a pedigree
   *  chart roots on the person this diagram currently points at. */
  onTargetChange?: (id: string) => void;
  /** Reports a swap of the person the diagram measures from — the family
   *  website writes it into its address, so a link names the pair shown. */
  onStartChange?: (id: string) => void;
}

interface PathOption {
  path: RelationshipPath;
  label: string;
}

/**
 * Full-page top-down "relationship to the start person" diagram: the chain of
 * people connecting the start person to the target, drawn as two vertical rails
 * (start's line and the target's line) joined at the common-ancestor couple, with
 * parent couples beside each rail. A selector offers the shortest route plus
 * every distinct bloodline — and, where a godparent or a witness makes a
 * shorter connection or the only one, the route through them; clicking a
 * person opens the shared detail panel.
 */
export function RelationshipChart({ mainDs, startId, targetId, backLabel, onBack, onNavigate, kindSwitcher, onTargetChange, onStartChange }: Props) {
  const { t } = useTranslation();
  const { settings } = useChartSettings();
  const formatName = useNameOf(marriedNameOverride(settings.showMarriedName));
  const livingNameOf = useLivingNameOf();
  const assocHover = useAssocHover(mainDs);
  const [optionIdx, setOptionIdx] = useState(0);
  // Either endpoint can be swapped on this page without touching the app's start
  // person; the local picks reset whenever the page is (re)opened for a new pair.
  const [startSel, setStartSel] = useState(startId);
  const [targetSel, setTargetSel] = useState(targetId);
  const [picking, setPicking] = useState<"start" | "target" | null>(null);
  useEffect(() => setStartSel(startId), [startId]);
  useEffect(() => setTargetSel(targetId), [targetId]);

  const replace = useCallback(
    (side: "start" | "target", id: string) => {
      (side === "start" ? setStartSel : setTargetSel)(id);
      if (side === "target") onTargetChange?.(id);
      else onStartChange?.(id);
      setOptionIdx(0);
      setPicking(null);
    },
    [onTargetChange, onStartChange],
  );

  const nameOf = useCallback(
    (id: string) => {
      const indi = mainDs.individuals.get(id);
      return indi ? formatName(indi) : id;
    },
    [mainDs, formatName],
  );
  const yearsOf = (id: string) => {
    const indi = mainDs.individuals.get(id);
    if (!indi) return undefined;
    // The endpoint always shows the lifespan; Age appends "(N)" when it's on.
    return lifespanLine(
      { showLifespan: true, showAge: settings.showAge },
      { years: lifespanOf(indi), age: lifespanAge(indi) },
    );
  };

  // Every route the relationship label names (each bloodline, or for an in-law
  // a bloodline plus one marriage) first — the first is the default, so the
  // drawing always agrees with the label — then the shortest path through any
  // edge, unless it is one of those routes already. Last, what else ties the
  // two: each route over one godparent or witness, named after them, and the
  // path over several where that is shorter — or the only connection there is.
  const associationIndex = useAssociationIndex(mainDs);
  const ties = useMemo(() => assocLinks(mainDs, associationIndex()), [mainDs, associationIndex]);
  const options = useMemo<PathOption[]>(() => {
    const blood = labelPaths(mainDs, startSel, targetSel);
    const opts: PathOption[] = blood.map((path) => ({
      path,
      label: t("relpath.optBlood", { name: nameOf(path.steps[path.lcaIndex!].id), count: path.hops }),
    }));
    const shortest = shortestPath(mainDs, startSel, targetSel);
    if (shortest && !blood.some((b) => sameSteps(b, shortest))) {
      opts.push({ path: shortest, label: t("relpath.optShortest", { count: shortest.hops }) });
    }
    const single = assocPaths(mainDs, startSel, targetSel, ties);
    const viaOne = single.map((path): PathOption => {
      const link = path.steps.find((s) => s.assoc)!.assoc!;
      const associateId = link.associate ? link.id : path.steps[path.steps.findIndex((s) => s.assoc) - 1].id;
      const role = roleLabel(link.assoc, t, mainDs.individuals.get(associateId)?.sex);
      return {
        path,
        label: t("relpath.optAssocVia", { role: role.charAt(0).toLocaleUpperCase() + role.slice(1), name: nameOf(associateId), count: path.hops }),
      };
    });
    // Over several associations only where that is shorter than over any one
    // — and then first, as the shortest of them.
    const tied = ties.size ? shortestPath(mainDs, startSel, targetSel, ties) : undefined;
    if (tied?.kind === "assoc" && !single.some((p) => p.hops <= tied.hops)) {
      opts.push({ path: tied, label: t("relpath.optAssoc", { count: tied.hops }) });
    }
    opts.push(...viaOne);
    // Two routes that read alike — the same ancestor reached two ways — are
    // told apart by the first person only this one passes.
    return opts.map((o, i) => {
      const twin = opts.find((other, j) => j !== i && other.label === o.label);
      if (!twin) return o;
      const differs = o.path.steps.find((s, k) => s.id !== twin.path.steps[k]?.id);
      return differs ? { ...o, label: `${o.label} · ${nameOf(differs.id)}` } : o;
    });
  }, [mainDs, startSel, targetSel, t, nameOf, ties]);

  const { alignment } = settings;
  const current = options[Math.min(optionIdx, options.length - 1)]?.path;
  // Kinship-to-start resolver: one start-side pedigree walk, per-target caching.
  const kinshipOf = useMemo(() => createKinshipResolver(mainDs, startSel, t), [mainDs, startSel, t]);
  // Who the chart draws does not depend on the box height, so a first build
  // says whether anyone on it shows a kinship: a path over godparents or
  // in-laws may carry none, and a redacted living person never shows theirs.
  // The row is kept only then, so the toggle never changes the height alone.
  const kinshipDrawn = useMemo(() => {
    if (!settings.showKinship || !current) return false;
    return buildRelationshipChart(mainDs, current, alignment, undefined, formatName).boxes.some((b) => {
      const indi = mainDs.individuals.get(b.id);
      const redacted = settings.privacyLiving && (isPresumedLiving(indi, mainDs) || !!indi?.private);
      return !redacted && !!kinshipOf.label(b.id);
    });
  }, [settings.showKinship, settings.privacyLiving, current, mainDs, alignment, formatName, kinshipOf]);
  const display = useMemo(() => ({ ...settings, showKinship: kinshipDrawn }), [settings, kinshipDrawn]);
  const nodeH = nodeHeight(display);
  // Marriage label fields, when either toggle is on (else no labels are drawn).
  const marriageFields =
    settings.showMarriageDate || settings.showMarriagePlace
      ? { date: settings.showMarriageDate, place: settings.showMarriagePlace, full: settings.fullDates }
      : undefined;
  // An association's link says which role, in the associate's own form of the
  // word, with an arrow to them: the godfather, not the godchild.
  const assocText = (link: NonNullable<ReturnType<typeof buildRelationshipChart>["links"][number]["assoc"]>) => {
    const role = roleLabel(link.assoc, t, mainDs.individuals.get(link.associateId)?.sex);
    const lr = alignment === "lr";
    return link.far ? `${role} ${lr ? "↓" : "→"}` : `${lr ? "↑" : "←"} ${role}`;
  };
  const chart = useMemo(
    () => (current ? buildRelationshipChart(mainDs, current, alignment, nodeH, formatName) : undefined),
    [mainDs, current, alignment, nodeH, formatName],
  );

  // The shared Color axis over everyone drawn; on the plain axis the path
  // keeps its spine / context colours (the stroke width tells them apart on
  // any axis).
  // Each box with its generation from the start person, as the rows draw it,
  // so the Generation axis reads the chart the way the eye does.
  const subjects = useMemo(
    () => (chart?.boxes ?? []).map((b) => ({ indi: mainDs.individuals.get(b.id), pos: { gen: b.gen, branch: OWN_BRANCH } })),
    [chart, mainDs],
  );
  const colorer = useNodeColorer(mainDs, subjects, undefined, "noBranch");
  const colorFor = useMemo(
    () => (b: { id: string; onSpine: boolean; gen: number }) =>
      colorer.colorFor(mainDs.individuals.get(b.id), { gen: b.gen, branch: OWN_BRANCH }) ?? (b.onSpine ? COLOR_SPINE : COLOR_CONTEXT),
    [colorer, mainDs],
  );
  const tint = colorer.axis === "plain" ? undefined : AXIS_TINT;
  // The chart boxes keyed for `useTreeCanvas` (they satisfy ChartNode
  // structurally). The start box pins the initial scroll.
  const nodesByKey = useMemo(() => {
    const m = new Map<string, ChartBox>();
    for (const b of chart?.boxes ?? []) m.set(b.key, b);
    return m;
  }, [chart]);
  const laid = useMemo(
    () =>
      chart
        ? { root: nodesByKey.get(chart.rootKey) ?? chart.boxes[0], width: chart.width, height: chart.height }
        : undefined,
    [chart, nodesByKey],
  );

  const { canvasRef, zoomLayerRef, viewport, panning, scrollTo, scrollBy, canvasProps, selectedKey, setSelectedKey, selectNode, revealNode, zoom, zoomIn, zoomOut, resetZoom, setZoomTo, fitToScreen } =
    useTreeCanvas(laid, nodesByKey, alignment, false, nodeH, `${startSel}→${targetSel}:${optionIdx}:${alignment}`);

  // Find-in-chart. This diagram only draws one route, so somebody off it is the
  // usual case — finding them makes them the new target, redrawing the route.
  const findSources = useMemo(
    () => (chart?.boxes ?? []).map((b) => ({ key: b.key, people: [mainDs.individuals.get(b.id)] })),
    [chart, mainDs],
  );
  const retarget = useCallback((id: string) => replace("target", id), [replace]);
  const find = useChartFind(findSources, mainDs.individuals, revealNode, retarget);

  // +/− zoom, 0 reset, F fit, Esc leaves (kind digits are the Charts hub's).

  const selectedBox = chart?.boxes.find((b) => b.key === selectedKey);
  useChartShortcuts({
    zoomIn, zoomOut, resetZoom, fitToScreen, scrollBy,
    onEdit: selectedBox ? () => onNavigate(selectedBox.id) : undefined,
    onLeave: onBack,
  });
  const selectedIndi = selectedBox ? mainDs.individuals.get(selectedBox.id) : undefined;
  const selectedRows = useMemo(
    () => (selectedIndi ? individualFieldRows(t, selectedIndi, undefined, mainDs) : []),
    [t, selectedIndi, mainDs],
  );

  // The hover card for the box under the pointer (see EditTree's twin).
  const hoverInfoFor = useCallback(
    (key: string): HoverInfo | undefined => {
      const b = nodesByKey.get(key);
      if (!b) return undefined;
      const indi = mainDs.individuals.get(b.id);
      const age = lifespanAge(indi);
      return hoverInfoFrom(
        settings,
        {
          name: b.name,
          years: b.years,
          yearsApprox: lifespanApproxOf(indi),
          age,
          ageText: age !== undefined ? ageStandalone(t, b.sex, age) : undefined,
          place: placeLabel(indi),
          kinship: kinshipOf.label(b.id),
          kinshipLineage: kinshipOf.lineage(b.id),
          kinshipDirect: kinshipOf.direct(b.id),
          living: isPresumedLiving(indi, mainDs) || !!indi?.private,
          livingLabel: livingLabelFor(t, b.sex),
          livingName: livingNameOf(indi),
        },
        b.sex,
        t("tree.node.clickHint"),
        () => assocHover(indi),
      );
    },
    [nodesByKey, mainDs, settings, t, kinshipOf, livingNameOf, assocHover],
  );
  const kinship = kinshipOf.label(targetSel);
  const kinshipLineage = kinshipOf.lineage(targetSel);
  // Shared title for the SVG / PDF export header, and the download slug.
  // An endpoint the privacy setting hides is named in the file as in its box.
  const exportNameOf = (id: string) => {
    const indi = mainDs.individuals.get(id);
    return hiddenName(t, settings.privacyLiving, livingNameOf, indi, isPresumedLiving(indi, mainDs)) ?? nameOf(id);
  };
  const relchartTitle = `${exportNameOf(startSel)} → ${exportNameOf(targetSel)} — ${t("relpath.pageTitle")}`;
  const relchartSlug = chartSlug(exportNameOf(startSel), exportNameOf(targetSel), t("relpath.pageTitle"));

  // A title endpoint: the person's name + lifespan, clickable to swap that side.
  const renderEndpoint = (side: "start" | "target", id: string) => {
    const indi = mainDs.individuals.get(id);
    return (
      <button
        type="button"
        className={`relchart-endpoint${picking === side ? " active" : ""}`}
        onClick={() => setPicking(picking === side ? null : side)}
        title={t("relpath.replace")}
      >
        <span className={`tree-title-name ${sexClass(indi?.sex)}`}>{nameOf(id)}</span>
        {yearsOf(id) && (
          <span className="tree-title-years gm-data" title={lifespanTooltipOf(indi, settings.showAge, t) || undefined}>
            <YearsText text={yearsOf(id)!} approx={lifespanApproxOf(indi)} />
          </span>
        )}
        <span className="relchart-endpoint-edit" aria-hidden="true">✎</span>
      </button>
    );
  };

  return (
    <ChartPage
      backLabel={backLabel}
      onBack={onBack}
      title={
        <>
          {renderEndpoint("start", startSel)}
          <span className="tree-title-arrow" aria-hidden="true"><ArrowIcon dir="right" /></span>
          {renderEndpoint("target", targetSel)}
          {kinship && <span className={`tree-title-kinship ${lineageClass(kinshipLineage, kinshipOf.direct(targetSel))}`}>{kinship}</span>}
          <span className="tree-title-kind">{t("relpath.pageTitle")}</span>
        </>
      }
      actions={
        <>
          <ChartSettings lockedType="tree" colorAxes="noBranch" />
          <ChartExportMenu
            disabled={!chart}
            slug={relchartSlug}
            title={relchartTitle}
            legend={colorer.legend}
            gedcom={{ ds: mainDs, personIds: chart?.boxes.map((b) => b.id) ?? [] }}
            canvasRef={canvasRef}
          />
        </>
      }
      controlsLeft={kindSwitcher}
      controlsRight={<ChartFindBox find={find} />}
    >
      {picking && (
        <div className="tree-controls relchart-picker-bar">
          <span className="relchart-picker-label">
            {picking === "start" ? t("relpath.replaceStart") : t("relpath.replaceTarget")}
          </span>
          <StartPersonSelector
            key={picking}
            individuals={mainDs.individuals}
            startId={picking === "start" ? startSel : targetSel}
            onChange={(newId) => replace(picking, newId)}
            icon="search"
            autoFocus
            selectedAsPlaceholder={false}
            placeholder={t("relpath.searchPerson")}
            tooltip={t("relpath.searchPerson")}
          />
          <button
            className="relchart-picker-cancel"
            onClick={() => setPicking(null)}
            title={t("tree.close")}
            aria-label={t("tree.close")}
          >
            ×
          </button>
        </div>
      )}

      {options.length > 1 && (
        <div className="tree-controls">
          <label className="relchart-paths">
            {t("relpath.availablePaths")}
            <SelectMenu
              value={String(optionIdx)}
              onChange={(v) => setOptionIdx(Number(v))}
              options={options.map((o, i) => ({ value: String(i), label: o.label }))}
            />
          </label>
        </div>
      )}

      <div className="tree-canvas-wrap">
        <ChartLegend entries={colorer.legend} tint={tint} />
        <div className={`tree-canvas${panning ? " panning" : ""}`} ref={canvasRef} {...canvasProps}>
          {chart ? (
            <ChartZoom width={chart.width} height={chart.height} zoom={zoom} layerRef={zoomLayerRef}>
            <svg className="tree-svg" width={chart.width} height={chart.height} viewBox={`0 0 ${chart.width} ${chart.height}`} role="img">
              <g transform={`translate(${PAD},${PAD})`}>
                {chart.links.map((e) => (
                  <path
                    key={e.id}
                    className={`relchart-edge relchart-edge-${e.kind}${e.assoc ? ` relchart-edge-assoc-${assocKind(e.assoc.assoc.role)}` : ""}`}
                    d={e.d}
                  />
                ))}
                {chart.links.map((e) =>
                  e.assoc && e.mid ? (
                    <text key={`${e.id}-a`} className="tree-edge-label" x={e.mid.x} y={e.mid.y} textAnchor="middle" dominantBaseline="central">
                      {assocText(e.assoc)}
                    </text>
                  ) : null,
                )}
                {marriageFields &&
                  chart.links.map((e) => {
                    const text = e.mid && formatMarriage(e.marriage, marriageFields, settings.privacyLiving);
                    return text && e.mid ? (
                      <text
                        key={`${e.id}-m`}
                        className="tree-edge-label gm-data"
                        x={e.mid.x}
                        y={e.mid.y}
                        textAnchor="middle"
                        dominantBaseline="central"
                      >
                        <YearsText text={text} approx={marriageApprox(e.marriage, text)} svg />
                      </text>
                    ) : null;
                  })}
                {chart.boxes.map((b) => {
                  const color = colorFor(b);
                  const indi = mainDs.individuals.get(b.id);
                  return (
                    <g
                      key={b.key}
                      transform={`translate(${b.x},${b.y})`}
                      className={`tree-node relchart-node${b.key === selectedKey ? " selected" : ""}${b.key === find.hitKey ? " find-hit" : ""}${b.role ? ` is-${b.role}` : ""}`}
                      data-key={b.key}
                      tabIndex={0}
                      role="button"
                      aria-label={b.name}
                      aria-pressed={b.key === selectedKey}
                      onClick={() => selectNode(b.key)}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        e.preventDefault();
                        selectNode(b.key);
                      }}
                    >
                      <TreeNodeBox
                        tint={tint}
                        name={b.name}
                        years={b.years}
                        yearsApprox={lifespanApproxOf(indi)}
                        dates={datesTooltipOf(indi) || undefined}
                        age={lifespanAge(indi)}
                        place={placeLabel(indi)}
                        address={addressLabel(indi)}
                        familyCounts={familyCounts(indi, mainDs)}
                        sex={b.sex}
                        color={color}
                        strokeWidth={b.onSpine ? 2.5 : 1.5}
                        kinship={kinshipOf.label(b.id)}
                        kinshipLineage={kinshipOf.lineage(b.id)}
                        kinshipDirect={kinshipOf.direct(b.id)}
                        photo={indi ? { node: { main: { raw: indi.raw } }, mainRecords: mainDs.records, mainRefCtx: { dataset: mainDs, onNavigate } } : undefined}
                        display={display}
                        living={isPresumedLiving(indi, mainDs) || !!indi?.private}
                        livingName={livingNameOf(indi)}
                        nodeH={nodeH}
                      />
                    </g>
                  );
                })}
              </g>
            </svg>
            </ChartZoom>
          ) : (
            <p className="muted">{t("relpath.none")}</p>
          )}
        </div>

        <ChartHoverCard canvasRef={canvasRef} infoFor={hoverInfoFor} />
        {chart && (
          <ChartMinimap
            contentW={chart.width}
            contentH={chart.height}
            viewport={viewport}
            zoom={zoom}
            nodes={chart.boxes}
            fill={colorFor}
            nodeH={nodeH}
            onScrollTo={scrollTo}
          />
        )}

        {chart && (
          <ZoomControls zoom={zoom} onZoomIn={zoomIn} onZoomOut={zoomOut} onFit={fitToScreen} onSetZoom={setZoomTo} />
        )}

        {selectedBox && selectedIndi && (
          <TreeNodePanel
            node={selectedBox}
            personId={selectedBox.id}
            swatch={colorFor(selectedBox)}
            rows={selectedRows}
            mainPerson={{ linkable: (id) => mainDs.individuals.has(id), onNavigate }}
            mainLabel={t("tree.main")}
            singleColumn
            kinship={kinshipOf.label(selectedBox.id)}
            kinshipLineage={lineageClass(kinshipOf.lineage(selectedBox.id), kinshipOf.direct(selectedBox.id))}
            onClose={() => setSelectedKey(null)}
            onSetRoot={() => onNavigate(selectedBox.id)}
            rootLabel={t("relpath.openInEdit")}
          />
        )}
      </div>
    </ChartPage>
  );
}

function sameSteps(a: RelationshipPath, b: RelationshipPath): boolean {
  return a.steps.length === b.steps.length && a.steps.every((s, i) => s.id === b.steps[i].id);
}
