import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { STATUS_KEY } from "../keyboard/shortcuts";
import { useTranslation } from "react-i18next";
import type { Dataset } from "../gedcom/types";
import type { MatchCandidate, MatchResult } from "../match/types";
import { individualFieldRows } from "../review/fields";
import { decisionKey, importKey, parseImportKey, pendingJoins, type CandidateDecision, type ImportDirection, type MatchDecisionStatus } from "../review/types";
import { previewBranchJoins } from "../merge/materialize";
import type { ImportBranchRequest } from "../merge/applyRelations";
import { lifespanOf } from "../gedcom/lifespan";
import { TreeNodePanel } from "./TreeNodePanel";
import { ConsolidatedBadge } from "./ConsolidatedBadge";
import { createKinshipResolver, lineageClass } from "../match/kinship";
import type { Lineage } from "../match/relationshipPath";
import { sexClass } from "./sex";
import { YearsText } from "./YearsText";
import {
  buildPersonTree,
  buildMatchMaps,
  countImportable,
  countTreePeople,
  pruneTree,
  someTreeNode,
  treeDepth,
  type MatchMaps,
  type NodeStatus,
  type TreeMode,
  type TreeNode,
} from "../chart/personTree";
import { Segmented, type SegmentedItem } from "./Segmented";
import { useFanChart } from "./useFanChart";
import { ChartZoom } from "./ChartZoom";
import { FanChartBody } from "./FanChartBody";
import {
  ANCESTOR_KEY_PREFIX,
  bowtieHalf,
  flatten,
  flattenBowtie,
  isBowtie,
  TEXT_X_PHOTO,
  TEXT_X_PLAIN,
  addressOverflows,
  layout,
  layoutBowtie,
  layoutGrid,
  nodeHeight,
  type BowtieLaid,
  type ChartDirection,
  type Placed,
} from "../chart/treeLayout";
import { formatMarriage, modeSummary } from "../chart/nodeDisplay";
import { useTreeCanvas } from "./useTreeCanvas";
import { ChartFindBox } from "./ChartFindBox";
import { useChartFind } from "./useChartFind";
import { ChartMinimap } from "./ChartMinimap";
import { TreeSvg } from "./TreeSvg";
import { ZoomControls } from "./ZoomControls";
import { collectFirstFilePath } from "./PersonMedia";
import { useMediaFolder } from "./MediaFolderContext";
import { chartSlug } from "./exportSvg";
import { ChartExportMenu } from "./ChartExportMenu";
import { ChartPage } from "./ChartPage";
import { ChartSettings } from "./ChartSettings";
import { marriedNameOverride, pedigreeVariant, useChartSettings, type PedigreeType } from "./ChartSettingsContext";
import { ChartKindTabs, PEDIGREE_KINDS, PedigreeVariantTabs } from "./ChartKindTabs";
import { useDateDisplayKey, useNameOf, useSettingsSlice } from "./SettingsContext";
import { useChartShortcuts } from "../keyboard/useChartShortcuts";
import { ScoreBadge } from "./ScoreBadge";

/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["showKinship"] as const;

interface Props {
  mainDs: Dataset;
  compareDs: Dataset;
  matches: MatchResult;
  rootMainId?: string;
  rootCompareId?: string;
  /** Ancestors, descendants, or both at once (the bowtie). */
  mode: ChartDirection;
  onModeChange: (mode: ChartDirection) => void;
  /** Re-root the tree on another person (clicked from a node's relative links). */
  onReroot: (mainId?: string, compareId?: string) => void;
  onBack: () => void;
  /** Leave the tree and open this match pair back in the Matches list. */
  onShowInMatches: (mainId: string, compareId: string) => void;
  /** Decisions by pair key, so matched nodes can show + set their status. */
  decisions: Map<string, CandidateDecision>;
  /** Main ids with unsaved edits — those nodes show an "M" badge. */
  changedPersonIds: Set<string>;
  /** Toggle a matched node's decision status (confirm / reject / defer). */
  onDecide: (mainId: string, compareId: string, status: MatchDecisionStatus) => void;
  /** Keys (`importKey(direction, incomingId)`) of incoming branches marked to graft on save. */
  importBranches: Set<string>;
  /** Toggle "bring in this incoming person's ancestors/descendants on save". */
  onToggleImport: (direction: ImportDirection, incomingId: string) => void;
  /** Start person ID in the main dataset, used to show kinship labels on nodes. */
  startId?: string;
  /** Jump to a main-side person in Edit mode (closes the tree). */
  onOpenInEdit?: (mainId: string) => void;
}

/** The three actionable decisions, in button order. */
const DECISION_STATUSES: Exclude<MatchDecisionStatus, "undecided">[] = [
  "confirmed",
  "rejected",
  "deferred",
];

/** Per-status colour, drawn from the Heritage Pine node tokens so it follows the
   theme. Used for the node border, legend swatches, and minimap dots. */
const STATUS_COLOR: Record<NodeStatus, string> = {
  match: "var(--node-match)",
  minor: "var(--node-minor)",
  major: "var(--node-major)",
  "main-only": "var(--node-main)",
  "incoming-only": "var(--node-incoming)",
};

const LEGEND_ORDER: NodeStatus[] = [
  "match",
  "minor",
  "major",
  "main-only",
  "incoming-only",
];

const LEGEND_KEY: Record<NodeStatus, string> = {
  match: "tree.legend.match",
  minor: "tree.legend.minor",
  major: "tree.legend.major",
  "main-only": "tree.legend.mainOnly",
  "incoming-only": "tree.legend.incomingOnly",
};


