import { useTranslation } from "react-i18next";
import type { GedNode, Individual } from "../gedcom/types";
import { lifespanTooltipOf, lifespanWithAge } from "../gedcom/age";
import { xrefLabel } from "../gedcom/nameDisplay";
import { useNameOf, useSettingsSlice } from "./SettingsContext";
import { sexClass } from "./sex";
import { YearsText } from "./YearsText";
import { lifespanApproxOf } from "../gedcom/lifespan";
import { CardPhoto } from "./PersonMedia";
import type { MediaRefContext } from "./MediaViewer";
import { useCardMergePreviewOf } from "./edit/cardMergePreview";

interface Props {
  individual?: Individual;
  /** "Father", "Mother", "Partner"… — shown above the card, omitted for children. */
  roleLabel?: string;
  /** Shown instead of a name when `individual` is undefined. */
  placeholder?: string;
  onSelect?: (id: string) => void;
  /** Called when the empty placeholder is clicked, to add a new relative. */
  onAdd?: () => void;
  /** Called to detach this relative; shows a × button on card hover. */
  onRemove?: () => void;
  /** Tooltip for the × detach button. */
  removeTooltip?: string;
  /** Kinship label relative to the start person, e.g. "Son", "Spouse". */
  kinship?: string;
  /** CSS modifier class colouring the kinship by blood lineage (e.g. "lineage-paternal"). */
  kinshipLineage?: string;
  /** Long-form tooltip for the kinship badge, e.g. "Son of Luka Renko". */
  kinshipTooltip?: string;
  /** Merge-decision status ("confirmed" | "rejected" | "deferred") for this relative's own match, if any. */
  decisionStatus?: "confirmed" | "rejected" | "deferred";
  /** Single letter shown in the status chip, e.g. "C" for confirmed (already localized). */
  decisionLetter?: string;
  /** Tooltip for the status chip, e.g. "Confirmed". */
  decisionTooltip?: string;
  /** Tooltip of the empty slot's "+ Add …" button — the shortcut that fills it. */
  addTitle?: string;
  /** True when this relative's main record has unsaved edits — shows a "modified" chip. */
  modified?: boolean;
  /** Single letter shown in the modified chip, e.g. "M" / "S" (already localized). */
  modifiedLetter?: string;
  /** Tooltip for the modified chip, e.g. "Modified". */
  modifiedTooltip?: string;
  /** Pass to display a profile photo thumbnail from local media. */
  records?: GedNode[];
  /** When set, the enlarged photo's info panel lists the records citing each
   *  shared photo and links into Edit (see {@link MediaRefContext}). */
  refCtx?: MediaRefContext;
  /** A relative the save will link from a confirmed match — shown in the
   *  incoming color, ⚠ when the matcher, not you, paired them. */
  pending?: { unconfirmed: boolean };
}

/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["showAge", "showXref"] as const;

/** A clickable card for a relative (parent/partner/child) in the Edit-mode person layout. */
export function PersonCard({ individual: recorded, roleLabel, placeholder, onSelect, onAdd, addTitle, onRemove, removeTooltip, kinship, kinshipLineage, kinshipTooltip, decisionStatus, decisionLetter, decisionTooltip, modified, modifiedLetter, modifiedTooltip, records, refCtx, pending }: Props) {
  const nameOf = useNameOf();
  const settings = useSettingsSlice(SETTINGS_KEYS);
  const { t } = useTranslation();
  // A confirmed match shows the dates the save will write, as the person's page does.
  const mergePreviewOf = useCardMergePreviewOf();
  const individual = recorded && mergePreviewOf ? mergePreviewOf.person(recorded) : recorded;
  if (!individual) {
    return (
      <div className="person-card-wrap">
        {roleLabel && <div className="person-card-role">{roleLabel}</div>}
        {onAdd ? (
          <button className="person-card empty person-card-add" onClick={onAdd} title={addTitle}>
            <span className="muted">{placeholder}</span>
          </button>
        ) : (
          <div className="person-card empty">
            <span className="muted">{placeholder}</span>
          </div>
        )}
      </div>
    );
  }

  const lifespan = lifespanWithAge(individual, settings.showAge);
  return (
    <div className={`person-card-wrap${pending ? " person-card-wrap--pending" : ""}`}>
      {roleLabel && <div className="person-card-role">{roleLabel}</div>}
      <div className="person-card-row">
        <button
          className={`person-card ${sexClass(individual.sex)}`}
          title={[
            pending && t(pending.unconfirmed ? "edit.pendingJoinTooltip" : "edit.pendingLinkTooltip"),
            lifespanTooltipOf(individual, settings.showAge, t),
          ].filter(Boolean).join("\n")}
          onClick={() => onSelect?.(individual.id)}
        >
          {records && <CardPhoto raw={individual.raw} records={records} refCtx={refCtx} />}
          <div className={`person-label ${sexClass(individual.sex)}`}>
            <span className="person-name">{nameOf(individual)}</span>
            {settings.showXref && <span className="person-xref gm-data">{xrefLabel(individual.id)}</span>}
            {/* Always present, even with nothing to show: the CSS equal-height
                ghosts hang off this block, so a dateless person's card can
                still reserve the year/kinship rows its neighbours have. */}
            <div className="person-card-meta">
              {lifespan && <span className="person-years gm-data"><YearsText text={lifespan} approx={lifespanApproxOf(individual)} /></span>}
              {pending?.unconfirmed && <span className="gm-join-mark" aria-hidden="true">⚠</span>}
              {decisionStatus && (
                <span className={`status-chip ${decisionStatus}`} title={decisionTooltip}>
                  {decisionLetter}
                </span>
              )}
              {modified && (
                <span className="status-chip modified" title={modifiedTooltip}>{modifiedLetter}</span>
              )}
              {kinship && <span className={`person-kinship ${kinshipLineage ?? ""}`} title={kinshipTooltip}>{kinship}</span>}
            </div>
          </div>
        </button>
        {onRemove && (
          <button type="button" className="person-card-detach" title={removeTooltip} aria-label={removeTooltip} onClick={onRemove}>
            &minus;
          </button>
        )}
      </div>
    </div>
  );
}
