import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Sex } from "../gedcom/types";
import type { FieldRow } from "../review/types";
import { ChartIcon } from "./icons/ChartIcon";
import { usePublishedSettings } from "./PublishedView";
import { ReadOnlyCompare, type PersonNav } from "./ReadOnlyCompare";
import { sexClass } from "./sex";

/** The header fields the panel reads off the selected node — every chart's
 *  node shape (tree node, fan segment, relationship box, timeline row, report
 *  entry) carries them structurally. */
export interface PanelNode {
  name: string;
  years?: string;
  sex?: Sex | string;
}

interface Props {
  node: PanelNode;
  /** Swatch colour beside the name (status colour, or modified/normal colour). */
  swatch: string;
  rows: FieldRow[];
  mainPerson: PersonNav;
  /** Incoming-side navigation; omitted in single-column (Edit Tree) mode. */
  incomingPerson?: PersonNav;
  mainLabel: string;
  incomingLabel?: ReactNode;
  /** Show only labels + main column (no incoming side). */
  singleColumn?: boolean;
  onClose: () => void;
  /** Re-root the tree on this person ("Set as root"). */
  onSetRoot: () => void;
  /** Label for the primary action button; defaults to the "Set as root" wording. */
  rootLabel?: string;
  /** When set, the title becomes a button (Compare Tree: open in Matches). */
  onTitleClick?: () => void;
  titleHint?: string;
  /** Kinship label to the start person, shown after the lifespan in the title. */
  kinship?: string;
  /** CSS modifier class colouring the kinship by blood lineage (e.g. "lineage-paternal"). */
  kinshipLineage?: string;
  /** Shown after the title (Compare Tree: the pair's match score). */
  score?: ReactNode;
  /** Chips shown on the actions row, left of the Set-as-root button. */
  badges?: ReactNode;
  /** Extra action buttons after Set-as-root (Compare Tree: open the Charts hub). */
  extraActions?: ReactNode;
  /** Extra control rows shown between the actions row and the field table
   *  (Compare Tree: the decision bar and import button). */
  controls?: ReactNode;
  /** The person the panel shows: on the family website their page opens in
   *  place of the panel. */
  personId?: string;
}

/**
 * Floating detail panel for a selected tree node, shared by the Edit Tree and
 * Compare Tree. Renders the person header, a "Set as root" action, any
 * view-specific controls, and the read-only field table — as a Main↔Incoming
 * comparison (Compare Tree) or a single main column (Edit Tree).
 */
export function TreeNodePanel({
  node,
  swatch,
  rows,
  mainPerson,
  incomingPerson,
  mainLabel,
  incomingLabel,
  singleColumn,
  onClose,
  onSetRoot,
  rootLabel,
  onTitleClick,
  titleHint,
  kinship,
  kinshipLineage,
  score,
  badges,
  extraActions,
  controls,
  personId,
}: Props) {
  const { t } = useTranslation();
  // On the family website a picked person's page opens straight away: the
  // site's charts have addresses, so the browser's Back returns to the chart.
  const openPage = usePublishedSettings()?.openPerson;
  useEffect(() => {
    if (openPage && personId) openPage(personId);
  }, [openPage, personId]);
  if (openPage && personId) return null;
  const title = (
    <>
      <span className="tree-compare-title-main">
        <span className={`tree-compare-name ${sexClass(node.sex)}`}>{node.name}</span>
        {node.years && <span className="tree-compare-years gm-data">{node.years}</span>}
      </span>
      {kinship && <span className={`tree-compare-kinship gm-data ${kinshipLineage ?? ""}`}>{kinship}</span>}
    </>
  );
  return (
    <div className="tree-compare">
      <div className="tree-compare-head">
        <span className="tree-swatch" style={{ background: swatch }} />
        {onTitleClick ? (
          <button className="tree-compare-title tree-compare-title-link" onClick={onTitleClick} title={titleHint}>
            {title}
          </button>
        ) : (
          <span className="tree-compare-title">{title}</span>
        )}
        {score}
        <button className="tree-compare-close" onClick={onClose} title={t("tree.close")} aria-label={t("tree.close")}>
          ×
        </button>
      </div>
      <div className="tree-compare-actions">
        {badges}
        {/* A chart that names its own action (open in Edit, a kinship) keeps
            the words; the plain re-root is the tree icon the map's event list
            uses for the same thing, its meaning on the tooltip. */}
        {rootLabel ? (
          <button className="nav-btn tree-compare-root" onClick={onSetRoot}>
            {rootLabel}
          </button>
        ) : (
          <button
            className="nav-btn icon-only tree-compare-root"
            onClick={onSetRoot}
            title={t("edit.tree.rerootTooltip")}
            aria-label={t("edit.tree.reroot")}
          >
            <ChartIcon size={16} />
          </button>
        )}
        {extraActions}
      </div>
      {controls}
      <div className="tree-compare-body">
        <ReadOnlyCompare
          rows={rows}
          mainPerson={mainPerson}
          incomingPerson={incomingPerson ?? mainPerson}
          mainLabel={mainLabel}
          incomingLabel={incomingLabel ?? ""}
          singleColumn={singleColumn}
        />
      </div>
    </div>
  );
}