export function CompareTree({
  mainDs,
  compareDs,
  matches,
  rootMainId,
  rootCompareId,
  mode: direction,
  onModeChange,
  onReroot,
  onBack,
  onShowInMatches,
  decisions,
  changedPersonIds,
  onDecide,
  importBranches,
  onToggleImport,
  startId,
  onOpenInEdit,
}: Props) {
  const { t } = useTranslation();
  // Names read as the Name-display settings say (married surname, order, …) —
  // the same formatter the lists, the timeline and the reports use.
  const { settings: chartSettings } = useChartSettings();
  const nameOf = useNameOf(marriedNameOverride(chartSettings.showMarriedName));

  // A node whose main record has unsaved edits gets an "M" badge, matching the
  // Edit tree and relative cards.
  const isModified = useCallback(
    (n: TreeNode): boolean => !!n.main && changedPersonIds.has(n.main.id),
    [changedPersonIds],
  );

  // A matched node (both sides present) carries a decision; resolve its status
  // and localized letter for the badge next to its lifespan. The badge's colour
  // comes from CSS (`.status-chip.<status>`), matching the same chip used in
  // Edit and Merge. Undecided → no badge.
  const decisionOf = useCallback(
    (n: TreeNode): { status: Exclude<MatchDecisionStatus, "undecided">; letter: string } | undefined => {
      // A rejected pairing prunes the incoming side from the tree, so the root
      // node would lose its `incoming` — fall back to the root compare id (the
      // pair the tree was opened on) so the decided root still shows its badge.
      const compareId = n.incoming?.id ?? (n.main?.id === rootMainId ? rootCompareId : undefined);
      if (!n.main || !compareId) return undefined;
      const d = decisions.get(decisionKey("individual", n.main.id, compareId));
      if (!d || d.status === "undecided") return undefined;
      return {
        status: d.status,
        letter: t(`status.${d.status}`).charAt(0).toUpperCase(),
      };
    },
    [decisions, t, rootMainId, rootCompareId],
  );

  // The root pair's decision drives the C/D/R chip in the title — looked up from
  // the props ids directly so it survives the rejection pruning above.
  const rootStatus =
    rootMainId && rootCompareId
      ? decisions.get(decisionKey("individual", rootMainId, rootCompareId))?.status
      : undefined;

  // Kinship-to-start resolver: one start-side pedigree walk, per-target caching —
  // labelling every node costs each person once, not two walks per node per render.
  const kinship = useMemo(
    () => (startId ? createKinshipResolver(mainDs, startId, t) : undefined),
    [startId, mainDs, t],
  );
  const kinshipOf = useCallback(
    (n: TreeNode): string | undefined => (n.main ? kinship?.label(n.main.id) : undefined),
    [kinship],
  );
  const lineageOf = useCallback(
    (n: TreeNode): Lineage | undefined => (n.main ? kinship?.lineage(n.main.id) : undefined),
    [kinship],
  );
  const directOf = useCallback(
    (n: TreeNode) => (n.main ? kinship?.direct(n.main.id) ?? false : false),
    [kinship],
  );

  // A photo's "referenced by" link re-roots the tree on that person, on the
  // side (main/compare) the photo came from.
  const mainRefCtx = useMemo(
    () => ({ dataset: mainDs, onNavigate: (id: string) => onReroot(id, undefined) }),
    [mainDs, onReroot],
  );
  const compareRefCtx = useMemo(
    () => ({ dataset: compareDs, onNavigate: (id: string) => onReroot(undefined, id) }),
    [compareDs, onReroot],
  );

  const rootMain = rootMainId ? mainDs.individuals.get(rootMainId) : undefined;
  const rootIncoming = rootCompareId ? compareDs.individuals.get(rootCompareId) : undefined;

  const maps = useMemo(() => buildMatchMaps(matches), [matches]);

  // A rejected pairing prunes the incoming side from the tree (see
  // buildPersonTree): the two records are declared different people.
  const isRejected = useCallback(
    (mainId: string, compareId: string) =>
      decisions.get(decisionKey("individual", mainId, compareId))?.status === "rejected",
    [decisions],
  );

  const { settings, setType } = useChartSettings();
  // Grid is a layered chart (it reuses the tidy-tree SVG path); only fan/circle
  // are radial.
  const radial = settings.type === "fan";
  const isGrid = !radial && settings.treeLayout === "grid";
  // "Both" is the bowtie: the layered chart draws the ancestors before the
  // root and the descendants after it; the radial chart shares one circle
  // between the two. `mode` is the one direction the single-direction code
  // paths still read.
  const bowtie = direction === "both";
  const mode: TreeMode = bowtie ? "ancestors" : direction;
  // The radial bowtie is a full circle whatever the shape setting says.
  const variant = bowtie && radial ? "circle" : pedigreeVariant(settings);

  // Both directions build once per root/dataset/decisions: they feed the
  // mode-button counts and the current direction's chart, layered or radial —
  // so switching direction or chart type never rebuilds a tree.
  const dateDisplay = useDateDisplayKey();
  const trees = useMemo(() => {
    // The trees carry dates as the screen writes them: a new Date display builds them anew.
    void dateDisplay;
    return {
      ancestors: buildPersonTree(t, rootMain, rootIncoming, mainDs, compareDs, maps, "ancestors", isRejected, nameOf),
      descendants: buildPersonTree(t, rootMain, rootIncoming, mainDs, compareDs, maps, "descendants", isRejected, nameOf),
    };
  }, [t, rootMain, rootIncoming, mainDs, compareDs, maps, isRejected, nameOf, dateDisplay]);
  // How deep each direction reaches, and the trees as the generation limit
  // leaves them — the full trees stay behind for the counts and the "of N"
  // readout, so raising the limit never rebuilds anything.
  const depths = useMemo(
    () => ({ ancestors: treeDepth(trees.ancestors), descendants: treeDepth(trees.descendants) }),
    [trees],
  );
  const limit = settings.maxGenerations;
  const shown = useMemo(
    () => ({
      ancestors: limit === null ? trees.ancestors : pruneTree(trees.ancestors, limit),
      descendants: limit === null ? trees.descendants : pruneTree(trees.descendants, limit),
    }),
    [trees, limit],
  );
  const tree = shown[mode];
  // The trees on screen: both halves of a bowtie, else the direction's.
  const drawn = useMemo(
    () => (bowtie ? [shown.ancestors, shown.descendants] : [tree]),
    [bowtie, shown, tree],
  );
  // How deep what is on screen goes: the bowtie's deeper half, else the
  // direction's tree.
  const shownDepth = bowtie ? Math.max(depths.ancestors, depths.descendants) : depths[mode];
  // "4 of 9 generations" while the limit actually cuts the chart — shown on
  // the page and in the export header, so a partial chart never reads as whole.
  const genNote =
    limit !== null && limit < shownDepth
      ? t("tree.gen.shown", { n: limit, of: shownDepth })
      : undefined;
  // What the "+N" marker says: the half decides who is missing, and the
  // tooltip names the limit that hid them.
  // `atLimit` lets a chart that ran out of room of its own (the radial rings)
  // name its own cap instead of the generation setting's.
  const hiddenTitleFor = useCallback(
    (half: TreeMode, count: number, atLimit?: number) =>
      t(half === "ancestors" ? "tree.node.hiddenAncestors" : "tree.node.hiddenDescendants", {
        count,
        limit: atLimit ?? limit ?? 0,
      }),
    [t, limit],
  );
  // The radial body hands the segment's key along, the layered one its node:
  // either says which half of a bowtie the marker is on.
  const hiddenTitle = useCallback(
    (count: number, atLimit?: number, key?: string) =>
      hiddenTitleFor(bowtie && key ? bowtieHalf(key) : mode, count, atLimit),
    [hiddenTitleFor, bowtie, mode],
  );
  const treeHiddenTitle = useCallback(
    (count: number, node: Placed) => hiddenTitleFor(bowtie ? bowtieHalf(node.key) : mode, count),
    [hiddenTitleFor, bowtie, mode],
  );

  // Incoming-only people each direction could graft, shown on the mode buttons —
  // the same counts the Compare Tree button surfaces in Merge mode.
  const { importCounts, peopleCounts } = useMemo(() => ({
    importCounts: {
      ancestors: trees.ancestors ? countImportable(trees.ancestors) : 0,
      descendants: trees.descendants ? countImportable(trees.descendants) : 0,
    },
    peopleCounts: {
      ancestors: countTreePeople(trees.ancestors),
      descendants: countTreePeople(trees.descendants),
    },
  }), [trees]);

  const appSettings = useSettingsSlice(SETTINGS_KEYS);
  const { alignment } = settings;
  // Kinship can only show when there's a start person to measure against, and
  // only for a chart with someone related to them on it; gate it so the box
  // height doesn't reserve an always-empty kinship row.
  const kinshipOn = settings.showKinship && appSettings.showKinship && !!kinship;
  const kinshipDrawn = useMemo(
    // A redacted living person never shows a kinship row.
    () => kinshipOn && drawn.some((root) => someTreeNode(root, (n) => !(settings.privacyLiving && n.living) && !!kinshipOf(n))),
    [kinshipOn, settings.privacyLiving, drawn, kinshipOf],
  );
  // An address too long for one row gives every box a second one for it. A
  // chart drawing photos measures by the narrower row beside one.
  const mediaFolder = useMediaFolder().folderName;
  const addressTextX = settings.showPhoto && mediaFolder ? TEXT_X_PHOTO : TEXT_X_PLAIN;
  // And a chart where nobody has an address keeps no row for one.
  const addressLines = useMemo<0 | 1 | 2>(() => {
    if (!settings.showAddress) return 0;
    // A redacted living person shows no address.
    const shows = (n: TreeNode) => !!n.address && !(settings.privacyLiving && n.living);
    if (drawn.some((root) => someTreeNode(root, (n) => shows(n) && addressOverflows(n.address, addressTextX)))) return 2;
    return drawn.some((root) => someTreeNode(root, shows)) ? 1 : 0;
  }, [settings.showAddress, settings.privacyLiving, addressTextX, drawn]);
  const display = useMemo(() => ({ ...settings, showKinship: kinshipDrawn, addressLines }), [settings, kinshipDrawn, addressLines]);
  // Box height grows per enabled detail row (lifespan / place / kinship); thread it
  // through the layout, connectors, canvas centring, minimap, and the node boxes.
  const nodeH = nodeHeight(display);
  const laid = useMemo<BowtieLaid | ReturnType<typeof layout> | undefined>(
    () =>
      bowtie && shown.ancestors && shown.descendants
        ? layoutBowtie(shown.ancestors, shown.descendants, alignment, nodeH, isGrid)
        : tree
          ? isGrid ? layoutGrid(tree, alignment, nodeH) : layout(tree, alignment, nodeH)
          : undefined,
    [bowtie, shown, tree, alignment, isGrid, nodeH],
  );
  const marriageLabel = useMemo(() => {
    if (!display.showMarriageDate && !display.showMarriagePlace) return undefined;
    const fields = { date: display.showMarriageDate, place: display.showMarriagePlace, full: display.fullDates };
    // formatMarriage redacts a couple with a living partner itself; the node
    // being living says nothing about its parents' wedding.
    return (node: TreeNode) => formatMarriage(node.marriage, fields, display.privacyLiving);
  }, [display.showMarriageDate, display.showMarriagePlace, display.fullDates, display.privacyLiving]);
  const flat = useMemo(
    () =>
      !laid
        ? undefined
        : isBowtie(laid)
          ? flattenBowtie(laid, alignment, isGrid ? "elbow" : "curve", nodeH, marriageLabel)
          : flatten(laid.root, alignment, isGrid ? "elbow" : "curve", nodeH, marriageLabel, mode === "ancestors"),
    [laid, alignment, isGrid, nodeH, marriageLabel, mode],
  );

  // What "print in sheets" splits: the layered charts only — a fan has no
  // rectangular branches to cut. It re-lays the very same tree the canvas
  // draws; a bowtie hands over both its halves.
  const sheetSource = useMemo(
    () =>
      !radial && tree && (!bowtie || shown.descendants)
        ? { tree, bowtie: bowtie ? shown.descendants : undefined, alignment, grid: isGrid, nodeH, marriageLabel, ancestors: mode === "ancestors" }
        : undefined,
    [radial, bowtie, tree, shown, alignment, isGrid, nodeH, marriageLabel, mode],
  );

  // Radial (fan / circle) chart of the current direction — reuses the prebuilt
  // tree, so switching direction is a re-layout, not a rebuild.
  const { folderName } = useMediaFolder();
  const hasPhoto = useCallback(
    (n: TreeNode) =>
      !!folderName &&
      ((!!n.main && !!collectFirstFilePath(n.main.raw, mainDs.records)) ||
        (!!n.incoming && !!collectFirstFilePath(n.incoming.raw, compareDs.records))),
    [folderName, mainDs, compareDs],
  );
  // Kinship to the start person, shown in place of a redacted living person's name.
  const fanKinshipOf = useCallback(
    (n: TreeNode) => (n.main ? kinship?.label(n.main.id) : undefined),
    [kinship],
  );
  const { fan, nodes: fanNodes, laid: fanLaid } = useFanChart(
    radial ? tree : undefined,
    settings.fanShape,
    { mode: bowtie ? "both" : mode, other: bowtie ? shown.descendants : undefined, hasPhoto, display, kinshipOf: fanKinshipOf },
  );

  const colorOf = useCallback((n: TreeNode) => STATUS_COLOR[n.status], []);

  // Keys of incoming-only nodes that an active "import ancestors/descendants"
  // branch would bring in as new records: a node is covered once it, or any of
  // its render-tree ancestors, has its import toggled on for the tree's
  // direction. A rendered tree is exactly the graft direction, so coverage =
  // subtree; a bowtie covers each half in its own direction.
  const willImport = useMemo(() => {
    const set = new Set<string>();
    const cover = (root: TreeNode | undefined, dir: TreeMode, prefix: string) => {
      if (!root) return;
      const isAnchor = (n: TreeNode) => !!n.incoming && importBranches.has(importKey(dir, n.incoming.id));
      (function walk(n: TreeNode, covered: boolean) {
        const active = covered || isAnchor(n);
        if (active && n.status === "incoming-only") set.add(prefix + n.key);
        for (const p of n.partners) {
          const pActive = active || isAnchor(p);
          if (pActive && p.status === "incoming-only") set.add(prefix + p.key);
          for (const c of p.children) walk(c, pActive);
        }
        for (const c of n.children) walk(c, active);
      })(root, false);
    };
    if (!bowtie) {
      cover(tree, mode, "");
      return set;
    }
    cover(shown.descendants, "descendants", "");
    // The layered bowtie's ancestor half carries prefixed keys; the fan's
    // segments keep their tree node's own.
    const prefix = radial ? "" : ANCESTOR_KEY_PREFIX;
    cover(shown.ancestors, "ancestors", prefix);
    // The root is drawn once, on the descendant side.
    if (shown.ancestors && set.has(prefix + shown.ancestors.key)) set.add(shown.ancestors.key);
    return set;
  }, [bowtie, radial, tree, shown, importBranches, mode]);

  // Incoming people the save will join to a record the main file already has
  // on the matcher's word alone — a relative a confirmed match takes, or a
  // person a marked branch reaches: incoming id → that main id. The branches
  // are walked the way the save walks them, dry.
  const joins = useMemo(() => {
    const out = pendingJoins(decisions);
    const requests: ImportBranchRequest[] = [];
    for (const key of importBranches) {
      const parsed = parseImportKey(key);
      if (parsed) requests.push({ incomingId: parsed.incomingId, direction: parsed.direction });
    }
    if (requests.length) {
      for (const j of previewBranchJoins(mainDs, compareDs, matches, decisions, requests, t)) out.set(j.compareId, j.mainId);
    }
    return out;
  }, [mainDs, compareDs, matches, decisions, importBranches, t]);

  // The badge a node shows next to its lifespan: a join left to the save (⚠,
  // named in its tooltip), a decided match's C/D/R, or "I" (Incoming) for an
  // incoming-only person an active graft will bring in.
  const badgeOf = useCallback(
    (n: TreeNode): { status: string; letter: string; title?: string } | undefined => {
      // "Name 1768–1848 (I12)" — a record the tooltip points at.
      const label = (ds: Dataset, id: string) => {
        const indi = ds.individuals.get(id);
        const years = lifespanOf(indi);
        return `${indi ? nameOf(indi) : id}${years ? ` ${years}` : ""} (${id.replace(/@/g, "")})`;
      };
      const joinedTo = n.incoming ? joins.get(n.incoming.id) : undefined;
      if (joinedTo) {
        return { status: "join", letter: "⚠", title: t("tree.join.title", { name: label(mainDs, joinedTo) }) };
      }
      // A child paired by name and birth year against the matcher's own pairing.
      if (n.matchedElsewhere) {
        const { compareId, mainId } = n.matchedElsewhere;
        const lines = [t("tree.matchedElsewhere.title")];
        if (compareId) lines.push(t("tree.matchedElsewhere.main", { name: label(compareDs, compareId) }));
        if (mainId) lines.push(t("tree.matchedElsewhere.incoming", { name: label(mainDs, mainId) }));
        return { status: "join", letter: "⚠", title: lines.join("\n") };
      }
      const dec = decisionOf(n);
      if (dec) return dec;
      if (n.status === "incoming-only" && willImport.has(n.key)) {
        return { status: "incoming", letter: t("status.incoming").charAt(0).toUpperCase() };
      }
      return undefined;
    },
    [decisionOf, willImport, joins, mainDs, compareDs, nameOf, t],
  );

  const rootName = tree?.name ?? "";
  const rootYears = tree?.years ?? "";
  // Root person's kinship to the start person, shown in the title.
  const rootKinship = rootMainId ? kinship?.label(rootMainId) : undefined;
  const rootLineage = rootMainId ? kinship?.lineage(rootMainId) : undefined;
  const rootDirect = rootMainId ? kinship?.direct(rootMainId) : undefined;
  // Shared title for the SVG / PDF export header.
  const compareTreeTitle = [rootName, rootYears, "—", t("tree.title"), genNote && `· ${genNote}`]
    .filter(Boolean)
    .join(" ");

  // Per-segment badge for the radial chart: the decision / import "I" letter, or
  // an "M" for an edited main — same information as the tree node badges.
  const fanBadgeOf = useCallback(
    (n: TreeNode) => {
      const b = badgeOf(n);
      if (b) return { cls: `tree-node-decision ${b.status}`, letter: b.letter };
      if (isModified(n)) return { fill: "var(--node-minor)", textFill: "var(--bg)", letter: t("edit.tree.modified").charAt(0) };
      return undefined;
    },
    [badgeOf, isModified, t],
  );

  const nodesByKey = useMemo(() => {
    const map = new Map<string, Placed>();
    for (const n of flat?.nodes ?? []) if (!map.has(n.key)) map.set(n.key, n);
    return map;
  }, [flat]);

  const activeLaid = radial ? fanLaid : laid;
  const activeNodes = radial ? fanNodes : nodesByKey;

  // Viewport, grab-to-pan, zoom, root re-centring, and node selection.
  const { canvasRef, zoomLayerRef, viewport, panning, scrollTo, scrollBy, canvasProps, selectedKey, setSelectedKey, selectNode, revealNode, zoom, zoomIn, zoomOut, resetZoom, setZoomTo, fitToScreen } =
    useTreeCanvas(activeLaid, activeNodes, alignment, radial, nodeH, `${rootMainId ?? ""}:${rootCompareId ?? ""}:${direction}:${variant}:${alignment}`, bowtie);

  // Find-in-chart. A node here can draw a matched pair, so both sides are
  // searchable — the incoming spelling of a name finds the node just as well.
  const findSources = useMemo(
    () =>
      radial
        ? (fan?.segments ?? []).map((s) => ({ key: s.key, people: [s.node.main, s.node.incoming] }))
        : (flat?.nodes ?? []).map((n) => ({ key: n.key, people: [n.main, n.incoming] })),
    [radial, fan, flat],
  );
  const rerootMain = useCallback((id: string) => onReroot(id, undefined), [onReroot]);
  // Identity-stable across renders — the chart bodies are memoized, and an
  // inline arrow here would void that on every zoom/scroll tick.
  const hiddenJump = useCallback(
    (n: TreeNode) => { if (n.main) onReroot(n.main.id, n.incoming?.id); },
    [onReroot],
  );
  const find = useChartFind(findSources, mainDs.individuals, revealNode, rerootMain);

  // The direction row: each side's head-count, and how many of those people
  // the incoming file brings — then both sides at once.
  const importCount = (dir: TreeMode) =>
    importCounts[dir] > 0 && (
      <span className="tree-import-count">{dir === "ancestors" ? "▲" : "▼"}{importCounts[dir]}</span>
    );
  const directions: SegmentedItem<ChartDirection>[] = [
    ...(["ancestors", "descendants"] as const).map((dir) => ({
      key: dir,
      title: modeSummary(t, peopleCounts[dir], depths[dir]),
      label: (
        <>
          {t(`tree.${dir}`)}
          <span className="tree-mode-count">{peopleCounts[dir]}</span>
          {importCount(dir)}
        </>
      ),
    })),
    {
      key: "both",
      title: t("tree.both.tooltip"),
      label: (
        <>
          {t("tree.both")}
          <span className="tree-mode-count">{peopleCounts.ancestors + peopleCounts.descendants}</span>
          {importCount("ancestors")}
          {importCount("descendants")}
        </>
      ),
    },
  ];

  // The selected person — a laid tree node or a fan segment's ancestor node;
  // both are `TreeNode`s, read identically by the detail panel.
  const selected: TreeNode | undefined = radial
    ? fan?.segments.find((s) => s.key === selectedKey)?.node
    : selectedKey
      ? nodesByKey.get(selectedKey)
      : undefined;
  // The selected pair's own row in the match list, for its score — looked up
  // once per selection, not per node.
  const selectedMainId = selected?.main?.id;
  const selectedCompareId = selected?.incoming?.id;

  // +/− zoom, 0 reset, F fit, A/D direction, digits 1–4 for the chart kind;
  // C/R/D decide the selected pair as the panel's buttons do — while one is
  // selected, D defers it rather than switching to descendants.
  useChartShortcuts({
    scrollBy,
    zoomIn,
    zoomOut,
    resetZoom,
    fitToScreen,
    onMode: onModeChange,
    kinds: PEDIGREE_KINDS,
    onKind: (k) => setType(k as PedigreeType),
    onLeave: onBack,
    onDecide: selectedMainId && selectedCompareId
      ? (status) => onDecide(selectedMainId, selectedCompareId, status)
      : undefined,
  });
  // The branches the selected person can bring: the one their tree draws —
  // on a bowtie the half they stand in, and for its root both.
  const selectedIncomingId = selected?.incoming?.id;
  const selectedIsRoot = !!selectedKey && selectedKey === activeLaid?.root.key;
  const selectedImports = useMemo<BranchImport[]>(() => {
    if (!selected || !selectedIncomingId || !selectedKey) return [];
    const entry = (dir: TreeMode, node: TreeNode): BranchImport => ({
      direction: dir,
      count: countImportable(node),
      active: importBranches.has(importKey(dir, selectedIncomingId)),
    });
    if (!bowtie) return [entry(mode, selected)];
    if (!selectedIsRoot) return [entry(bowtieHalf(selectedKey), selected)];
    return [...(shown.ancestors ? [entry("ancestors", shown.ancestors)] : []), entry("descendants", selected)];
  }, [selected, selectedIncomingId, selectedKey, selectedIsRoot, bowtie, mode, shown, importBranches]);
  const selectedCandidate = useMemo(
    () => selectedMainId && selectedCompareId
      ? matches.individuals.find((c) => c.mainId === selectedMainId && c.compareId === selectedCompareId)
      : undefined,
    [matches, selectedMainId, selectedCompareId],
  );

  return (
    <ChartPage
      backLabel={t("tree.back")}
      onBack={onBack}
      title={
        rootName ? (
          <>
            <span className={`tree-title-name ${sexClass(tree?.sex ?? "U")}`}>{rootName}</span>
            {rootYears && (
              <span className="tree-title-years gm-data" title={tree?.dates}>
                <YearsText text={rootYears} approx={tree?.yearsApprox} />
              </span>
            )}
            <span className="tree-title-break" aria-hidden="true" />
            {rootKinship && <span className={`tree-title-kinship ${lineageClass(rootLineage, rootDirect)}`}>{rootKinship}</span>}
            {rootStatus && rootStatus !== "undecided" && (
              <span className={`status-chip ${rootStatus}`} title={t(`status.${rootStatus}`)}>
                {t(`status.${rootStatus}`).charAt(0)}
              </span>
            )}
            <span className="tree-title-kind">{genNote ? `${t("tree.title")} · ${genNote}` : t("tree.title")}</span>
          </>
        ) : (
          t("tree.title")
        )
      }
      actions={
        <>
          {/* No Color axis here: this chart paints every node by what the
              merge found — main, incoming, conflict — and that is the whole
              point of looking at it. */}
          <ChartSettings availableGenerations={shownDepth} colorAxes="none" />
          <ChartExportMenu
            disabled={!activeLaid}
            slug={chartSlug(rootName, t(bowtie ? "tree.bowtie" : `tree.${mode}`))}
            title={compareTreeTitle}
            canvasRef={canvasRef}
            sheets={sheetSource}
          />
        </>
      }
      controlsLeft={
        <>
          <ChartKindTabs
            kinds={PEDIGREE_KINDS}
            value={settings.type}
            onChange={(k) => setType(k as PedigreeType)}
          />
          <PedigreeVariantTabs hideShape={bowtie} />
          <Segmented label={t("tree.direction")} value={direction} onChange={onModeChange} items={directions} />
        </>
      }
      controlsRight={
        <div className="tree-controls-right">
          <ChartFindBox find={find} />
          <TreeLegend nodes={flat?.nodes ?? []} selectedKey={selectedKey} onPick={selectNode} />
        </div>
      }
    >
      <div className="tree-canvas-wrap">
        <div
          className={`tree-canvas${panning ? " panning" : ""}`}
          ref={canvasRef}
          {...canvasProps}
        >
          {radial ? (
            fan ? (
              <ChartZoom width={fan.width} height={fan.height} zoom={zoom} layerRef={zoomLayerRef}>
                <FanChartBody
                  chart={fan}
                  colorOf={colorOf}
                  selectedKey={selectedKey}
                  flashKey={find.hitKey}
                  onSelect={selectNode}
                  mainRecords={mainDs.records}
                  compareRecords={compareDs.records}
                  mainRefCtx={mainRefCtx}
                  compareRefCtx={compareRefCtx}
                  badgeOf={fanBadgeOf}
                  showRepeat
                  onRepeatJump={find.jumpTo}
                  hiddenTitle={hiddenTitle}
                  onHiddenJump={hiddenJump}
                />
              </ChartZoom>
            ) : (
              <p className="muted">{t("tree.empty")}</p>
            )
          ) : laid && flat ? (
            <ChartZoom width={laid.width} height={laid.height} zoom={zoom} layerRef={zoomLayerRef}>
              <TreeSvg
                flat={flat}
                width={laid.width}
                height={laid.height}
                selectedKey={selectedKey}
                flashKey={find.hitKey}
                onSelect={selectNode}
                colorOf={colorOf}
                badgeOf={badgeOf}
                modifiedOf={isModified}
                showRepeat
                onRepeatJump={find.jumpTo}
                hiddenTitle={treeHiddenTitle}
                onHiddenJump={hiddenJump}
                kinshipOf={kinshipOf}
                lineageOf={lineageOf}
                directOf={directOf}
                mainRecords={mainDs.records}
                compareRecords={compareDs.records}
                mainRefCtx={mainRefCtx}
                compareRefCtx={compareRefCtx}
                display={display}
                nodeH={nodeH}
              />
            </ChartZoom>
          ) : (
            <p className="muted">{t("tree.empty")}</p>
          )}
        </div>
        {/* Radial charts fit the whole pedigree on screen; the minimap adds nothing. */}
        {!radial && laid && flat && (
          <ChartMinimap
            contentW={laid.width}
            contentH={laid.height}
            viewport={viewport}
            zoom={zoom}
            nodes={flat.nodes}
            fill={(n) => STATUS_COLOR[n.status]}
            nodeH={nodeH}
            onScrollTo={scrollTo}
          />
        )}
        {activeLaid && (
          <ZoomControls zoom={zoom} onZoomIn={zoomIn} onZoomOut={zoomOut} onFit={fitToScreen} onSetZoom={setZoomTo} />
        )}
        {selected && (
          <NodeCompare
            node={selected}
            candidate={selectedCandidate}
            mainDs={mainDs}
            compareDs={compareDs}
            maps={maps}
            imports={selectedImports}
            onToggleImport={onToggleImport}
            onReroot={onReroot}
            onClose={() => setSelectedKey(null)}
            onShowInMatches={onShowInMatches}
            kinship={kinshipOf(selected)}
            kinshipLineage={lineageClass(lineageOf(selected), directOf(selected))}
            decision={
              selected.main && selected.incoming
                ? decisions.get(decisionKey("individual", selected.main.id, selected.incoming.id))
                : undefined
            }
            onDecide={(status) => {
              if (selected.main && selected.incoming) {
                onDecide(selected.main.id, selected.incoming.id, status);
              }
            }}
            onOpenInEdit={onOpenInEdit}
          />
        )}
      </div>
    </ChartPage>
  );
}

