import { useCardMergePreviewOf } from "./cardMergePreview";
import { useTargetFormat } from "../TargetFormatContext";
import type { Family, GedDate, Individual, SourceCitation, GeoCoord } from "../../gedcom/types";
import type { Translate } from "../../locales/i18n";
import { setFamilyEventField, changeFamilyEventTag } from "../../gedcom/edit";
import { famEventNodes, famEventNodesByTag, familyEventLabel } from "../../gedcom/eventTags";
import { coupleAgesDisplay } from "../../gedcom/age";
import { isSameSexCouple } from "../../gedcom/couple";
import { useSettingsSlice } from "../SettingsContext";
import { EventFieldsRow } from "./EventFieldsRow";
import type { TagSuggestions } from "./fieldSuggestions";
import { FAMILY_EVENT_TAGS, offersEventTag } from "./editConstants";
import type { FamilyCommit, OpenEditSource, OpenMediaLink, SourceDialogTarget } from "./types";

/** The preferences this file reads — subscribed field by field, so an
 *  unrelated one changing leaves it alone (see useSettingsSlice). */
const SETTINGS_KEYS = ["showAge"] as const;

/** Any family event row (MARR, DIV, ENGA, SEPA, …): the `instance`-th event
 *  of `tag` on the family, so a civil and a church wedding are two rows. */