/**
 * Colour legend where each item is also a dropdown: it shows the category's
 * person count and, when opened, lists those people. Picking one highlights and
 * scrolls to it on the tree.
 */
function TreeLegend({
  nodes,
  selectedKey,
  onPick,
}: {
  nodes: Placed[];
  selectedKey: string | null;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const [openStatus, setOpenStatus] = useState<NodeStatus | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // The dropdown is anchored to its button (right-aligned), so for buttons near
  // a screen edge it can overflow off-screen. After it opens, nudge it back into
  // the viewport horizontally.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.style.transform = "";
    const rect = el.getBoundingClientRect();
    const margin = 8;
    let dx = 0;
    if (rect.left < margin) dx = margin - rect.left;
    else if (rect.right > window.innerWidth - margin) dx = window.innerWidth - margin - rect.right;
    if (dx) el.style.transform = `translateX(${Math.round(dx)}px)`;
  }, [openStatus]);

  const grouped = useMemo(() => {
    const g: Record<NodeStatus, Placed[]> = {
      match: [],
      minor: [],
      major: [],
      "main-only": [],
      "incoming-only": [],
    };
    for (const n of nodes) g[n.status].push(n);
    for (const s of LEGEND_ORDER) g[s].sort((a, b) => a.name.localeCompare(b.name));
    return g;
  }, [nodes]);

  // Close the open dropdown when clicking outside the legend.
  useEffect(() => {
    if (!openStatus) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpenStatus(null);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openStatus]);

  return (
    <div className="tree-legend" ref={ref}>
      {LEGEND_ORDER.map((s) => {
        const people = grouped[s];
        const open = openStatus === s;
        return (
          <div key={s} className="tree-legend-item">
            <button
              className={`tree-legend-btn${open ? " open" : ""}`}
              disabled={people.length === 0}
              onClick={() => setOpenStatus(open ? null : s)}
            >
              <span className="tree-swatch" style={{ background: STATUS_COLOR[s] }} />
              {t(LEGEND_KEY[s])} ({people.length})
            </button>
            {open && (
              <ul className="tree-legend-list" ref={listRef}>
                {people.map((n) => (
                  <li key={n.key}>
                    <button
                      className={`tree-person${n.key === selectedKey ? " active" : ""}`}
                      onClick={() => {
                        onPick(n.key);
                        setOpenStatus(null);
                      }}
                    >
                      <span className="tree-swatch" style={{ background: STATUS_COLOR[n.status] }} />
                      <span className="tree-person-text">
                        <span className={`tree-person-name ${sexClass(n.sex)}`}>{n.name}</span>
                        {n.years && (
                          <span className="tree-person-years gm-data" title={n.dates}>
                            <YearsText text={n.years} approx={n.yearsApprox} />
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** One "bring this person's branch" offer of the detail panel. */
interface BranchImport {
  direction: ImportDirection;
  /** Incoming-only people the branch would add as new records. */
  count: number;
  /** The branch is marked to come in on save. */
  active: boolean;
}

/** Floating Main↔Incoming field table for the selected person (top-right). */
function NodeCompare({
  node,
  candidate,
  mainDs,
  compareDs,
  maps,
  imports,
  onToggleImport,
  onReroot,
  onClose,
  onShowInMatches,
  kinship,
  kinshipLineage,
  decision,
  onDecide,
  onOpenInEdit,
}: {
  /** The selected node — a laid tree node or a fan segment's person node. */
  node: TreeNode;
  /** The pair's match-list row, when it has one — its score heads the panel. */
  candidate: MatchCandidate | undefined;
  mainDs: Dataset;
  compareDs: Dataset;
  maps: MatchMaps;
  /** The branches this person can bring, in the direction(s) the chart draws
   *  from them. */
  imports: BranchImport[];
  onToggleImport: (direction: ImportDirection, incomingId: string) => void;
  onReroot: (mainId?: string, compareId?: string) => void;
  onClose: () => void;
  onShowInMatches: (mainId: string, compareId: string) => void;
  kinship: string | undefined;
  kinshipLineage: string | undefined;
  decision: CandidateDecision | undefined;
  onDecide: (status: MatchDecisionStatus) => void;
  onOpenInEdit?: (mainId: string) => void;
}) {
  const { t } = useTranslation();
  // Both sides present → an actionable match the user can confirm/reject/defer.
  const decidable = !!node.main && !!node.incoming;
  const status = decision?.status ?? "undecided";
  // Anything with an incoming side has a subtree we can graft in the tree's
  // direction (ancestors or descendants of this person). The subtree shown
  // under this node *is* what the import would bring, so `imports` counts its
  // incoming-only people — the number a "bring …" import would add as new records.
  const importableId = node.incoming?.id;
  const rows = useMemo(
    () => individualFieldRows(t, node.main, node.incoming, mainDs, compareDs),
    [t, node, mainDs, compareDs],
  );

  // Any displayed relative can be re-rooted on; resolve the matched counterpart
  // so the new tree shows both sides where a match exists.
  const mainPerson = {
    linkable: () => true,
    onNavigate: (id: string) => onReroot(id, maps.mainToCompare.get(id)),
  };
  const incomingPerson = {
    linkable: () => true,
    onNavigate: (id: string) => onReroot(maps.compareToMain.get(id), id),
  };

  // When both sides are present the pair is a real candidate in the match list,
  // so the title doubles as a link that opens it back in the Matches view.
  const matchLink = decidable && node.main && node.incoming
    ? () => onShowInMatches(node.main!.id, node.incoming!.id)
    : undefined;

  // The confirm/reject/defer bar sits on the actions row (left), opposite the
  // Set-as-root button (right) — same row, left and right.
  const decisionBar = decidable ? (
    <div className="tree-compare-decisions decision-bar">
      {DECISION_STATUSES.map((s) => (
        <button
          key={s}
          className={status === s ? `decision ${s} active` : "decision"}
          title={t("compare.decisionTooltip", { action: t(`status.action.${s}`), key: STATUS_KEY[s].toUpperCase() })}
          onClick={() => onDecide(s)}
        >
          {t(status === s ? `status.${s}` : `status.action.${s}`)}
        </button>
      ))}
    </div>
  ) : undefined;

  const controls = (
    <>
      {importableId && imports.some((i) => i.count > 0 || i.active) && (
        <div className="tree-compare-import">
          {imports.filter((i) => i.count > 0 || i.active).map((i) => (
            <button
              key={i.direction}
              className={`tree-import-btn${i.active ? " active" : ""}`}
              onClick={() => onToggleImport(i.direction, importableId)}
              title={t(`tree.import.${i.direction}.title`)}
            >
              {t(`tree.import.${i.direction}${i.active ? ".active" : ""}`)} ({i.count})
            </button>
          ))}
        </div>
      )}
    </>
  );

  return (
    <TreeNodePanel
      node={node}
      swatch={STATUS_COLOR[node.status]}
      rows={rows}
      mainPerson={mainPerson}
      incomingPerson={incomingPerson}
      mainLabel={t("tree.main")}
      incomingLabel={
        <>
          {t("tree.incoming")}
          <ConsolidatedBadge compareDs={compareDs} id={node.incoming?.id} />
        </>
      }
      onClose={onClose}
      onSetRoot={() => onReroot(node.main?.id, node.incoming?.id)}
      onTitleClick={matchLink}
      titleHint={matchLink ? t("tree.openInMatches") : undefined}
      kinship={kinship}
      kinshipLineage={kinshipLineage}
      score={candidate && <ScoreBadge candidate={candidate} className="score-inline" />}
      badges={decisionBar}
      extraActions={
        node.main ? (
          onOpenInEdit && (
            <button className="nav-btn tree-compare-root" onClick={() => onOpenInEdit(node.main!.id)}>
              {t("relpath.openInEdit")}
            </button>
          )
        ) : undefined
      }
      controls={controls}
    />
  );
}