export function FamilyEventRow({
  fam, tag, instance, keySeg, t, commit, openEditSource, openMediaLink, onOpenSourceDialog, onRemove, onCopy, onRetag, autoFocusLead,
  placeSuggestions, placeToAddrs, placeCanonical, addrCanonical, agencySuggestions, agencyCanonical, causeSuggestions, causeCanonical, tagSuggestions, placeCoords, placeForms, pairCoords,
  mergeHighlight, mergeIncomingSources, mergeIncomingPageImages, famMergeKeyBase, resolvedSessionFields, individuals,
}: {
  fam: Family; tag: string;
  /** Which of the family's events of `tag` this row is (0-based, file order —
   *  see `famEventNodesByTag`). An incoming-only row passes the count the
   *  family has, so its first edit writes a new event beside them. */
  instance: number;
  /** The row's segment of the merge keys: `MARR` for the tag's first
   *  instance, `MARR#1`, … for later ones, as the review pairs them (see
   *  `familyEventInstances`). */
  keySeg: string;
  t: Translate; commit: FamilyCommit;
  openEditSource: OpenEditSource;
  openMediaLink: OpenMediaLink;
  onOpenSourceDialog: (target: SourceDialogTarget) => void;
  onRemove?: () => void;
  /** Open the "Copy event to…" picker for this event — see `EventFieldsRow`. */
  onCopy?: () => void;
  /** Called (with the new tag) right after a type-change commit, so the
   * caller can flag the now-occupied slot as session-dirty — see
   * `resolvedSessionFields`. `newInstance` is the event's place among the
   * family's events of `newTag` once retagged. */
  onRetag?: (newTag: string, newInstance: number) => void;
  autoFocusLead?: boolean;
  placeSuggestions: string[];
  placeToAddrs: Map<string, string[]>;
  placeCanonical: Map<string, string>;
  addrCanonical: Map<string, string>;
  agencySuggestions: string[];
  agencyCanonical: Map<string, string>;
  causeSuggestions: string[];
  causeCanonical: Map<string, string>;
  tagSuggestions: TagSuggestions;
  /** Coordinate the file already uses for a place (settlement-level). */
  placeCoords: Map<string, GeoCoord>;
  placeForms: Map<string, string>;
  /** Coordinate for a specific place+address pair (the house). */
  pairCoords: Map<string, GeoCoord>;
  mergeHighlight?: Map<string, string>;
  mergeIncomingSources?: Map<string, SourceCitation[]>;
  /** The page images those incoming citations bring with them, where the file
   *  keeps a cited page's image beside the citation — a marriage register's
   *  page belongs on the couple's event just as a baptism's does on the
   *  person's, and the merge writes it there. */
  mergeIncomingPageImages?: Map<string, string[]>;
  /** `fam.<id>` key base resolved against the incoming pairing (see
   * `familyMergeKeyBases`); falls back to this family's own id when there's
   * no active merge preview, which is harmless since `mergeHighlight` would
   * then be empty anyway. */
  famMergeKeyBase?: string;
  resolvedSessionFields?: Set<string>;
  /** Pass to show the husband's/wife's ages after the event date ("Show ages"
   * setting), e.g. "♂32 ♀28". */
  individuals?: Map<string, Individual>;
}) {
  const settings = useSettingsSlice(SETTINGS_KEYS);
  const ev = fam.events.filter((e) => e.tag === tag)[instance];
  const label = familyEventLabel(tag, t);
  const eventNode = famEventNodesByTag(fam.raw, tag)[instance];
  const { eventOffer } = useTargetFormat();
  const tagChoices = FAMILY_EVENT_TAGS.filter((tg) => tg === tag || offersEventTag(tg, "FAM", eventOffer));

  // The spouses as the save will leave them — their ages read merged births.
  const mergePreview = useCardMergePreviewOf();
  const spouseShown = (id: string | undefined) => {
    const indi = id ? individuals?.get(id) : undefined;
    return indi && mergePreview ? mergePreview.person(indi) : indi;
  };
  const husbandIndi = spouseShown(fam.husband);
  const wifeIndi = spouseShown(fam.wife);
  const sameSex = isSameSexCouple(husbandIndi, wifeIndi);
  // Each spouse's age at the date the row shows (its own, or a merged one).
  const coupleAgesAt = settings.showAge && individuals
    ? (date: GedDate) => coupleAgesDisplay(
        husbandIndi,
        wifeIndi,
        date,
        sameSex
          ? { husband: t("event.age.partner"), wife: t("event.age.partner") }
          : { husband: t("event.age.husband"), wife: t("event.age.wife") },
        t,
      )
    : undefined;

  // The ages the record states for each spouse: labelled by the glyph of the
  // person's actual sex (as the computed badges are), named in full in the
  // tooltip — which is what tells a same-sex couple's two fields apart.
  const spouseAge = (indi: Individual | undefined, fallbackGlyph: string, roleKey: string) => {
    const glyph = indi?.sex === "M" ? "♂" : indi?.sex === "F" ? "♀" : fallbackGlyph;
    const name = indi?.names[0]?.full?.trim() || t(roleKey);
    return { label: t("event.colSpouseAge", { glyph }), title: t("event.spouseAgeTitle", { name }) };
  };
  const spouseAgeLabels = {
    husband: spouseAge(husbandIndi, "♂", "field.husband"),
    wife: spouseAge(wifeIndi, "♀", "field.wife"),
  };

  return (
    <EventFieldsRow
      spouseAgeLabels={spouseAgeLabels}
      ev={ev}
      label={label}
      tag={tag}
      t={t}
      commitField={(update, extraPatches) => commit(fam, (f, notes) => setFamilyEventField(f, tag, update, notes, instance), extraPatches)}
      onRemove={onRemove}
      onCopy={eventNode ? onCopy : undefined}
      onChangeTag={tagChoices.length > 1 ? (newTag) => {
        // Its place among the `newTag` events: those before it in the file.
        const all = famEventNodes(fam.raw);
        const at = eventNode ? all.indexOf(eventNode) : -1;
        const newInstance = all.slice(0, Math.max(at, 0)).filter((n) => n.tag === newTag).length;
        commit(fam, (f) => changeFamilyEventTag(f, tag, newTag, instance));
        onRetag?.(newTag, newInstance);
      } : undefined}
      tagGroups={tagChoices.length > 1 ? [{ tags: tagChoices }] : undefined}
      tagLabel={familyEventLabel}
      onAddSource={() => onOpenSourceDialog({ kind: "event", commitField: (update, extraPatches) => commit(fam, (f) => setFamilyEventField(f, tag, update, undefined, instance), extraPatches) })}
      onEditSource={eventNode ? (idx) => openEditSource(eventNode, idx, { kind: "family", fam }) : undefined}
      eventNode={eventNode}
      personId={fam.id}
      onOpenMediaLink={eventNode ? (url) => openMediaLink(eventNode, { kind: "family", fam }, url) : undefined}
      onOpenSourceDialog={onOpenSourceDialog}
      autoFocusLead={autoFocusLead}
      placeSuggestions={placeSuggestions}
      placeToAddrs={placeToAddrs}
      placeCanonical={placeCanonical}
      addrCanonical={addrCanonical}
      agencySuggestions={agencySuggestions}
      agencyCanonical={agencyCanonical}
      causeSuggestions={causeSuggestions}
      causeCanonical={causeCanonical}
      tagSuggestions={tagSuggestions}
      placeCoords={placeCoords}
      placeForms={placeForms}
      pairCoords={pairCoords}
      mergeHighlight={mergeHighlight}
      mergeIncomingSources={mergeIncomingSources}
      mergeIncomingPageImages={mergeIncomingPageImages}
      mergeKeyBase={`${famMergeKeyBase ?? `fam.${fam.id}`}.${keySeg}`}
      resolvedSessionFields={resolvedSessionFields}
      ageAt={coupleAgesAt}
    />
  );
}
