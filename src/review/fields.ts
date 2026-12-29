import type { Dataset, ExternalId, Family, GedDate, GedEvent, Individual, NegativeAssertion, PersonName, Sex, SourceCitation } from "../gedcom/types";
import { EDITABLE_FAM_EVENT_TAGS, INDI_EVENT_TAG_ORDER, SECONDARY_VALUE_EVENT_TAGS, SINGLE_EVENT_TAGS, VALUE_EVENT_TAGS, eventDisplayLabel, familyEventLabel, isOccurrenceFlag } from "../gedcom/eventTags";
import { bareTwinOf } from "../gedcom/vendorTags";
import { sourceCitationKey } from "../gedcom/source";
import { decomposePlace } from "../gedcom/place";
import { eventAddressFullText } from "../gedcom/address";
import { compareKey, foldToken } from "../match/text";
import { canonicalPlaceToken, placeCompareKey } from "../match/place";
import { ALIAS_GIVEN_CEILING, PARENT_GIVEN_CONFLICT, SAME_PERSON_GIVEN, comparableName, dateCompareKey, givenSimilarity, knownGivenSimilarity, nameSimilarity } from "../match/similarity";
import { findEvent, fullDatesLabel, lifespanLabel, displayName, nameTypeLabel } from "../match/relatives";
import { birthDateOf, formatLifespan, isDeceased, yearsApprox, type YearsApprox } from "../gedcom/lifespan";
import { dateText, dateToSortKey, parseDate } from "../gedcom/date";
import { orderingDate } from "../gedcom/sortDate";
import { marriageSortKey } from "../gedcom/familySort";
import { exidTypeLabel } from "../gedcom/exid";
import { translationLine } from "../gedcom/translation";
import { ageBetween, coupleAgesDisplay, fullAgeBetween, lifespanAge, type AgeBadge } from "../gedcom/age";
import type { Translate } from "../locales/i18n";
import type { FieldRow, FieldState, RelativePair, RelativeCell } from "./types";
import { inferPlaceExportFormat } from "../normalize/profile";
import { linkKey } from "../normalize/links";
import { reshapesLayout } from "../normalize/placeReformat";
import type { PlaceTargetFormat } from "../normalize/types";
import { UNNAMED } from "../gedcom/nameDisplay";
import { stripNoteLinks } from "../gedcom/builder";
import { previewLinkPlacement } from "../merge/linkPlacement";

/** Swap the name builders' untranslatable stand-in for a person the file names
 *  nowhere (see {@link UNNAMED}) for the translated one. */
function translateUnnamed(name: string, t: Translate): string {
  return name === UNNAMED ? t("name.unnamed", { defaultValue: UNNAMED }) : name;
}

/** Friendly labels for the event tags we surface in review. */
const EVENT_LABELS: Record<string, string> = {
  BIRT: "Birth",
  BAPM: "Baptism",
  CHR: "Christening",
  CHRA: "Adult christening",
  BLES: "Blessing",
  BARM: "Bar mitzvah",
  BASM: "Bat mitzvah",
  ORDN: "Ordination",
  CONF: "Confirmation",
  ADOP: "Adoption",
  FCOM: "First Communion",
  OCCU: "Occupation",
  EDUC: "Education",
  GRAD: "Graduation",
  RETI: "Retirement",
  _MILT: "Military service",
  _MILI: "Military service",
  TITL: "Title",
  DSCR: "Physical description",
  CAST: "Social standing",
  RELI: "Religion",
  NATI: "Nationality",
  RACE: "Race / ethnicity",
  NOBI: "Award / title",
  LATR: "Legal transaction",
  DEED: "Deed",
  ILL: "Illness",
  NCHI: "Number of children",
  NMR: "Number of marriages",
  PROP: "Property",
  _MEDC: "Medical",
  FACT: "Fact",
  REFN: "Reference number",
  IDNO: "Identification number",
  SSN: "Social security number",
  _FNRL: "Funeral",
  _INTE: "Interment",
  RESI: "Residence",
  EMIG: "Emigration",
  IMMI: "Immigration",
  NATU: "Naturalization",
  CENS: "Census",
  WILL: "Will",
  PROB: "Probate",
  DEAT: "Death",
  BURI: "Burial",
  CREM: "Cremation",
  MARR: "Marriage",
  ENGA: "Engagement",
  SEPA: "Separation",
  DIV: "Divorce",
  DIVF: "Divorce filed",
  BAPL: "LDS baptism",
  CONL: "LDS confirmation",
  ENDL: "LDS endowment",
  SLGC: "LDS sealing to parents",
  SLGS: "LDS sealing to spouse",
  ANUL: "Annulment",
  MARC: "Marriage contract",
  MARS: "Marriage settlement",
  _MSTAT: "Status",
};

/** Translate internal matching keys to friendly field labels. */
export function formatFieldLabel(t: Translate, key: string): string {
  if (key === "given") return t("field.given");
  if (key === "surname") return t("field.surname");
  if (key === "sex") return t("field.sex");
  if (key === "nickname") return t("field.nickname");
  if (key === "additionalNames") return t("field.additionalNames");
  if (key === "father") return t("field.father");
  if (key === "mother") return t("field.mother");
  if (key === "partners" || key.endsWith(".partner")) return t("field.partners");
  if (key === "children" || key.endsWith(".children")) return t("field.children");
  if (key === "husband") return t("field.husband");
  if (key === "wife") return t("field.wife");
  if (key === "links") return t("field.sources");
  if (key === "fsid") return t("field.fsid");
  if (key === "exid") return t("field.exid");
  if (key === "nameTranslations") return t("field.nameTranslations");
  if (key === "noEvents" || key.endsWith(".noEvents")) return t("field.noEvents");
  if (key === "notes" || key.endsWith(".notes")) return t("field.notes");
  if (key === "private" || key.endsWith(".private")) return t("field.private");

  let tag = key;
  let sub = "";
  // Handles family event keys: fam.<id>.MARR.date, fam.<id>.MARR#1.date (a
  // second marriage event), fam.<id>._MSTAT.value, etc.
  const famEventMatch = /\.([A-Z_][A-Z0-9_]*)(?:#\d+)?\.([a-z]+)$/.exec(key);
  if (famEventMatch) {
    tag = famEventMatch[1];
    sub = famEventMatch[2];
  } else {
    const parts = key.split(".");
    if (parts.length === 2) {
      tag = parts[0];
      sub = parts[1];
    }
  }

  const name = eventDisplayLabel(tag, t, EVENT_LABELS[tag]);
  if (!sub) return name;
  if (sub === "value") return name;
  if (sub === "date") return t("event.date", { event: name });
  if (sub === "place") return t("event.place", { event: name });
  if (sub === "addr") return t("event.addr", { event: name });
  if (sub === "note") return t("event.note", { event: name });
  if (sub === "agency") return t("event.agency", { event: name });
  if (sub === "type") return t("event.type", { event: name });
  if (sub === "cause") return t("event.cause", { event: name });
  if (sub === "temple") return t("event.temple", { event: name });
  if (sub === "status") return t("event.status", { event: name });
  if (sub === "age") return t("event.ageOf", { event: name });
  if (sub === "husbage") return `${t("event.husbandAge")} (${name})`;
  if (sub === "wifeage") return `${t("event.wifeAge")} (${name})`;
  if (sub === "links") return t("event.link", { event: name });
  return key;
}

/** Order events are displayed in; unknown tags — including the generic EVEN,
 *  which has no fixed life-cycle slot — follow, in first-seen order. */
export const EVENT_ORDER = INDI_EVENT_TAG_ORDER.filter((tag) => tag !== "EVEN");

/**
 * Build the comparable field rows for an individual candidate. When datasets are
 * supplied, parents and partners (resolved through the family graph) are added
 * as their own rows.
 */
export function individualFieldRows(
  t: Translate,
  main: Individual | undefined,
  compare: Individual | undefined,
  mainDs?: Dataset,
  compareDs?: Dataset,
  placeFmt?: PlaceTargetFormat,
  /** Incoming events to treat as absent — see `CandidateDecision.rejectedEvents`. */
  rejectedEvents?: Set<string>,
  /** Append the age at each event date (person / parents / couple), matching the
   *  Edit view's "Show ages" setting. Off by default so other callers are unchanged. */
  showAge = false,
  /** The people already confirmed as one, incoming id → main id
   *  ({@link confirmedPeople}): a confirmed child shares its line however
   *  differently the two records name it. */
  confirmed?: ReadonlyMap<string, string>,
): FieldRow[] {
  const rows: FieldRow[] = [];
  const mn = main?.names[0];
  const cn = compare?.names[0];
  const resolvedPlaceFmt = placeFmt ?? (mainDs ? inferPlaceExportFormat(mainDs) : undefined);
  const shouldReshape = !!(resolvedPlaceFmt && reshapesLayout(resolvedPlaceFmt.layout));

  pushRow(rows, "given", formatFieldLabel(t, "given"), mn?.given, cn?.given);
  pushRow(rows, "surname", formatFieldLabel(t, "surname"), mn?.surname, cn?.surname);
  pushRow(rows, "sex", formatFieldLabel(t, "sex"), sexText(t, main?.sex), sexText(t, compare?.sex));
  pushRow(rows, "nickname", formatFieldLabel(t, "nickname"), mn?.nickname, cn?.nickname);
  const mExtraNames = main?.names.slice(1) ?? [];
  const cExtraNames = compare?.names.slice(1) ?? [];
  if (mExtraNames.length || cExtraNames.length) {
    const mText = mExtraNames.map((n) => extraNameText(n, t)).join("\n") || undefined;
    const cText = cExtraNames.map((n) => extraNameText(n, t)).join("\n") || undefined;
    pushRow(rows, "additionalNames", formatFieldLabel(t, "additionalNames"), mText, cText);
  }
  // The primary name in other languages or scripts (`TRAN`, 5.5.1 `ROMN`/`FONE`).
  pushRow(rows, "nameTranslations", formatFieldLabel(t, "nameTranslations"), nameTranslationsText(mn), nameTranslationsText(cn));
  // FamilySearch ids (uppercased — the canonical form — so a case-only
  // difference between the files reads as agreement).
  pushRow(rows, "fsid", formatFieldLabel(t, "fsid"),
    main?.fsids?.map((s) => s.toUpperCase()).join("\n"),
    compare?.fsids?.map((s) => s.toUpperCase()).join("\n"));
  pushRow(rows, "exid", formatFieldLabel(t, "exid"), exidsText(main?.exids), exidsText(compare?.exids));
  pushRow(rows, "noEvents", formatFieldLabel(t, "noEvents"), noEventsText(t, main?.noEvents), noEventsText(t, compare?.noEvents));

  // Record-level sources (SOUR citations) and plain links, combined into one
  // "Sources" row — same citations-plus-link-icons shape used per event — then
  // notes, all before the events.
  // A record-level incoming link whose citation will land on one of this
  // person's events belongs on that event's row, not the person's: the review
  // shows a change where it will happen, and the choice is made there too. The
  // event may be one the incoming record itself brings — a grave link arrives
  // with the burial it documents — as long as that burial hasn't been rejected.
  const movedLinks = eventBoundLinks(main, gatherLinks(compare), mainDs, incomingEventTags(compare, rejectedEvents));
  const recordLinks = gatherLinks(compare).filter((url) => !movedLinks.moved.has(url));
  pushSourcesRow(rows, "links", formatFieldLabel(t, "links"), main?.sources, compare?.sources, gatherLinks(main), recordLinks,
    recordCitations(main), recordCitations(compare));
  pushRow(rows, "notes", formatFieldLabel(t, "notes"), main?.notes?.join("\n"), compare?.notes?.join("\n"));
  // Private flag: shown when either side declares it; merging is additive
  // (an incoming flag is written, a main-side flag is never removed).
  pushRow(rows, "private", formatFieldLabel(t, "private"),
    main?.private ? `🔒 ${t("edit.privateLabel")}` : undefined,
    compare?.private ? `🔒 ${t("edit.privateLabel")}` : undefined);

  buildEventRows(rows, t, main, compare, mainDs, compareDs, shouldReshape, rejectedEvents, showAge, movedLinks.byTag);

  // Relatives last: parents, partner(s), the marriage facts, then children.
  // Marriage and children live on the FAM record but are reconciled here on the
  // spouse so every decision about a person is made in one place.
  if (mainDs && compareDs) {
    buildParentRows(rows, t, main, compare, mainDs, compareDs, showAge, confirmed);
    buildFamilyRows(rows, t, main, compare, mainDs, compareDs, showAge, confirmed);
  }
  return rows;
}

/**
 * Every note an event carries, one per line, the way the record's notes row
 * shows the record's — `note` is only the first, and a second note the row
 * never showed was one the merge could drop unseen.
 */
function eventNotesText(e: GedEvent | undefined): string | undefined {
  const refs = e?.noteRefs;
  if (!refs || refs.length < 2) return e?.note;
  const texts = refs.map((r) => stripNoteLinks(r.text)).filter(Boolean);
  return texts.length ? texts.join("\n") : undefined;
}

/**
 * The people an event names, as one line each: "Jožefa Pezdirc — botra". The
 * name comes from the associate's own record where the file holds one, else
 * from the association's own `PHRASE`; the role in the file's own wording where
 * it has one. Both sides are read from their own dataset, so an incoming
 * pointer is resolved in the incoming file's namespace — the merge has not
 * repointed anything yet at review time.
 */
function associatesText(
  event: GedEvent | undefined,
  ds: Dataset | undefined,
  t: Translate,
): string | undefined {
  const assocs = event?.associations;
  if (!assocs?.length) return undefined;
  return assocs
    .map((a) => {
      const named = ds?.individuals.get(a.targetId);
      const who = named ? displayName(named.names[0]) : a.name || a.targetId;
      // The exact word where the associate's sex is known ("botra", not
      // "boter/botra"), as the event rows write it.
      const role =
        a.roleText?.trim() ||
        t(`assoc.role.${a.role}`, { context: named?.sex === "M" || named?.sex === "F" ? named.sex : undefined });
      return `${translateUnnamed(who, t)} — ${role}`;
    })
    .join("\n");
}

/** One group (header + type/date/…/sources sub-rows) per event instance, in the
 *  shared zone-aware chronological order (`orderedEventTags`). */
function buildEventRows(
  rows: FieldRow[],
  t: Translate,
  main: Individual | undefined,
  compare: Individual | undefined,
  mainDs: Dataset | undefined,
  compareDs: Dataset | undefined,
  shouldReshape: boolean,
  rejectedEvents: Set<string> | undefined,
  showAge: boolean,
  /** Event tag → the incoming record-level links that will be written on that
   *  event (see {@link eventBoundLinks}), shown on the first instance of the
   *  tag — the event `placeRecordLink` writes to. */
  movedLinks: Map<string, string[]> = new Map(),
): void {
  const mainPool = recordCitations(main);
  const comparePool = recordCitations(compare);
  const instances = orderedEventTags(main, compare);
  // Which instance of a tag shows the record-level links routed to it (by
  // `keyIdx`): the main record's own event where there is one, else the
  // incoming event the merge will create to receive the citation.
  const movedHolder = new Map<string, number>();
  for (const tag of movedLinks.keys()) {
    const holder = instances.find((i) => i.tag === tag && i.mainIdx === 0)
      ?? instances.find((i) => i.tag === tag && i.compareIdx >= 0);
    if (holder) movedHolder.set(tag, holder.keyIdx);
  }
  for (const { tag, mainIdx, compareIdx, keyIdx, multi } of instances) {
    const mainEvents = main?.events.filter((e) => e.tag === tag) ?? [];
    const compareEvents = compare?.events.filter((e) => e.tag === tag) ?? [];
    const rejected = compareIdx >= 0 && (rejectedEvents?.has(`${tag}:${compareIdx}`) ?? false);
    const me = mainIdx >= 0 ? mainEvents[mainIdx] : undefined;
    // An incoming event is rejected either because the reader took it into the
    // file by hand — editing one of its fields materializes a main event of the
    // same tag (see `rejectIncomingEvent`) — or because they deleted the main
    // event it was paired with. The main record having that event tells the two
    // apart: where it does, the event is in the file now and there is nothing
    // left to decide, but blanking the column would say the incoming file never
    // recorded a burial at all. So its values stay on screen, for the record.
    const taken = rejected && !!me;
    const ce = compareIdx >= 0 && (!rejected || taken) ? compareEvents[compareIdx] : undefined;
    const effectiveCompareIdx = rejected ? -1 : compareIdx;
    const keyBase = multi ? `${tag}.${keyIdx}` : tag;
    // A generic `EVEN`/`FACT` shows its descriptive `TYPE` (e.g. "Civil
    // Partnership") as the event name itself, so it reads like any built-in
    // event — the header's tooltip is what says it's custom. The TYPE stays
    // editable/comparable under the "Title" label and the tag's own line
    // value (`1 EVEN <v>`) under the "Value" label, as Edit shows it.
    const isEven = tag === "EVEN" || tag === "FACT";
    const baseLabel = eventDisplayLabel(tag, t, EVENT_LABELS[tag]);
    const headerType = isEven ? (me?.type ?? ce?.type) : undefined;
    const eventLabel = headerType?.trim() || baseLabel;
    const customTitle = isEven ? t("event.customTooltip", { tag }) : undefined;
    const subRows: FieldRow[] = [];
    pushRow(subRows, `${keyBase}.type`, isEven ? t("event.colTitle") : t("event.colType"), me?.type, ce?.type);
    // The value is compared and carried as written; a GEDCOM 7 date's own
    // wording (PHRASE) travels with its DATE line and shows on the hover.
    pushRow(subRows, `${keyBase}.date`, t("event.colDate"), me?.date?.raw, ce?.date?.raw, undefined, phraseTitle(me?.date), phraseTitle(ce?.date));
    // A supplementary value (a residence's address, a death's description) is
    // not the event itself, so it is labelled as Edit labels it, not by the tag
    // — as is a description an exporter wrote on any other event's line
    // (`1 BIRT nezakonski otrok`).
    const valueLabel = isEven || SECONDARY_VALUE_EVENT_TAGS.has(tag) || !VALUE_EVENT_TAGS.has(tag)
      ? t("event.colValue") : formatFieldLabel(t, `${tag}.value`);
    pushRow(subRows, `${keyBase}.value`, valueLabel,
      eventValueText(me, isEven), eventValueText(ce, isEven));
    // Places are already reshaped into the main's layout when the incoming
    // file was loaded (see normalize/normalize.ts), so the raw values can be
    // shown directly. When the main doesn't enforce a particular layout,
    // fall back to heuristically extracting a comparable address for display.
    const effectiveIncomingAddr = shouldReshape
      ? ce?.address?.raw
      : extractEffectiveAddr(ce?.address?.raw, ce?.place?.raw, me?.address?.raw);
    const effectiveMAddr = shouldReshape
      ? me?.address?.raw
      : extractEffectiveAddr(me?.address?.raw, me?.place?.raw, effectiveIncomingAddr);
    pushRow(subRows, `${keyBase}.place`, t("event.colPlace"), me?.place?.raw, ce?.place?.raw, undefined, undefined, ce?.place?.originalRaw);
    // An address with labelled lines or contact lines compares as all of it, so
    // two that share a first line but not a postcode still read as different.
    pushRow(subRows, `${keyBase}.addr`, t("event.colAddr"), eventAddressFullText(me, effectiveMAddr),
      eventAddressFullText(ce, effectiveIncomingAddr), undefined, undefined, ce?.address?.originalRaw);
    // An incoming address read out of the place has no line of its own to take.
    if (effectiveIncomingAddr && !ce?.address?.raw) {
      const addrRow = subRows.find((r) => r.key === `${keyBase}.addr`);
      if (addrRow) addrRow.inPlace = true;
    }
    pushRow(subRows, `${keyBase}.age`, t("event.colAge"), me?.age, ce?.age);
    pushRow(subRows, `${keyBase}.note`, t("event.colNote"), eventNotesText(me), eventNotesText(ce));
    // The people the event names — godparents, witnesses, the officiant. Shown
    // as text (name + role), one per line, the way the notes row shows notes.
    pushRow(subRows, `${keyBase}.assoc`, t("assoc.heading"),
      associatesText(me, mainDs, t), associatesText(ce, compareDs, t));
    pushRow(subRows, `${keyBase}.agency`, t("event.colAgency"), me?.agency, ce?.agency);
    pushRow(subRows, `${keyBase}.cause`, t("event.colCause"), me?.cause, ce?.cause);
    pushRow(subRows, `${keyBase}.temple`, t("event.colTemple"), me?.temple, ce?.temple);
    // The status alone: the row's value is what Edit's status field would take
    // over, and the merge carries the date it was set along with it.
    pushRow(subRows, `${keyBase}.status`, t("event.colStatus"), me?.status, ce?.status);
    const moved = movedHolder.get(tag) === keyIdx ? (movedLinks.get(tag) ?? []) : [];
    pushSourcesRow(subRows, `${keyBase}.sources`, t("field.sources"), me?.sources, ce?.sources, me?.links,
      moved.length ? [...(ce?.links ?? []), ...moved] : ce?.links, mainPool, comparePool);
    // Which of them survived as icons — a link the main already cites (as this
    // very event's source, say) reads as agreement and writes nothing.
    const sourcesRow = subRows[subRows.length - 1];
    if (moved.length && sourcesRow?.key === `${keyBase}.sources`) {
      const carried = (sourcesRow.incomingLinkIcons ?? []).filter((url) => moved.includes(url));
      if (carried.length) sourcesRow.incomingRecordLinks = carried;
    }
    if (showAge) {
      attachAges(subRows, `${keyBase}.date`,
        eventAgeBadges(main, mainDs, me, tag, t),
        eventAgeBadges(compare, compareDs, ce, tag, t));
    }
    // Shown, never decided again: the incoming event is out of the merge (its
    // `eventCompareIdx` is -1, so no row of it can apply), and the panel says
    // so instead of offering choices that would do nothing.
    if (taken) for (const r of subRows) { r.taken = true; r.incomingRecordLinks = undefined; }
    for (const r of subRows) { r.eventMainIdx = mainIdx; r.eventCompareIdx = effectiveCompareIdx; }
    // An event's own line value (`1 REFN Mlinar`, an attribute's text) is
    // labelled with the event's name — which the group header directly above
    // already says. The repeat carries nothing, and a long one (Referenčna
    // številka, Etnična pripadnost) overruns the narrow label column and
    // collides with the value, so the row goes label-less under its header.
    for (const r of subRows) if (r.label === eventLabel) r.displayLabel = "";
    // The header stands even with nothing under it: an event carrying no
    // comparable field — a bare `DEAT`, a burial with neither date nor place —
    // is itself the record that the person died, and dropping the group hid it.
    if (subRows.length > 0 || me || ce) {
      // An incoming event the main lacks, with no field of its own to bring it
      // (`1 DEAT Y`), is brought by the header: without that, the main never
      // learned the person died.
      const bare = !me && !!ce && effectiveCompareIdx >= 0
        && !subRows.some((r) => r.state === "incoming-only" && !r.inPlace);
      rows.push({
        key: `${keyBase}.header`, label: eventLabel, labelTitle: customTitle, main: "", incoming: "",
        state: bare ? "incoming-only" : "agree", isGroupHeader: true, isEventHeader: true,
        eventMainIdx: mainIdx, eventCompareIdx: effectiveCompareIdx,
      });
      rows.push(...subRows);
    }
  }
}

/** Father/mother rows under one "Parents" group header. */
function buildParentRows(
  rows: FieldRow[],
  t: Translate,
  main: Individual | undefined,
  compare: Individual | undefined,
  mainDs: Dataset,
  compareDs: Dataset,
  showAge: boolean,
  confirmed: ReadonlyMap<string, string> | undefined,
): void {
  const parentRows: FieldRow[] = [];
  const mFather = parentRelative(main, mainDs, "husband", showAge);
  const mMother = parentRelative(main, mainDs, "wife", showAge);
  let cFather = parentRelative(compare, compareDs, "husband", showAge);
  let cMother = parentRelative(compare, compareDs, "wife", showAge);
  // Which parent sits in which slot is the incoming file's assertion, and a file
  // that records no sex can have it the other way round (a genealogical index
  // naming a couple, an export with the spouses swapped). When the two parents
  // line up better crossed than straight, read them crossed — otherwise both
  // parents show as one-sided, as if neither file knew them.
  if (parentsAreCrossed(mFather, mMother, cFather, cMother, confirmed)) [cFather, cMother] = [cMother, cFather];
  pushRelativesRow(parentRows, "father", formatFieldLabel(t, "father"), mFather, cFather, { confirmed });
  pushRelativesRow(parentRows, "mother", formatFieldLabel(t, "mother"), mMother, cMother, { confirmed });
  if (parentRows.length > 0) {
    rows.push({ key: "parents.header", label: t("field.parents"), main: "", incoming: "", state: "agree", isGroupHeader: true });
    rows.push(...parentRows);
  }
}

/**
 * The incoming father and mother as the Parents rows show them: each found in
 * whichever family the incoming person is a child in, and read crossed when the
 * rows read them crossed. The merge links these ids, so it never stitches in a
 * parent the review did not offer, or drops one it did.
 */
export function incomingParentIds(
  main: Individual | undefined,
  compare: Individual,
  mainDs: Dataset,
  compareDs: Dataset,
  confirmed: ReadonlyMap<string, string> | undefined,
): { father?: string; mother?: string } {
  const cFather = parentRelative(compare, compareDs, "husband");
  const cMother = parentRelative(compare, compareDs, "wife");
  const crossed = parentsAreCrossed(
    parentRelative(main, mainDs, "husband"), parentRelative(main, mainDs, "wife"), cFather, cMother, confirmed,
  );
  const [father, mother] = crossed ? [cMother, cFather] : [cFather, cMother];
  return { father: father[0]?.id, mother: mother[0]?.id };
}

/**
 * Do the incoming parents belong in the other slots? Scores the two readings —
 * father↔father + mother↔mother against father↔mother + mother↔father — and
 * says so when crossing them wins and at least one crossed pair is a real match.
 * Each list holds 0 or 1 parent, as {@link parentRelative} returns. A pair the
 * user confirmed outweighs any name.
 */
function parentsAreCrossed(
  mFather: Relative[],
  mMother: Relative[],
  cFather: Relative[],
  cMother: Relative[],
  confirmed: ReadonlyMap<string, string> | undefined,
): boolean {
  const sim = (a: Relative[], b: Relative[]) =>
    !a[0] || !b[0] ? 0
    : isConfirmedPair(confirmed, a[0].id, b[0].id) ? CONFIRMED_PAIR_SCORE
    : relativeSimilarity(a[0], b[0]);
  const crossed = sim(mFather, cMother) + sim(mMother, cFather);
  return crossed > sim(mFather, cFather) + sim(mMother, cMother) && crossed >= RELATIVE_PAIR_THRESHOLD;
}

/** Per spouse-family group: the partner row, the family events (marriage,
 *  engagement, separation, divorce), family notes, and the aligned children
 *  list. Families are paired across the two files by `pairFamilies`. */
function buildFamilyRows(
  rows: FieldRow[],
  t: Translate,
  main: Individual | undefined,
  compare: Individual | undefined,
  mainDs: Dataset,
  compareDs: Dataset,
  showAge: boolean,
  confirmed: ReadonlyMap<string, string> | undefined,
): void {
  const famPairs = pairFamilies(main, compare, mainDs, compareDs, (m, i) => isConfirmedPair(confirmed, m, i));
  famPairs.forEach((pair) => {
    const mFam = pair.mainFam;
    const cFam = pair.compareFam;
    const famKey = familyKeyBase(pair);

    const mSpouseId = mFam ? (mFam.husband === main?.id ? mFam.wife : mFam.husband) : undefined;
    const cSpouseId = cFam ? (cFam.husband === compare?.id ? cFam.wife : cFam.husband) : undefined;
    const mSpouse = mSpouseId ? mainDs.individuals.get(mSpouseId) : undefined;
    const cSpouse = cSpouseId ? compareDs.individuals.get(cSpouseId) : undefined;
    const mSpouseRel = mSpouse ? [partnerToRelative(mSpouse, showAge)] : [];
    const cSpouseRel = cSpouse ? [partnerToRelative(cSpouse, showAge)] : [];

    // A family whose only recorded parent is this person has nobody to be named
    // after — "Family with (unnamed)" reads as a nameless partner who does not
    // exist. A partner who is merely nameless still gets the "with" form, under
    // the translated stand-in.
    const spouse = mSpouse ?? cSpouse;
    const spouseName = translateUnnamed(displayName(spouse?.names[0]), t);

    rows.push({
      key: `${famKey}.header`,
      label: spouse
        ? t("field.familyWith", { name: spouseName, defaultValue: `Family with ${spouseName}` })
        : t("field.familyNoPartner", { defaultValue: "Family with no partner" }),
      main: "",
      incoming: "",
      state: "agree",
      isGroupHeader: true,
    });

    if (mSpouseRel.length > 0 || cSpouseRel.length > 0) {
      pushRelativesRow(rows, `${famKey}.partner`, formatFieldLabel(t, "partners"), mSpouseRel, cSpouseRel, { confirmed });
    }

    const mFamPool = recordCitations(mFam);
    const cFamPool = recordCitations(cFam);
    // A link the incoming family hangs on the record itself belongs on the
    // event its register documents — a marriage book's page on the couple's
    // own `MARR`, which is exactly where the merge writes it (see
    // `placeRecordLink`). Reviewed there, then, and not on the family's row.
    const famMoved = eventBoundLinks(mFam, gatherLinks(cFam), mainDs, incomingEventTags(cFam));
    for (const { tag: etag, mainIdx, compareIdx, keyIdx } of familyEventInstances(mFam, cFam)) {
      const mEv = mainIdx >= 0 ? mFam?.events.filter((e) => e.tag === etag)[mainIdx] : undefined;
      const cEv = compareIdx >= 0 ? cFam?.events.filter((e) => e.tag === etag)[compareIdx] : undefined;
      if (!mEv && !cEv) continue;
      // The first instance of a tag keeps the plain `fam.<id>.MARR.<sub>` key
      // (so decisions saved before repeated family events were reviewed still
      // apply to it); a later one is `fam.<id>.MARR#<n>.<sub>`.
      const evKey = familyEventKey(etag, keyIdx);
      // A family `EVEN` gets the same custom-event treatment as on a person:
      // the TYPE is the event's name (header + "Title" sub-row) and its line
      // value compares under the "Value" label.
      const isEven = etag === "EVEN";
      const etagRows: FieldRow[] = [];
      pushRow(etagRows, `${famKey}.${evKey}.type`, isEven ? t("event.colTitle") : t("event.colType"), mEv?.type, cEv?.type);
      if (isEven) {
        pushRow(etagRows, `${famKey}.${evKey}.value`, t("event.colValue"), mEv?.value, cEv?.value);
      } else if (VALUE_EVENT_TAGS.has(etag)) {
        pushRow(etagRows, `${famKey}.${evKey}.value`, t("event.colValue"),
          eventValueText(mEv, isEven), eventValueText(cEv, isEven));
      }
      pushRow(etagRows, `${famKey}.${evKey}.date`, t("event.colDate"), mEv?.date?.raw, cEv?.date?.raw, undefined, phraseTitle(mEv?.date), phraseTitle(cEv?.date));
      pushRow(etagRows, `${famKey}.${evKey}.place`, t("event.colPlace"), mEv?.place?.raw, cEv?.place?.raw, undefined, undefined, cEv?.place?.originalRaw);
      pushRow(etagRows, `${famKey}.${evKey}.addr`, t("event.colAddr"), eventAddressFullText(mEv), eventAddressFullText(cEv), undefined, undefined, cEv?.address?.originalRaw);
      pushRow(etagRows, `${famKey}.${evKey}.husbage`, t("event.husbandAge"), mEv?.husbandAge, cEv?.husbandAge);
      pushRow(etagRows, `${famKey}.${evKey}.wifeage`, t("event.wifeAge"), mEv?.wifeAge, cEv?.wifeAge);
      pushRow(etagRows, `${famKey}.${evKey}.note`, t("event.colNote"), eventNotesText(mEv), eventNotesText(cEv));
      // The people the event names — a wedding's witnesses, the officiant.
      pushRow(etagRows, `${famKey}.${evKey}.assoc`, t("assoc.heading"),
        associatesText(mEv, mainDs, t), associatesText(cEv, compareDs, t));
      pushRow(etagRows, `${famKey}.${evKey}.agency`, t("event.colAgency"), mEv?.agency, cEv?.agency);
      pushRow(etagRows, `${famKey}.${evKey}.cause`, t("event.colCause"), mEv?.cause, cEv?.cause);
      pushRow(etagRows, `${famKey}.${evKey}.temple`, t("event.colTemple"), mEv?.temple, cEv?.temple);
      pushRow(etagRows, `${famKey}.${evKey}.status`, t("event.colStatus"), mEv?.status, cEv?.status);
      // Record-level links move onto the first instance, where `placeRecordLink`
      // writes them.
      const movedHere = keyIdx === 0 ? famMoved.byTag.get(etag) ?? [] : [];
      pushSourcesRow(etagRows, `${famKey}.${evKey}.sources`, t("field.sources"), mEv?.sources, cEv?.sources, mEv?.links,
        movedHere.length ? [...(cEv?.links ?? []), ...movedHere] : cEv?.links, mFamPool, cFamPool);
      // Which of them survived as icons — a link the main already cites here
      // reads as agreement and writes nothing.
      const etagSourcesRow = etagRows[etagRows.length - 1];
      if (movedHere.length && etagSourcesRow?.key === `${famKey}.${evKey}.sources`) {
        const carried = (etagSourcesRow.incomingLinkIcons ?? []).filter((url) => movedHere.includes(url));
        if (carried.length) etagSourcesRow.incomingRecordLinks = carried;
      }
      if (showAge) {
        attachAges(etagRows, `${famKey}.${evKey}.date`,
          coupleEventAges(mFam, mainDs, mEv, t),
          coupleEventAges(cFam, compareDs, cEv, t));
      }
      // One side has the event (see the guard above), so its header stands even
      // when there is nothing under it to compare — a marriage stated without a
      // date or place is still the record that the couple married.
      const baseLabel = familyEventLabel(etag, t, EVENT_LABELS[etag]);
      const headerType = isEven ? (mEv?.type ?? cEv?.type) : undefined;
      // As on a person: an incoming event with no field to bring it (`1 MARR
      // Y`) is brought by its header.
      const bare = !mEv && !!cEv && !etagRows.some((r) => r.state === "incoming-only" && !r.inPlace);
      rows.push({
        key: `${famKey}.${evKey}.header`,
        label: headerType?.trim() || baseLabel,
        labelTitle: isEven ? t("event.customTooltip", { tag: etag }) : undefined,
        main: "", incoming: "", state: bare ? "incoming-only" : "agree", isGroupHeader: true, isEventHeader: true,
        eventMainIdx: mainIdx, eventCompareIdx: compareIdx,
      });
      for (const r of etagRows) { r.eventMainIdx = mainIdx; r.eventCompareIdx = compareIdx; }
      rows.push(...etagRows);
    }

    // The family's own record-level citations and links, the couple's
    // counterpart to the person's "Sources" row — minus whatever moved onto
    // one of the family's events above.
    const famRecordLinks = gatherLinks(cFam).filter((url) => !famMoved.moved.has(url));
    pushSourcesRow(rows, `${famKey}.links`, formatFieldLabel(t, "links"), mFam?.sources, cFam?.sources,
      gatherLinks(mFam), famRecordLinks, mFamPool, cFamPool);

    const mFamNotes = mFam?.notes?.join("\n");
    const cFamNotes = cFam?.notes?.join("\n");
    pushRow(rows, `${famKey}.notes`, formatFieldLabel(t, `${famKey}.notes`), mFamNotes, cFamNotes);
    pushRow(rows, `${famKey}.private`, formatFieldLabel(t, `${famKey}.private`),
      mFam?.private ? `🔒 ${t("edit.privateLabel")}` : undefined,
      cFam?.private ? `🔒 ${t("edit.privateLabel")}` : undefined);
    pushRow(rows, `${famKey}.noEvents`, formatFieldLabel(t, `${famKey}.noEvents`),
      noEventsText(t, mFam?.noEvents), noEventsText(t, cFam?.noEvents));

    const mChildren = mFam ? mFam.children.map(id => mainDs.individuals.get(id)).filter((i): i is Individual => !!i) : [];
    const cChildren = cFam ? cFam.children.map(id => compareDs.individuals.get(id)).filter((i): i is Individual => !!i) : [];
    const mChildRels = individualsToRelatives(mChildren, showAge);
    const cChildRels = individualsToRelatives(cChildren, showAge);

    if (mChildRels.length > 0 || cChildRels.length > 0) {
      rows.push({ key: `${famKey}.children.header`, label: t("field.children"), main: "", incoming: "", state: "agree", isGroupHeader: true, isEventHeader: true });
      pushRelativesRow(rows, `${famKey}.children`, formatFieldLabel(t, "children"), mChildRels, cChildRels,
        { displayLabel: "", perChildChoice: true, kind: "child", confirmed });
    }
  });
}

/** The abbreviated lifespan ("1817–1921"), with the age appended ("1817–1921
 *  (104)") when `showAge` — the same suffix person cards get in Edit mode. */
function relativeYears(indi: Individual, showAge: boolean): string {
  const years = formatLifespan(findEvent(indi, "BIRT")?.date?.year, findEvent(indi, "DEAT")?.date?.year, isDeceased(indi));
  if (!showAge || !years) return years;
  const age = lifespanAge(indi);
  return age === undefined ? years : `${years} (${age})`;
}

function partnerToRelative(partner: Individual, showAge = false): Relative {
  const birth = findEvent(partner, "BIRT")?.date;
  const death = findEvent(partner, "DEAT")?.date;
  return {
    id: partner.id,
    name: partner.names[0],
    names: partner.names,
    text: lifespanLabel(partner),
    full: fullDatesLabel(partner),
    birthYear: birth?.year,
    birthApprox: birth?.qualifier !== "exact",
    birthDay: birth?.month != null && birth.day != null ? birth.month * 100 + birth.day : undefined,
    deathYear: death?.year,
    deathDay: death?.month != null && death.day != null ? death.month * 100 + death.day : undefined,
    displayName: displayName(partner.names[0]),
    years: relativeYears(partner, showAge),
    yearsApprox: yearsApprox(birth, death),
    sex: partner.sex,
  };
}

function individualsToRelatives(indis: Individual[], showAge = false): Relative[] {
  return indis
    .map((child, order) => ({ child, order, sort: birthSortKey(child) }))
    .sort((a, b) => a.sort - b.sort || a.order - b.order)
    .map(({ child }) => partnerToRelative(child, showAge));
}

interface FamPair {
  mainFam?: Family;
  compareFam?: Family;
}

/**
 * The key base of one family's rows: the incoming family's id when the pair
 * has one (the merge reads its choices under that key), and a main-only
 * family's id in a namespace of its own. The two files' xrefs are separate
 * namespaces that can hold the same id — an incoming file made from an export
 * of the main often does — so an unpaired main `@F1@` beside an incoming
 * `@F1@` would otherwise give two families the same row keys, and React would
 * leave one family's rows behind on the next pair the panel shows.
 */
function familyKeyBase(pair: FamPair): string {
  return pair.compareFam ? `fam.${pair.compareFam.id}` : `fam.main:${pair.mainFam!.id}`;
}

/** Has the user confirmed this main and this incoming person as one? Same
 *  question as the merge's `MergeContext.confirmedPair`. */
export type ConfirmedPair = (mainId: string, incomingId: string) => boolean;

/** {@link ConfirmedPair} over a {@link confirmedPeople}-style map. */
function isConfirmedPair(confirmed: ReadonlyMap<string, string> | undefined, mainId?: string, incomingId?: string): boolean {
  return !!mainId && !!incomingId && confirmed?.get(incomingId) === mainId;
}

/** What a confirmed pair scores wherever pairs are ranked: above any name. */
const CONFIRMED_PAIR_SCORE = 10;

/**
 * Pair the person's unions across the two files. A partner the user confirmed
 * (`confirmed`) pairs the unions outright, ahead of every name; confirmed
 * children count toward the shared-children evidence as matching children do.
 */
function pairFamilies(
  main: Individual | undefined,
  compare: Individual | undefined,
  mainDs: Dataset,
  compareDs: Dataset,
  confirmed?: ConfirmedPair,
): FamPair[] {
  const mFams = main ? main.spouseOf.map(id => mainDs.families.get(id)).filter((f): f is Family => !!f) : [];
  const cFams = compare ? compare.spouseOf.map(id => compareDs.families.get(id)).filter((f): f is Family => !!f) : [];

  const cand: { mi: number; ii: number; sim: number }[] = [];

  mFams.forEach((mf, mi) => {
    cFams.forEach((cf, ii) => {
      const mSpouseId = mf.husband === main?.id ? mf.wife : mf.husband;
      const cSpouseId = cf.husband === compare?.id ? cf.wife : cf.husband;
      const mSpouse = mSpouseId ? mainDs.individuals.get(mSpouseId) : undefined;
      const cSpouse = cSpouseId ? compareDs.individuals.get(cSpouseId) : undefined;

      /** Share of this main family's children that also appear in the incoming
       *  one — the evidence that two unions are the same when their partners
       *  don't say so themselves. */
      const childOverlap = (): number => {
        const mKids = mf.children.map(id => mainDs.individuals.get(id)).filter(Boolean) as Individual[];
        const cKids = cf.children.map(id => compareDs.individuals.get(id)).filter(Boolean) as Individual[];
        let matches = 0;
        mKids.forEach(mk => {
          if (cKids.some(ck => confirmed?.(mk.id, ck.id) || relativeSimilarity(partnerToRelative(mk), partnerToRelative(ck), "child") >= RELATIVE_PAIR_THRESHOLD)) {
            matches++;
          }
        });
        return matches > 0 ? matches / Math.max(mKids.length, cKids.length) : 0;
      };

      let sim = 0;
      if (mSpouse && cSpouse && confirmed?.(mSpouse.id, cSpouse.id)) {
         sim = CONFIRMED_PAIR_SCORE;
      } else if (mSpouse && cSpouse && unionsContradict(mf, cf, mSpouse, cSpouse)) {
         // The dates say two marriages — a wife dead before the other wedding,
         // or two exactly dated weddings years apart — however alike the two
         // partners' names. Only shared children can still tie them together.
         sim = childOverlap();
      } else if (mSpouse && cSpouse) {
         // Both unions name a partner, so the partners decide: two people are
         // the same one only at the bar the table uses everywhere else
         // (RELATIVE_PAIR_THRESHOLD). Below it they are different people, and
         // pairing the unions would file one person's marriage under another's
         // — the two are shown as separate families instead, unless matching
         // children prove the couple is the same after all.
         sim = samePartner(partnerToRelative(mSpouse), partnerToRelative(cSpouse))
           ? Math.max(relativeSimilarity(partnerToRelative(mSpouse), partnerToRelative(cSpouse)), PARTNER_PAIR_SCORE)
           : childOverlap();
      } else if (mFams.length === 1 && cFams.length === 1) {
         // One union on each side and no partner named on one of them: nothing
         // else to confuse them with.
         sim = 1;
      } else if (!mSpouse && !cSpouse) {
         // Neither union names a partner: the same "family with no partner" on
         // both sides, unless shared children tie it to another one. Left
         // apart, the incoming copy would be offered as a family of its own.
         sim = Math.max(childOverlap(), 0.5);
      } else {
         sim = childOverlap();
      }

      if (sim >= 0.5) {
         cand.push({ mi, ii, sim });
      }
    });
  });

  cand.sort((a, b) => b.sim - a.sim);
  const matchOf = new Map<number, number>();
  const usedC = new Set<number>();
  const usedM = new Set<number>();
  for (const p of cand) {
    if (usedM.has(p.mi) || usedC.has(p.ii)) continue;
    usedM.add(p.mi);
    usedC.add(p.ii);
    matchOf.set(p.mi, p.ii);
  }

  const pairs: FamPair[] = [];
  mFams.forEach((mf, mi) => {
    const ii = matchOf.get(mi);
    pairs.push({ mainFam: mf, compareFam: ii !== undefined ? cFams[ii] : undefined });
  });
  cFams.forEach((cf, ii) => {
    if (!usedC.has(ii)) pairs.push({ compareFam: cf });
  });
  // Shown in life order, as Edit shows them: by the marriage date (else the
  // first child's birth) — the main side's when it has one, else the incoming
  // side's. Undatable unions keep their file order at the end (stable sort).
  if (pairs.length < 2) return pairs;
  const key = (p: FamPair): number => {
    const m = p.mainFam ? marriageSortKey(p.mainFam, mainDs) : Infinity;
    return m !== Infinity ? m : p.compareFam ? marriageSortKey(p.compareFam, compareDs) : Infinity;
  };
  return pairs
    .map((p) => ({ p, k: key(p) }))
    .sort((a, b) => (a.k === b.k ? 0 : a.k - b.k))
    .map((x) => x.p);
}

/**
 * Main family id → the `fam.<id>` key base used for that family's rows in
 * `individualFieldRows` (see the `famKey` derivation above: a paired family
 * is keyed by the *compare* side's id, not the main's). Callers that walk
 * the main's own family records — e.g. the edit view rendering a confirmed
 * merge's preview — need this to look up highlight/incoming data by the
 * main family id they have on hand.
 */
/**
 * Incoming family id → the main family id the review paired it with — i.e.
 * the pair whose rows the user actually saw and judged (`pairFamilies` is
 * what `buildFamilyRows` renders). The merge writes family-row choices into
 * exactly this family, so review and merge can never disagree about which
 * main family a choice was made against. Unpaired incoming families are
 * absent; the merge falls back to its own spouse matching for those.
 */
export function pairedMainFamilies(
  main: Individual | undefined,
  compare: Individual | undefined,
  mainDs: Dataset,
  compareDs: Dataset,
  /** The confirmed pairs the review paired with — see `pairFamilies`. */
  confirmed?: ConfirmedPair,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of pairFamilies(main, compare, mainDs, compareDs, confirmed)) {
    if (pair.mainFam && pair.compareFam) map.set(pair.compareFam.id, pair.mainFam.id);
  }
  return map;
}

export function familyMergeKeyBases(
  main: Individual | undefined,
  compare: Individual | undefined,
  mainDs: Dataset,
  compareDs: Dataset,
  /** The confirmed pairs the review paired with — see `pairFamilies`. */
  confirmed?: ConfirmedPair,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of pairFamilies(main, compare, mainDs, compareDs, confirmed)) {
    if (pair.mainFam) map.set(pair.mainFam.id, familyKeyBase(pair));
  }
  return map;
}

/** Sortable birth-date value (YYYYMMDD); +Infinity when no birth year is known. */
function birthSortKey(indi: Individual): number {
  const d = findEvent(indi, "BIRT")?.date;
  if (!d || d.year == null) return Number.POSITIVE_INFINITY;
  return d.year * 10000 + (d.month ?? 0) * 100 + (d.day ?? 0);
}

/** {@link parentIndi} wrapped as an alignable relative list (empty when the
 *  person, or that parent, is absent). */
function parentRelative(
  indi: Individual | undefined,
  ds: Dataset,
  role: "husband" | "wife",
  showAge = false,
): Relative[] {
  const parent = indi ? parentIndi(indi, ds, role) : undefined;
  return parent ? [partnerToRelative(parent, showAge)] : [];
}

interface Relative {
  /** The relative's individual id, used to link/navigate to them. */
  id?: string;
  name: PersonName | undefined;
  /** Every name the relative carries, primary first — an aka "Helena" on a
   *  Milena lets her pair with an incoming Helena. */
  names?: readonly PersonName[];
  text: string;
  /** Full-date variant for the hover tooltip; falls back to text when absent. */
  full?: string;
  /** Birth year, when known — used to align same-named relatives by birth. */
  birthYear?: number;
  /** True when the birth year is an estimate (ABT/EST/CAL) rather than an
   *  exact assertion — widens how much a birth-year gap counts against pairing. */
  birthApprox?: boolean;
  /** Day within the year (month × 100 + day), when the birth is that precise —
   *  tells two children of one birth year apart. */
  birthDay?: number;
  /** Death year, when known. */
  deathYear?: number;
  /** Day within the death year (month × 100 + day), when recorded that
   *  precisely — two records agreeing to the day on a death are one person. */
  deathDay?: number;
  /** Display name. */
  displayName?: string;
  years?: string;
  yearsApprox?: YearsApprox;
  sex?: Sex;
}


/**
 * Summary counts over a set of field rows:
 *  - `newCount`  = fields the compare record has but the main lacks (to add)
 *  - `diffCount` = fields both have but that differ (to reconcile)
 *  - `linkCount` = links the compare has that the main lacks — bare, or the
 *    page URL a citation carries (such a row counts as new/diff and link)
 *
 * Links are tallied separately (not folded into new/diff) so the matches list
 * can surface and filter on them as their own dimension.
 */
export function fieldDiffCounts(
  rows: FieldRow[],
): { newCount: number; diffCount: number; linkCount: number } {
  let newCount = 0;
  let diffCount = 0;
  let linkCount = 0;
  for (const row of rows) {
    // Already in the file: shown for the record, but nothing this match adds.
    if (row.taken || row.inPlace) continue;
    const isLink = row.mainLinks !== undefined || row.incomingLinks !== undefined;
    const isSources = row.mainSources !== undefined || row.incomingSources !== undefined
      || row.mainLinkIcons !== undefined || row.incomingLinkIcons !== undefined;
    if (isLink) {
      const mainKeys = new Set((row.mainLinks ?? []).map(linkKey));
      if ((row.incomingLinks ?? []).some((url) => !mainKeys.has(linkKey(url)))) linkCount++;
    } else if (isSources) {
      // row.state also folds in icon-only links (for default-choice purposes),
      // so re-derive the citation-only comparison here to keep those tallied
      // exclusively via linkCount below, not double-counted into new/diff.
      const mKeys = new Set((row.mainSources ?? []).map(sourceCitationKey));
      const iKeys = new Set((row.incomingSources ?? []).map(sourceCitationKey));
      if (!mKeys.size && iKeys.size) newCount++;
      else if (mKeys.size && iKeys.size && !(mKeys.size === iKeys.size && [...mKeys].every((k) => iKeys.has(k)))) diffCount++;
    } else if (row.state === "incoming-only") newCount++;
    else if (row.state === "conflict") diffCount++;
    // A URL the row brings is a new link whether it sits bare beside the
    // sources or inside a citation (its exact page, not a repository fallback
    // every citation of that archive shares). One per row.
    if (isSources) {
      const urlsOf = (icons: string[] | undefined, sources: SourceCitation[] | undefined, exactOnly: boolean) => [
        ...(icons ?? []),
        ...(sources ?? []).flatMap((c) => (c.url && (c.exact || !exactOnly) ? [c.url] : [])),
      ];
      const mainUrlKeys = new Set(urlsOf(row.mainLinkIcons, row.mainSources, false).map(linkKey));
      if (urlsOf(row.incomingLinkIcons, row.incomingSources, true).some((url) => !mainUrlKeys.has(linkKey(url)))) linkCount++;
    }
  }
  return { newCount, diffCount, linkCount };
}

// --- helpers ---------------------------------------------------------------

/** Set the age badges on an already-built date row (found by key); a no-op when
 *  the row wasn't pushed (no date on either side) or there are no ages. */
function attachAges(
  rows: FieldRow[],
  key: string,
  mainAges: AgeBadge[] | undefined,
  incomingAges: AgeBadge[] | undefined,
): void {
  if (!mainAges && !incomingAges) return;
  const row = rows.find((r) => r.key === key);
  if (!row) return;
  if (mainAges) row.mainAges = mainAges;
  if (incomingAges) row.incomingAges = incomingAges;
}

/** The parent (father via HUSB, mother via WIFE) from the first family this
 *  person is a child in. The single lookup behind both the parent rows
 *  ({@link parentRelative}) and the parents' ages on a birth row. */
function parentIndi(indi: Individual, ds: Dataset, role: "husband" | "wife"): Individual | undefined {
  for (const famId of indi.childOf) {
    const id = ds.families.get(famId)?.[role];
    const parent = id ? ds.individuals.get(id) : undefined;
    if (parent) return parent;
  }
  return undefined;
}

/** Age(s) at an individual event's date: the parents' ages ("♂/♀") on a birth,
 *  otherwise the person's own age. Undefined when the date or a birth is missing. */
function eventAgeBadges(
  indi: Individual | undefined,
  ds: Dataset | undefined,
  ev: GedEvent | undefined,
  tag: string,
  t: Translate,
): AgeBadge[] | undefined {
  if (!ev?.date) return undefined;
  if (tag === "BIRT") {
    if (!indi || !ds) return undefined;
    return coupleAgesDisplay(
      parentIndi(indi, ds, "husband"),
      parentIndi(indi, ds, "wife"),
      ev.date,
      { husband: t("event.age.father"), wife: t("event.age.mother") },
      t,
    );
  }
  const birth = birthDateOf(indi);
  const age = ageBetween(birth, ev.date);
  if (age === undefined) return undefined;
  const detail = fullAgeBetween(birth, ev.date, t);
  return [{ text: String(age), title: detail ? `${t("event.age.person")}: ${detail}` : t("event.age.person") }];
}

/** The husband's and wife's ages ("♂/♀") at a family event's date. */
function coupleEventAges(
  fam: Family | undefined,
  ds: Dataset | undefined,
  ev: GedEvent | undefined,
  t: Translate,
): AgeBadge[] | undefined {
  if (!fam || !ds || !ev?.date) return undefined;
  return coupleAgesDisplay(
    fam.husband ? ds.individuals.get(fam.husband) : undefined,
    fam.wife ? ds.individuals.get(fam.wife) : undefined,
    ev.date,
    { husband: t("event.age.husband"), wife: t("event.age.wife") },
    t,
  );
}

function pushRow(
  rows: FieldRow[],
  key: string,
  label: string,
  main: string | undefined,
  incoming: string | undefined,
  displayLabel?: string,
  mainTitle?: string,
  incomingTitle?: string,
): void {
  const m = (main ?? "").trim();
  const i = (incoming ?? "").trim();
  if (!m && !i) return; // nothing to show
  rows.push({ key, label, main: m, incoming: i, state: stateOf(key, m, i), displayLabel, mainTitle, incomingTitle });
}

/**
 * An event's line value as something to compare, or nothing when it is the bare
 * `Y` GEDCOM writes for "this happened and no more is known" — a flag, not a
 * value, and one {@link pushPresenceRow} states in words instead. A custom
 * `EVEN`/`FACT` keeps whatever its line says: there the value is the content.
 */
function eventValueText(event: GedEvent | undefined, isEven: boolean): string | undefined {
  const value = event?.value;
  if (isEven || !isOccurrenceFlag(value)) return value;
  return undefined;
}

/**
 * Push a list-of-relatives row (partners, children) whose two sides are *aligned*
 * by name: a main relative and its closest incoming counterpart share a line,
 * while relatives with no match on the other side get a line of their own (the
 * opposite cell left blank). This lines matching people up so differences and
 * additions are easy to spot. Blank-padding is kept out of the emptiness/state
 * test so a one-sided list still reads as main-/incoming-only.
 */
function pushRelativesRow(
  rows: FieldRow[],
  key: string,
  label: string,
  main: Relative[],
  incoming: Relative[],
  opts: { displayLabel?: string; perChildChoice?: boolean; kind?: RelativeKind; confirmed?: ReadonlyMap<string, string> } = {},
): void {
  if (main.length === 0 && incoming.length === 0) return;
  const { displayLabel, perChildChoice, kind = "partner", confirmed } = opts;
  const pairs = alignRelatives(main, incoming, kind, confirmed);
  // Joined text is still kept so comparison/state and the merge's default choice
  // (main-if-present) work; rendering uses the structured `relatives` pairs.
  const m = main.length ? pairs.map((p) => p.main?.text ?? "").join("\n") : "";
  const i = incoming.length ? pairs.map((p) => p.incoming?.text ?? "").join("\n") : "";
  // A pair you confirmed is one person, whatever each file calls them (Mina
  // and Marija): the row agrees, so a parent is not shown as a disagreement.
  const samePerson = (p: RelativePair) =>
    !!p.main && !!p.incoming && (compareKey(p.main.text) === compareKey(p.incoming.text)
      || (!!p.incoming.id && confirmed?.get(p.incoming.id) === p.main.id));
  const state: FieldState =
    m && !i ? "main-only" : !m && i ? "incoming-only" : pairs.every(samePerson) ? "agree" : "conflict";
  rows.push({
    key,
    label,
    ...(displayLabel !== undefined ? { displayLabel } : {}),
    ...(perChildChoice ? { perChildChoice: true } : {}),
    main: m,
    incoming: i,
    state,
    relatives: pairs,
    mainRefs: pairs.map((p) => p.main?.id),
    incomingRefs: pairs.map((p) => p.incoming?.id),
  });
}

/** One relative as an aligned cell: visible text, id, and a full-date tooltip
 *  (only when it adds detail beyond the text). */
function relativeCell(r: Relative): RelativeCell {
  return {
    text: r.text,
    id: r.id,
    title: r.full && r.full !== r.text ? r.full : undefined,
    name: r.displayName,
    years: r.years,
    yearsApprox: r.yearsApprox,
    sex: r.sex,
  };
}

/**
 * In which role a pair of relatives is being compared. Children of one couple
 * carry their parents' surname whatever their given names, so between them the
 * surname is not evidence; a partner's surname is.
 */
type RelativeKind = "child" | "partner";

/**
 * Minimum name similarity for two relatives to be paired onto the same line.
 * Set high because relatives typically share a surname (which alone scores ~0.6),
 * so distinguishing the same person from a same-surname sibling rests on the
 * given name: this threshold demands a strong given-name agreement too, pairing
 * spelling variants (Ana/Anna) while keeping distinct siblings (Berta/Doris) apart.
 * Between children, where the surname is dropped altogether, it *is* the
 * given-name bar — and deliberately the same 0.85 the matcher calls two records
 * one person at (`SAME_PERSON_GIVEN`).
 */
export const RELATIVE_PAIR_THRESHOLD = 0.85;

/**
 * How far two *exact* birth years may sit apart before the gap is read as
 * "different children" rather than as a discrepancy over one child. A year
 * taken off a baptism a season later, or a transcription slip, moves a birth
 * by a year or two — Katarina 1803 against her own record as Catharina 1805 —
 * so the pairing tolerates that much while a wider gap still pulls same-named
 * siblings apart. Kept just under `SAME_PERSON_YEAR_GAP` (±3), the record-level
 * bar the matcher itself applies to one person's two records.
 */
const EXACT_YEAR_TOLERANCE = 2;

/**
 * How alike two individuals look *as relatives* — the same name + birth-year
 * signal that aligns partners and children in the review table, exposed so
 * other views pair people the same way (the compare tree falls back to it for
 * spouses the matcher never paired). At or above
 * {@link RELATIVE_PAIR_THRESHOLD} means "the same person"; the caller says in
 * which role it is asking, because two children of one couple are compared on
 * their given names alone (their surname is their parents'). Ranking score,
 * not a 0..1 similarity — the birth-year bonus can carry it past 1.
 */
export function relativePersonSimilarity(
  a: Individual,
  b: Individual,
  kind: RelativeKind = "partner",
): number {
  return relativeSimilarity(partnerToRelative(a), partnerToRelative(b), kind);
}

/**
 * Do the two unions' own dates make them two marriages? Either partner dead
 * (on an exact date) in a year before the other union's exactly dated
 * marriage — a widower's first wife cannot be his second — or two exactly
 * dated marriages further apart than a transcription slip
 * ({@link EXACT_YEAR_TOLERANCE}). Approximate dates never contradict.
 */
function unionsContradict(mf: Family, cf: Family, mSpouse: Individual, cSpouse: Individual): boolean {
  const exactYear = (d: GedDate | undefined) => (d?.qualifier === "exact" ? d.year : undefined);
  const mMarr = exactYear(mf.events.find(e => e.tag === "MARR")?.date);
  const cMarr = exactYear(cf.events.find(e => e.tag === "MARR")?.date);
  const mDeath = exactYear(findEvent(mSpouse, "DEAT")?.date);
  const cDeath = exactYear(findEvent(cSpouse, "DEAT")?.date);
  if (mMarr != null && cDeath != null && cDeath < mMarr) return true;
  if (cMarr != null && mDeath != null && mDeath < cMarr) return true;
  return mMarr != null && cMarr != null && Math.abs(mMarr - cMarr) > EXACT_YEAR_TOLERANCE;
}

/**
 * Score given to a union pair joined on the partner's given name alone (see
 * {@link samePartner}) — above the 0.5 bar `pairFamilies` admits candidates at,
 * but below any full-name agreement, so a partner who matches outright still
 * wins the pairing when both compete for the same union.
 */
const PARTNER_PAIR_SCORE = 0.6;

/**
 * Are these two partners the same person? Their whole names agreeing at
 * {@link RELATIVE_PAIR_THRESHOLD} settles it. Failing that, an equally strong
 * *given* name still does, provided no two known birth years contradict it:
 * a wife carried under her maiden name in one file and her married name in the
 * other shares only her given name ("Ana Novak" vs "Ana Bratuša" scores 0.67),
 * and that is a spelling of one woman, not two marriages.
 */
function samePartner(a: Relative, b: Relative): boolean {
  if (relativeSimilarity(a, b) >= RELATIVE_PAIR_THRESHOLD) return true;
  if (a.birthYear != null && b.birthYear != null && a.birthYear !== b.birthYear) return false;
  const aGiven = a.name?.given?.trim();
  const bGiven = b.name?.given?.trim();
  if (!aGiven || !bGiven) return false;
  return (knownGivenSimilarity(a.names ?? [a.name!], b.names ?? [b.name!]) ?? 0) >= RELATIVE_PAIR_THRESHOLD;
}

/**
 * Every name a relative goes by, comparable and whole: an additional name
 * missing a part takes it from the primary name. A married name is often only
 * a surname (`1 NAME /Tiringer/`), and on its own it would match every
 * Tiringer in sight, the husband included; as "Marija Tiringer" it is her.
 */
function knownNames(r: Relative, primary: PersonName): PersonName[] {
  const out = [primary];
  for (const n of r.names?.slice(1) ?? []) {
    const c = comparableName(n);
    if (!c?.given && !c?.surname) continue;
    out.push({ ...c, given: c.given || primary.given, surname: c.surname || primary.surname });
  }
  return out;
}

/**
 * {@link nameSimilarity} of two partners or parents, or — when either carries
 * additional names (maiden/married, aka) — of the closest pair across all of
 * them. As in the matcher (`knownGivenSimilarity`), an alias counts only once
 * it names the same person, and at most `ALIAS_GIVEN_CEILING`.
 */
function knownNameSimilarity(a: Relative, b: Relative, an: PersonName, bn: PersonName): number {
  let best = nameSimilarity(an, bn) ?? 0;
  if (best >= ALIAS_GIVEN_CEILING || ((a.names?.length ?? 0) < 2 && (b.names?.length ?? 0) < 2)) return best;
  const aNames = knownNames(a, an);
  const bNames = knownNames(b, bn);
  for (const x of aNames) {
    for (const y of bNames) {
      if (x === an && y === bn) continue;
      // Two wives of one man share his surname as their married name, so a
      // surname met through an alias identifies nobody — "Katarina /Jakša/"
      // and "Ana /Jakša/" are two women. The given names must agree on their
      // own, as the matcher requires of an alias (`knownGivenSimilarity`).
      if (!x.given || !y.given || givenSimilarity(x.given, y.given) < SAME_PERSON_GIVEN) continue;
      const sim = nameSimilarity(x, y) ?? 0;
      if (sim >= RELATIVE_PAIR_THRESHOLD) best = Math.max(best, Math.min(ALIAS_GIVEN_CEILING, sim));
    }
  }
  return best;
}

/**
 * Greedily pair main and incoming relatives by name similarity (best pairs
 * first), then emit aligned pairs: matched relatives share a pair in main
 * order, main-only relatives get a pair with no incoming side, and any
 * unmatched incoming relatives are appended with no main side.
 *
 * Best-first is what keeps a reused name straight — a child who died young and
 * whose name went to the next one, three or four Marijas deep. Every exact
 * birth-year agreement scores above every near miss (+0.15 against +0.05), so
 * all the exactly-dated pairs are taken before a single year-apart one is
 * considered, and a Marija only reaches a sibling's year once her own record
 * has no counterpart left. What best-first cannot settle is a genuine tie —
 * see the ambiguity guard below.
 *
 * A pair the user has confirmed (`confirmed`, incoming id → main id) outranks
 * every name: it is taken first, and an incoming relative confirmed as someone
 * *else* pairs with nobody here by name.
 */
function alignRelatives(
  main: Relative[],
  incoming: Relative[],
  kind: RelativeKind,
  confirmed?: ReadonlyMap<string, string>,
): RelativePair[] {
  const cand: { mi: number; ii: number; sim: number }[] = [];
  main.forEach((m, mi) =>
    incoming.forEach((c, ii) => {
      const confirmedAs = c.id ? confirmed?.get(c.id) : undefined;
      if (confirmedAs !== undefined) {
        if (confirmedAs === m.id) cand.push({ mi, ii, sim: Infinity });
        return;
      }
      const sim = relativeSimilarity(m, c, kind);
      if (sim >= RELATIVE_PAIR_THRESHOLD) cand.push({ mi, ii, sim });
    }),
  );
  cand.sort((a, b) => b.sim - a.sim);

  const matchOf = new Map<number, number>(); // main index -> incoming index
  const usedIncoming = new Set<number>();
  const usedMain = new Set<number>();

  /** Two relatives the records say exactly the same things about: whichever of
   *  them a candidate takes, the same thing is asserted, so the choice between
   *  them settles nothing and costs nothing. Two records of one child, or two
   *  children a file cannot tell apart in the first place. */
  const interchangeable = (x: Relative, y: Relative): boolean =>
    x.birthYear === y.birthYear && x.birthDay === y.birthDay && x.deathYear === y.deathYear
    && x.birthApprox === y.birthApprox
    && foldToken(x.displayName ?? "") === foldToken(y.displayName ?? "");

  /**
   * Is another still-takeable candidate exactly as good as this one, and for a
   * *different* relative? Two Marijas born 1794 and 1796 against one incoming
   * Maria of 1795 sit a year from her either way, and nothing in the records
   * says which is hers — reusing a dead child's name makes that a real case,
   * not a contrived one. Taking the first would write an identity the evidence
   * doesn't carry, so neither pairs: both Marijas keep their own line and the
   * incoming child is offered as an addition, for you to judge. A tie between
   * relatives that are {@link interchangeable} asserts nothing either way and
   * is settled, as before, by the order they are listed in.
   */
  const ambiguous = (p: { mi: number; ii: number; sim: number }): boolean =>
    cand.some((q) =>
      q !== p && Math.abs(q.sim - p.sim) < 1e-9
      && ((q.mi === p.mi && !usedIncoming.has(q.ii) && !interchangeable(incoming[p.ii], incoming[q.ii]))
        || (q.ii === p.ii && !usedMain.has(q.mi) && !interchangeable(main[p.mi], main[q.mi]))));

  for (const p of cand) {
    if (usedMain.has(p.mi) || usedIncoming.has(p.ii)) continue;
    if (ambiguous(p)) continue;
    usedMain.add(p.mi);
    usedIncoming.add(p.ii);
    matchOf.set(p.mi, p.ii);
  }

  const pairs: RelativePair[] = [];
  main.forEach((m, mi) => {
    const ii = matchOf.get(mi);
    pairs.push({
      main: relativeCell(m),
      incoming: ii !== undefined ? relativeCell(incoming[ii]) : undefined,
    });
  });
  incoming.forEach((c, ii) => {
    if (usedIncoming.has(ii)) return;
    pairs.push({ incoming: relativeCell(c) });
  });
  return pairs;
}

/**
 * Do the dates alone say these are one person? Asked only when a name can't
 * (see {@link relativeSimilarity}), so the bar is agreement, not mere absence
 * of conflict: both births known, asserted rather than estimated, in the same
 * year, and never contradicted by the day within that year or by a death year.
 */
function datesIdentify(a: Relative, b: Relative): boolean {
  if (a.birthYear == null || b.birthYear == null) return false;
  if (a.birthApprox || b.birthApprox) return false;
  if (a.birthYear !== b.birthYear) return false;
  if (a.birthDay != null && b.birthDay != null && a.birthDay !== b.birthDay) return false;
  return !(a.deathYear != null && b.deathYear != null && a.deathYear !== b.deathYear);
}

/**
 * Similarity of two relatives, used to align children/partners. The name (given
 * + surname) is the base signal; birth year then nudges the score so the pairing
 * lines people up by name *and* birth: a shared birth year rescues a borderline
 * name match (spelling variants of the same child), while diverging birth years
 * pull same-named siblings apart so they don't collapse onto one line. The
 * year only ever corroborates a name that already agrees — see the guard below.
 */
function relativeSimilarity(a: Relative, b: Relative, kind: RelativeKind = "partner"): number {
  // Placeholders ("NN", "?", "Living") name nobody, so they count as missing
  // here exactly as they do in the matcher — two of them are not a match.
  const an = comparableName(a.name);
  const bn = comparableName(b.name);

  // A surname is the one thing everybody in the family shares, so on its own it
  // identifies nobody: an infant recorded without a given name would otherwise
  // score a *perfect* name match against each of its siblings in turn (the
  // weighted average is taken over the parts both sides have, and the surname
  // is the only one). Without a given name on both sides the dates have to
  // carry the pairing. The matcher holds its own pairs to the same bar — see
  // the `anchored` rule in scoreIndividual.
  if (!an?.given || !bn?.given) return datesIdentify(a, b) ? RELATIVE_PAIR_THRESHOLD : 0;

  // Children of one couple share the family surname by construction, so it
  // identifies nobody among them: weighted 0.6 in `nameSimilarity` it floors
  // every sibling pair at ~0.6, which lifted "Anton"/"Alojz" (given names
  // 0.64 apart — two brothers) to 0.856, over the bar. Only the given name
  // discriminates, so between children only the given name is compared, and
  // the bar becomes a given-name bar. The matcher drops the surname for the
  // same reason — see `givenNameSetSimilarity`. Partners keep the whole name:
  // there the surname is real evidence, not a shared inheritance. A child's
  // additional names count as the matcher counts them (`knownGivenSimilarity`).
  const nameSim = kind === "child"
    ? knownGivenSimilarity(a.names ?? [an], b.names ?? [bn]) ?? 0
    : knownNameSimilarity(a, b, an, bn);

  if (a.birthYear == null || b.birthYear == null) return nameSim;
  const gap = Math.abs(a.birthYear - b.birthYear);
  // An ABT/EST birth year on either side is an estimate, not an assertion, so
  // it shouldn't count as heavily against the pairing as a gap between two
  // exact dates would — mirrors the wider tolerance dateSimilarity gives
  // approximate dates.
  const tolerance = a.birthApprox || b.birthApprox ? 10 : EXACT_YEAR_TOLERANCE;
  if (gap > tolerance) return Math.max(0, nameSim - 0.25);
  // An estimate's wider tolerance only spares the pair the penalty: a year
  // nine off an estimate corroborates nothing, and crediting it lifted
  // "Marija Kambič" 1848 over the bar against a "Marija Jaklič" ~1839 — a
  // widower's two wives shown as one.
  if (gap > EXACT_YEAR_TOLERANCE) return nameSim;
  // Within tolerance the year *corroborates* the name and ranks the candidates
  // — it never stands in for a name. Siblings share the year they were born as
  // readily as the surname, so without this guard a shared 1803 lifted
  // "Katarina"/"Agnes" over the bar and consumed the incoming child her real
  // counterpart Neža needed. For children the name must already carry the
  // pairing on its own; for partners it need only not conflict outright.
  const eligible = kind === "child"
    ? nameSim >= RELATIVE_PAIR_THRESHOLD
    : (knownGivenSimilarity(a.names ?? [an], b.names ?? [bn]) ?? 0) >= PARENT_GIVEN_CONFLICT;
  if (!eligible) return nameSim;

  // Inside a shared year, the day is what tells a reused name apart: a child
  // who died in infancy and the next one given her name were both born in
  // 1828 — one on 2 January, one on 19 October. Same day corroborates further;
  // a different day in the same month reads as a transcription difference (a
  // baptism entered for a birth) and merely withdraws the year's credit, while
  // a different month is two children and takes the name's score down with it.
  // Asked of children only: which of two same-named siblings a record belongs
  // to is their question, and partners are pinned by the golden merge suite.
  if (kind === "child" && gap === 0 && a.birthDay != null && b.birthDay != null && a.birthDay !== b.birthDay) {
    const sameMonth = Math.floor(a.birthDay / 100) === Math.floor(b.birthDay / 100);
    // Unless the two records die on the same day: 19 Sep 1881 against 19 Aug
    // 1881, both dead on 1 October 1938, is one man and a slip of the month.
    // The death *year* alone would not do — the sisters above share theirs.
    const oneDeath = a.deathDay != null && a.deathDay === b.deathDay && a.deathYear === b.deathYear;
    return Math.max(0, sameMonth || oneDeath ? nameSim : nameSim - 0.25);
  }
  const dayAgrees = kind === "child" && gap === 0 && a.birthDay != null && a.birthDay === b.birthDay;
  // A death year both sides record separates two records of one child from two
  // children who share a name *and* a birth date.
  const deathAgrees = kind === "child" && a.deathYear != null && a.deathYear === b.deathYear;
  // Deliberately left above 1 when it lands there: the value ranks candidates
  // for the greedy pairing, and clamping made a child born the same year score
  // exactly as much as one born two years off, leaving which sibling paired to
  // the order they happened to be listed in.
  return nameSim + (dayAgrees ? 0.2 : gap === 0 ? 0.15 : 0.05) + (deathAgrees ? 0.05 : 0);
}

/**
 * Record-level links only (event links are shown per-event in their header rows).
 */
function gatherLinks(record: Individual | Family | undefined): string[] {
  if (!record) return [];
  const all: string[] = [...(record.links ?? [])];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of all) {
    const key = linkKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

/**
 * A row for an event's source citations, shown under its other fields so each
 * side's sources sit in their own column (like any other field) rather than
 * as badges on the event header. The event's own attached links (`_LINK`/`WWW`,
 * distinct from `SOUR` citations) ride along as icons on this same row — but a
 * link already covered by one of that side's citation URLs is dropped, since
 * the citation itself is already clickable to that URL.
 *
 * `mainPool`/`incomingPool` widen the link-to-citation matching to every
 * citation that side keeps on the whole record (see {@link recordCitations}),
 * not just the ones in this row.
 */
function pushSourcesRow(
  rows: FieldRow[],
  key: string,
  label: string,
  main: SourceCitation[] | undefined,
  incoming: SourceCitation[] | undefined,
  mainLinks?: string[],
  incomingLinks?: string[],
  mainPool: SourceCitation[] = [],
  incomingPool: SourceCitation[] = [],
): void {
  const mBase = main ?? [];
  // An incoming citation of the very page the main cites — named by its
  // address where the main names it by number — is shown as the main's own
  // citation, which is what the merge would write for it.
  const iCit = citedAsMain(incoming ?? [], [...mBase, ...mainPool]);
  const iBase = iCit.sources;
  // A plain link that resolves to the exact same archival page as a citation
  // already on the other side is the same record, just not yet itself a
  // citation on this side — show it as that citation (with the other side's
  // title/page) instead of a disconnected new link, so an identical source
  // doesn't read as a conflict needing a merge decision.
  const mRec = reconcileLinksAsCitations(mainLinks, mBase, [...iBase, ...incomingPool]);
  const iRec = reconcileLinksAsCitations(incomingLinks, iBase, [...mBase, ...mainPool]);
  const mRemainingLinks = mRec.remainingLinks;
  const iRemainingLinks = iRec.remainingLinks;
  // When the citation a link matched sits elsewhere on the other side's record
  // (that side cites the page on an event, this one hangs a bare link on the
  // person), it isn't in this row's other column yet — put it there too, so the
  // row reads as agreement instead of offering to import a page the other file
  // already cites.
  const m = withCitations(withCitations(mRec.sources, iRec.matched), iCit.matched);
  const i = withCitations(iRec.sources, mRec.matched);
  const mIcons = linksNotCitedAsSource(mRemainingLinks, m);
  const iIcons = linksNotCitedAsSource(iRemainingLinks, i);
  if (m.length === 0 && i.length === 0 && mIcons.length === 0 && iIcons.length === 0) return;
  const state = sourcesState(m, i, mIcons, iIcons);
  rows.push({
    key,
    label,
    // Keep a text form — including the icon-only links — so the default merge
    // choice (main-if-present) and the row's agree/conflict state see them
    // too, not just the citations.
    main: [...m.map((c) => c.title ?? c.sourceId), ...mIcons].join("\n"),
    incoming: [...i.map((c) => c.title ?? c.sourceId), ...iIcons].join("\n"),
    state,
    incomingAddsOnly: state === "conflict" && coversAll(i, m, iIcons, mIcons) ? true : undefined,
    mainSources: m.length ? m : undefined,
    incomingSources: i.length ? i : undefined,
    mainLinkIcons: mIcons.length ? mIcons : undefined,
    incomingLinkIcons: iIcons.length ? iIcons : undefined,
  });
}

/**
 * Incoming citations, each shown as the main's citation of the same page where
 * the main has one: a citation naming its page by address
 * (`PAGE https://…/?pg=86`) and the main's citation of that page by number,
 * with its image, are the same archival record — and the merge writes the
 * incoming one as the main's (see `placeCitation`) — so the two must read as
 * agreement, not as a second source to add. `matched` is the subset of
 * `mainSources` hit, for the caller to surface in the main column when it
 * came from elsewhere on the record.
 */
function citedAsMain(
  incoming: SourceCitation[],
  mainSources: SourceCitation[],
): { sources: SourceCitation[]; matched: SourceCitation[] } {
  if (!incoming.length || !mainSources.length) return { sources: incoming, matched: [] };
  const matched: SourceCitation[] = [];
  const seen = new Set<string>();
  const sources: SourceCitation[] = [];
  for (const c of incoming) {
    const key = c.exact && c.url ? linkKey(c.url) : undefined;
    const match = key ? mainSources.find((mc) => mc.exact && mc.url && linkKey(mc.url) === key) : undefined;
    if (match) matched.push(match);
    const shown = match ?? c;
    const shownKey = sourceCitationKey(shown);
    if (seen.has(shownKey)) continue;
    seen.add(shownKey);
    sources.push(shown);
  }
  return { sources, matched };
}

/** An event's own links, minus any already reachable via one of its source citations' URLs. */
function linksNotCitedAsSource(links: string[] | undefined, sources: SourceCitation[]): string[] {
  if (!links?.length) return [];
  const citedKeys = new Set(sources.filter((c) => c.url).map((c) => linkKey(c.url!)));
  return links.filter((url) => !citedKeys.has(linkKey(url)));
}

/**
 * Match a side's plain links against the *other* side's citations: a link
 * whose URL resolves (mod case/trailing-slash/Matricula-language) to the same
 * page as one of the other side's citations is that same archival record, so
 * it's added to this side's own citation list (reusing the other side's
 * title/page) and dropped from the plain-link list, rather than staying a
 * disconnected new link next to a citation that already covers it.
 *
 * `matched` is the subset of `otherSources` that was hit, so the caller can
 * also surface them in the other column when they came from outside the row.
 */
function reconcileLinksAsCitations(
  links: string[] | undefined,
  ownSources: SourceCitation[],
  otherSources: SourceCitation[],
): { sources: SourceCitation[]; matched: SourceCitation[]; remainingLinks: string[] } {
  if (!links?.length || !otherSources.length) {
    return { sources: ownSources, matched: [], remainingLinks: links ?? [] };
  }
  const matched: SourceCitation[] = [];
  const remainingLinks: string[] = [];
  for (const url of links) {
    const key = linkKey(url);
    const match = otherSources.find((c) => c.url && linkKey(c.url) === key);
    if (match) matched.push(match);
    else remainingLinks.push(url);
  }
  // A link the side's own citation already covers (the address a citation
  // names its page by is harvested as a link too) adds nothing.
  return { sources: withCitations(ownSources, matched), matched, remainingLinks };
}

/** `sources` plus any of `extra` it doesn't already carry (by citation identity). */
function withCitations(sources: SourceCitation[], extra: SourceCitation[]): SourceCitation[] {
  if (!extra.length) return sources;
  const have = new Set(sources.map(sourceCitationKey));
  const added = extra.filter((c) => {
    const key = sourceCitationKey(c);
    if (have.has(key)) return false;
    have.add(key);
    return true;
  });
  return added.length ? [...sources, ...added] : sources;
}

/**
 * Every citation a record carries at *any* scope — its own plus each event's —
 * as the pool a plain link on the other side is matched against. The two files
 * routinely attach the same archival page at different levels: one cites the
 * parish register on the death event, the other hangs a bare link on the
 * person. Without the whole-record view those never meet and the link reads as
 * a new source to import.
 *
 * Only citations whose URL is the precise cited page (`exact`) qualify. A
 * fallback URL is the holding repository's website, shared by every citation
 * from that archive, so it would match any link to that site and wrongly
 * silence a genuine import.
 */
/**
 * Which of the incoming record's plain links the merge will write as a citation
 * on an event rather than on the record, and on which event — a person's
 * baptism link on the baptism, a grave link on the burial, a couple's marriage
 * link on their `MARR` — the same question `placeRecordLink` answers when it
 * writes them (see `previewLinkPlacement`). Without the main dataset there is
 * nothing to resolve them against, so nothing moves and the links stay on the
 * record's own row.
 */
function eventBoundLinks(
  main: Individual | Family | undefined,
  incomingLinks: string[],
  mainDs: Dataset | undefined,
  /** Events the incoming record brings that the main one lacks — the burial a
   *  grave link documents is routinely one of them. The merge writes the
   *  record's links last, so such an event exists by the time the citation is
   *  placed; reviewing the link there is what lets the reader see the two
   *  together. */
  incomingEventTags?: ReadonlySet<string>,
): { byTag: Map<string, string[]>; moved: Set<string> } {
  const byTag = new Map<string, string[]>();
  const moved = new Set<string>();
  if (!main || !mainDs || incomingLinks.length === 0) return { byTag, moved };
  for (const url of incomingLinks) {
    const { eventTag } = previewLinkPlacement(main.raw, url, mainDs.records, { incomingEventTags });
    if (!eventTag) continue;
    byTag.set(eventTag, [...(byTag.get(eventTag) ?? []), url]);
    moved.add(url);
  }
  return { byTag, moved };
}

/** The event tags the incoming record offers, minus any instance the reader has
 *  already rejected — the events a citation may be reviewed on even where the
 *  main record has none yet, because taking it brings the event along. */
function incomingEventTags(
  compare: Individual | Family | undefined,
  rejectedEvents?: Set<string>,
): Set<string> {
  const tags = new Set<string>();
  if (!compare) return tags;
  const seen = new Map<string, number>();
  for (const e of compare.events) {
    const idx = seen.get(e.tag) ?? 0;
    seen.set(e.tag, idx + 1);
    if (!rejectedEvents?.has(`${e.tag}:${idx}`)) tags.add(e.tag);
  }
  return tags;
}

function recordCitations(record: Individual | Family | undefined): SourceCitation[] {
  if (!record) return [];
  const all = [...(record.sources ?? []), ...record.events.flatMap((e) => e.sources ?? [])];
  return all.filter((c) => c.exact && c.url);
}

/** Compares both citations and icon-only links together: a side "has" the
 * field if either is non-empty, so a links-only difference isn't masked as
 * "agree" just because the citations happen to match (or both be empty). */
function sourcesState(
  main: SourceCitation[],
  incoming: SourceCitation[],
  mainIcons: string[] = [],
  incomingIcons: string[] = [],
): FieldState {
  const m = new Set(main.map(sourceCitationKey));
  const i = new Set(incoming.map(sourceCitationKey));
  const mi = new Set(mainIcons.map(linkKey));
  const ii = new Set(incomingIcons.map(linkKey));
  const mainHas = m.size > 0 || mi.size > 0;
  const incomingHas = i.size > 0 || ii.size > 0;
  if (mainHas && !incomingHas) return "main-only";
  if (!mainHas && incomingHas) return "incoming-only";
  const sameCitations = m.size === i.size && [...m].every((x) => i.has(x));
  const sameIcons = mi.size === ii.size && [...mi].every((x) => ii.has(x));
  return sameCitations && sameIcons ? "agree" : "conflict";
}

/** Whether `side` carries every citation and link `other` does. */
function coversAll(side: SourceCitation[], other: SourceCitation[], sideIcons: string[], otherIcons: string[]): boolean {
  const s = new Set(side.map(sourceCitationKey));
  const si = new Set(sideIcons.map(linkKey));
  return other.every((c) => s.has(sourceCitationKey(c))) && otherIcons.every((u) => si.has(linkKey(u)));
}

function extraNameText(n: import("../gedcom/types").PersonName, t: Translate): string {
  const name = displayName(n);
  return n.type ? `${name} (${nameTypeLabel(n.type, t, n.typePhrase)})` : name;
}

/** Date rows that carry a person's birth year — birth, else baptism/christening
 *  as a proxy, the same evidence `birthYear` reads. Matches both the plain
 *  `BIRT.date` key and a repeated event's `BIRT.1.date`. */
const BIRTH_DATE_ROW = /^(BIRT|BAPM|CHR)(\.\d+)?\.date$/;

/**
 * Does this row disagree about *who the person is*, rather than about a detail
 * to reconcile? A conflicting given name or surname, or two birth dates naming
 * different years — the same evidence the compare tree paints a node red for
 * (see `nodeStatus` in chart/personTree), so a row and its node agree.
 */
export function isMajorDifference(row: FieldRow): boolean {
  // An event already taken into the file is settled: its incoming value is on
  // screen for the record, and the reader's own is the one that stands.
  if (row.state !== "conflict" || row.taken || row.inPlace) return false;
  if (row.key === "given" || row.key === "surname") return true;
  if (!BIRTH_DATE_ROW.test(row.key)) return false;
  const mainYear = parseDate(row.main).year;
  const incomingYear = parseDate(row.incoming).year;
  return mainYear !== undefined && incomingYear !== undefined && mainYear !== incomingYear;
}

function stateOf(key: string, main: string, incoming: string): FieldState {
  if (main && !incoming) return "main-only";
  if (!main && incoming) return "incoming-only";
  const keyFn = key.endsWith(".place")
    ? placeCompareKey
    : key.endsWith(".date")
      ? dateCompareKey
      : compareKey;
  return keyFn(main) === keyFn(incoming) ? "agree" : "conflict";
}


/** Events that can occur at most once per person — always paired with the incoming side, never score-gated. */
/** Single events pair whatever their dates and places say (below), and an
 *  event Edit materializes from an incoming suggestion can therefore go on
 *  being compared against it (see EventList). Re-exported for EventList. */
export { SINGLE_EVENT_TAGS };

export function orderedEventTags(
  main?: Individual,
  compare?: Individual,
): Array<{ tag: string; mainIdx: number; compareIdx: number; keyIdx: number; multi: boolean }> {
  const mEvents = main?.events ?? [];
  const cEvents = compare?.events ?? [];

  const mByTag = new Map<string, GedEvent[]>();
  const cByTag = new Map<string, GedEvent[]>();
  for (const e of mEvents) { const a = mByTag.get(e.tag) ?? []; a.push(e); mByTag.set(e.tag, a); }
  for (const e of cEvents) { const a = cByTag.get(e.tag) ?? []; a.push(e); cByTag.set(e.tag, a); }

  const allTags = new Set([...mByTag.keys(), ...cByTag.keys()]);
  type Instance = { tag: string; mainIdx: number; compareIdx: number; keyIdx: number; multi: boolean };
  const instances: Instance[] = [];

  for (const tag of allTags) {
    const mTagEvs = mByTag.get(tag) ?? [];
    const cTagEvs = cByTag.get(tag) ?? [];
    const multi = Math.max(mTagEvs.length, cTagEvs.length) > 1;

    if (!multi) {
      const mIdx = mTagEvs.length > 0 ? 0 : -1;
      const cIdx = cTagEvs.length > 0 ? 0 : -1;
      // When at least one side has a dated event and the pair scores too low, show them separately.
      // Birth/death/burial happen at most once per person, so they're always the same
      // event regardless of score — no splitting for those tags.
      // Only require one side to have a date so that a dated main event paired with a
      // clearly different-place compare event (no date) is still split correctly.
      if (mIdx >= 0 && cIdx >= 0
          && !SINGLE_EVENT_TAGS.has(tag)
          && (mTagEvs[0].date?.year != null || cTagEvs[0].date?.year != null)
          && eventPairScore(mTagEvs[0], cTagEvs[0]) < MIN_EVENT_PAIR_SCORE) {
        instances.push({ tag, mainIdx: 0, compareIdx: -1, keyIdx: 0, multi: true });
        instances.push({ tag, mainIdx: -1, compareIdx: 0, keyIdx: 1, multi: true });
      } else {
        instances.push({ tag, mainIdx: mIdx, compareIdx: cIdx, keyIdx: 0, multi: false });
      }
    } else {
      // Pair events by date+place similarity instead of positional index.
      const pairs = pairEventsByDatePlace(mTagEvs, cTagEvs);
      const usedM = new Set(pairs.map(p => p.mi));
      const usedC = new Set(pairs.map(p => p.ci));
      let keyIdx = 0;
      for (const { mi, ci } of pairs) instances.push({ tag, mainIdx: mi, compareIdx: ci, keyIdx: keyIdx++, multi: true });
      for (let mi = 0; mi < mTagEvs.length; mi++) if (!usedM.has(mi)) instances.push({ tag, mainIdx: mi, compareIdx: -1, keyIdx: keyIdx++, multi: true });
      for (let ci = 0; ci < cTagEvs.length; ci++) if (!usedC.has(ci)) instances.push({ tag, mainIdx: -1, compareIdx: ci, keyIdx: keyIdx++, multi: true });
    }
  }

  // Anchors for placing undated life-zone events (RESI, OCCU, …) between birth
  // and death rather than before all dated events — see `lifespanAnchors`.
  const anchors = lifespanAnchors([...mEvents, ...cEvents]);

  instances.sort((a, b) => {
    const me = a.mainIdx >= 0 ? (mByTag.get(a.tag) ?? [])[a.mainIdx] : undefined;
    const ce = a.compareIdx >= 0 ? (cByTag.get(a.tag) ?? [])[a.compareIdx] : undefined;
    const me2 = b.mainIdx >= 0 ? (mByTag.get(b.tag) ?? [])[b.mainIdx] : undefined;
    const ce2 = b.compareIdx >= 0 ? (cByTag.get(b.tag) ?? [])[b.compareIdx] : undefined;
    const dateA = zoneSortKey((me && orderingDate(me)) ?? (ce && orderingDate(ce)), a.tag, anchors);
    const dateB = zoneSortKey((me2 && orderingDate(me2)) ?? (ce2 && orderingDate(ce2)), b.tag, anchors);
    if (dateA !== dateB) return dateA - dateB;
    const posA = EVENT_ORDER.indexOf(a.tag);
    const posB = EVENT_ORDER.indexOf(b.tag);
    return (posA === -1 ? 999 : posA) - (posB === -1 ? 999 : posB) || a.keyIdx - b.keyIdx;
  });

  return instances;
}

/** One family event the review compares: the tag's `mainIdx`-th event on the
 *  main family against its `compareIdx`-th on the incoming one (-1: that side
 *  has none), under the row-key base {@link familyEventKey} gives `keyIdx`. */
export interface FamilyEventInstance { tag: string; mainIdx: number; compareIdx: number; keyIdx: number }

/**
 * The family events the review compares, tag by tag in
 * `EDITABLE_FAM_EVENT_TAGS` order. The first of each tag pairs with the
 * other side's first, whatever their dates say — as the review always paired
 * them, so a decision saved on `fam.<id>.MARR.date` keeps meaning that pair.
 * A tag recorded more than once (a civil and a church wedding, two
 * residences) pairs its remaining events by date and place, as a person's
 * repeated events pair (`orderedEventTags`); the unpaired ones stand alone.
 */
export function familyEventInstances(
  main?: { events: GedEvent[] },
  compare?: { events: GedEvent[] },
): FamilyEventInstance[] {
  const out: FamilyEventInstance[] = [];
  for (const tag of EDITABLE_FAM_EVENT_TAGS) {
    const m = main?.events.filter((e) => e.tag === tag) ?? [];
    const c = compare?.events.filter((e) => e.tag === tag) ?? [];
    if (!m.length && !c.length) continue;
    out.push({ tag, mainIdx: m.length ? 0 : -1, compareIdx: c.length ? 0 : -1, keyIdx: 0 });
    if (m.length < 2 && c.length < 2) continue;
    const pairs = pairEventsByDatePlace(m.slice(1), c.slice(1));
    const usedM = new Set(pairs.map((p) => p.mi + 1));
    const usedC = new Set(pairs.map((p) => p.ci + 1));
    let keyIdx = 1;
    for (const { mi, ci } of pairs) out.push({ tag, mainIdx: mi + 1, compareIdx: ci + 1, keyIdx: keyIdx++ });
    for (let mi = 1; mi < m.length; mi++) if (!usedM.has(mi)) out.push({ tag, mainIdx: mi, compareIdx: -1, keyIdx: keyIdx++ });
    for (let ci = 1; ci < c.length; ci++) if (!usedC.has(ci)) out.push({ tag, mainIdx: -1, compareIdx: ci, keyIdx: keyIdx++ });
  }
  return out;
}

/** The row-key segment of a family event instance: `MARR` for the first,
 *  `MARR#1`, `MARR#2`, … for the later ones (see {@link familyEventInstances}). */
export function familyEventKey(tag: string, keyIdx: number): string {
  return keyIdx ? `${tag}#${keyIdx}` : tag;
}

/** Birth-adjacent tags that should always sort before any dated event. */
const BIRTH_ZONE_TAGS = new Set(["BIRT", "BAPM", "CHR", "CHRA", "BLES", "FCOM", "CONF", "BARM", "BASM", "ADOP"]);

/**
 * Life-zone tags that can only occur while the person is alive, so they must
 * always sort before a known death/burial/cremation date even when their own
 * (often imprecise) date would otherwise rank later. WILL/PROB are excluded:
 * probate routinely happens after death, so their date should be trusted as-is.
 */
export const LIFE_ZONE_TAGS = new Set([
  "OCCU", "EDUC", "GRAD", "ORDN", "RETI", "_MILT", "_MILI",
  "TITL", "DSCR", "CAST", "RELI", "NATI", "RACE", "NCHI", "NMR", "NOBI", "LATR", "DEED", "_MEDC", "ILL",
  "RESI", "EMIG", "IMMI", "NATU", "CENS",
]);

/** Death/burial/funeral/interment/cremation tags — the terminal events a
 *  life-zone event must precede. */
export const DEATH_ZONE_TAGS = new Set(["DEAT", "CREM", "BURI", "_INTE", "_FNRL"]);

/** Earliest death-zone sort key among `events` with a known date, or `undefined` if none. */
export function minDeathZoneKey(events: { tag: string; date?: GedDate }[]): number | undefined {
  const keys = events
    .filter((e) => DEATH_ZONE_TAGS.has(e.tag) && e.date?.year != null)
    .map((e) => dateToSortKey(e.date));
  return keys.length > 0 ? Math.min(...keys) : undefined;
}

/**
 * Clamps a life-zone event's date key to land just before the earliest known
 * death/burial/cremation date, so an imprecise same-year date (e.g. a
 * year-only OCCU) never outranks it (see `dateToSortKey`: a year-only date
 * sorts after any specific date in that year). Other tags pass through.
 */
export function clampBeforeDeathZone(tag: string, key: number, minDeathKey: number | undefined): number {
  if (LIFE_ZONE_TAGS.has(bareTwinOf(tag) ?? tag) && minDeathKey != null && key >= minDeathKey) return minDeathKey - 1;
  return key;
}

/**
 * Symmetric to `clampBeforeDeathZone`: a birth-adjacent event (BAPM, CHR, …)
 * can only occur at/after birth, so it must never sort before a known birth
 * date — even when its own date is genuinely earlier. This happens when the
 * date being sorted comes from the *other* side of a comparison (e.g. a compare
 * record's precise 1859 christening ranked against a main's fuzzy `ABT 1862`
 * birth) or when a precise christening outranks a year-only birth in the same
 * record (a year-only date sorts to the end of its year; see `dateToSortKey`).
 * Clamps to just after the birth key, keeping birth-zone tags in `EVENT_ORDER`.
 */
export function clampAfterBirthZone(tag: string, key: number, maxBirthKey: number | undefined): number {
  if (BIRTH_ZONE_TAGS.has(tag) && maxBirthKey != null && key < maxBirthKey) {
    const pos = EVENT_ORDER.indexOf(tag);
    return maxBirthKey + (pos >= 0 ? pos : 5);
  }
  return key;
}

/**
 * Lifespan anchors used to place undated events relative to a person's known
 * birth/death dates — shared by the comparison view (`orderedEventTags`) and
 * the Edit view's event list so both order events identically.
 *  - `minBirthKey` — earliest known BIRT date key (anchors the BIRT row itself, so
 *    a life-zone event that's after the *earliest* birth never slips before the
 *    birth row just because the other side's record carries a later birth date).
 *  - `maxBirthKey` — latest known BIRT date key (anchors undated birth-zone tags).
 *  - `minDeathKey` — earliest known death-zone date key (clamps imprecise
 *    life-zone dates just before it).
 *  - `midLifeKey` — mid-point between birth and death, where undated life-zone
 *    events (RESI, OCCU, …) sort.
 */
export interface LifespanAnchors {
  midLifeKey: number;
  minBirthKey: number | undefined;
  maxBirthKey: number | undefined;
  minDeathKey: number | undefined;
  /** Latest known DEAT date key — what the body's fate (burial, cremation, …) follows. */
  deathKey?: number;
}

/** What becomes of the body: never before the death, whatever the dates' precision. */
const AFTER_DEATH_TAGS = ["CREM", "BURI", "_INTE", "_FNRL"];

/**
 * Keeps a burial, cremation or funeral after the death. A death known only to
 * the month (`OCT 2024`, `__.10.2024`) sorts mid-month and a year-only one at
 * the year's end, so a burial dated within that span — `16 OCT 2024` — would
 * otherwise list ahead of the death it follows. Clamps to just after the death
 * key, in the order the undated ones take.
 */
export function clampAfterDeath(tag: string, key: number, deathKey: number | undefined): number {
  const pos = AFTER_DEATH_TAGS.indexOf(tag);
  return pos >= 0 && deathKey != null && key < deathKey ? deathKey + pos + 1 : key;
}

/** Derive `LifespanAnchors` from a person's (and optionally a compare's) events. */
export function lifespanAnchors(events: { tag: string; date?: GedDate }[]): LifespanAnchors {
  const birthKeys = events
    .filter((e) => e.tag === "BIRT" && e.date?.year != null)
    .map((e) => dateToSortKey(e.date));
  const deathKeys = events
    .filter((e) => DEATH_ZONE_TAGS.has(e.tag) && e.date?.year != null)
    .map((e) => dateToSortKey(e.date));
  const minBirthKey = birthKeys.length > 0 ? Math.min(...birthKeys) : undefined;
  const maxBirthKey = birthKeys.length > 0 ? Math.max(...birthKeys) : undefined;
  const maxDeathKey = deathKeys.length > 0 ? Math.max(...deathKeys) : undefined;
  const minDeathKey = deathKeys.length > 0 ? Math.min(...deathKeys) : undefined;
  const deatKeys = events.filter((e) => e.tag === "DEAT" && e.date?.year != null).map((e) => dateToSortKey(e.date));
  const deathKey = deatKeys.length > 0 ? Math.max(...deatKeys) : undefined;
  const midLifeKey =
    minBirthKey != null && maxDeathKey != null ? (minBirthKey + maxDeathKey) / 2
    : minBirthKey != null ? minBirthKey + 30 * 10_000
    : maxDeathKey != null ? maxDeathKey - 30 * 10_000
    : 15_000_000; // ~year 1500 fallback
  return { midLifeKey, minBirthKey, maxBirthKey, minDeathKey, deathKey };
}

/**
 * Sort key for an event with the given date/tag. When the event has a date,
 * returns the precision-aware date key (clamped before any known death date for
 * life-zone tags, and after any known birth date for birth-zone tags). When
 * undated, uses zone-based placement:
 *  - Birth-zone tags (BIRT, BAPM, …): pinned just after the known birth date
 *    (so e.g. an undated christening still sorts after a dated birth), or
 *    key 0–5 when no birth date is known at all.
 *  - Death-zone tags (DEAT, CREM, BURI, _INTE, _FNRL): key 99_999_995–99_999_999, always last.
 *  - Life-zone tags (RESI, OCCU, …): key near `midLifeKey`, between birth and death.
 */
export function zoneSortKey(d: GedDate | undefined, tag: string, a: LifespanAnchors): number {
  if (d?.year != null) {
    const key = clampBeforeDeathZone(tag, dateToSortKey(d), a.minDeathKey);
    // The BIRT row anchors at the earliest birth evidence across the compared
    // pair: when the two records disagree (e.g. main `ABT 1820` vs compare
    // `1 NOV 1818`), the comparator picks the main date for the row, which can
    // let a contemporaneous life-zone event from the other side (a `1818`
    // residence) sort ahead of the birth. Clamping down to `minBirthKey` keeps
    // the birth row first while still letting a genuinely pre-birth event lead.
    // The birth itself is never pushed after the latest birth: a vaguer `1899`
    // on the other side would otherwise sort it past a `3 NOV 1899` death.
    if (tag === "BIRT") return a.minBirthKey != null ? Math.min(key, a.minBirthKey) : key;
    return clampAfterDeath(tag, clampAfterBirthZone(tag, key, a.maxBirthKey), a.deathKey);
  }
  const pos = EVENT_ORDER.indexOf(tag);
  if (BIRTH_ZONE_TAGS.has(tag)) {
    return a.maxBirthKey != null ? a.maxBirthKey + (pos >= 0 ? pos : 5) + 1 : (pos >= 0 ? pos : 5);
  }
  // Undated terminal events, in the order they happen: what becomes of the body
  // in sequence (a cremation precedes the laying to rest of the ashes), then
  // the funeral service, which a record may place after any of them.
  if (tag === "_FNRL") return 99_999_999;
  if (tag === "_INTE") return 99_999_998;
  if (tag === "BURI") return 99_999_997;
  if (tag === "CREM") return 99_999_996;
  if (tag === "DEAT") return 99_999_995;
  return a.midLifeKey + (pos === -1 ? 500 : pos * 1_000);
}


/** Minimum score for two events to be considered the same event. Below this they are shown separately. */
const MIN_EVENT_PAIR_SCORE = 0.6;

/** Greedy bipartite matching of events by date+place similarity. */
function pairEventsByDatePlace(
  mainEvents: GedEvent[],
  compareEvents: GedEvent[],
): { mi: number; ci: number }[] {
  const cands: { mi: number; ci: number; score: number }[] = [];
  for (let mi = 0; mi < mainEvents.length; mi++) {
    for (let ci = 0; ci < compareEvents.length; ci++) {
      const score = eventPairScore(mainEvents[mi], compareEvents[ci]);
      if (score >= MIN_EVENT_PAIR_SCORE) cands.push({ mi, ci, score });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  const usedM = new Set<number>();
  const usedC = new Set<number>();
  const pairs: { mi: number; ci: number }[] = [];
  for (const { mi, ci } of cands) {
    if (usedM.has(mi) || usedC.has(ci)) continue;
    usedM.add(mi);
    usedC.add(ci);
    pairs.push({ mi, ci });
  }
  return pairs;
}

/** The comparable content of an event, for the identical-pair fast path. */
function eventContentKey(e: GedEvent): string {
  return [e.type ?? "", e.value ?? "", e.date?.raw ?? "", e.place?.raw ?? "", e.address?.raw ?? "", e.note ?? ""].join("\x1f");
}

function eventPairScore(me: GedEvent, ce: GedEvent): number {
  // Two events with identical content are the same event, full stop. Without
  // this, two *undated* copies can never pair (missing dates cap the score
  // below the threshold), so comparing overlapping files showed the incoming
  // copy as a separate "incoming-only" event — and a confirm with default
  // choices then imported it as a duplicate.
  if (eventContentKey(me) === eventContentKey(ce)) return 1;
  return datePairSim(me.date, ce.date) * 0.6 + eventPlaceSim(me, ce) * 0.4;
}

/** Year-based date similarity: 1.0 for gap ≤ 1 year, decays to 0 beyond 10 years.
 *  Range qualifiers (FROM..TO, BET..AND) use their full span: overlapping ranges
 *  score 1.0 so an exact year that falls inside a FROM-TO period is a strong match. */
function datePairSim(a: GedDate | undefined, b: GedDate | undefined): number {
  if (a?.year == null || b?.year == null) return 0.3;
  const hasRange = (d: GedDate) => (d.qualifier === "range" || d.qualifier === "between") && d.year2 != null;
  const aLo = a.year;
  const aHi = hasRange(a) ? a.year2! : a.year;
  const bLo = b.year;
  const bHi = hasRange(b) ? b.year2! : b.year;
  if (aLo <= bHi && bLo <= aHi) return 1.0; // ranges overlap (or one point is inside the other)
  const gap = Math.max(aLo, bLo) - Math.min(aHi, bHi); // positive gap between non-overlapping ranges
  if (gap <= 1) return 1;
  if (gap <= 3) return 0.7;
  if (gap <= 5) return 0.4;
  if (gap <= 10) return 0.2;
  return 0;
}

/**
 * Place similarity: word overlap, plus a bonus when one side's address is
 * embedded in the other's place, plus a bonus when both sides name the same
 * locality (the first, most specific place component) — two events in
 * "Kranj" and "Kranj, Slovenia" are more likely the same place than two
 * events that merely share a shared municipality/country word.
 */
function eventPlaceSim(me: GedEvent, ce: GedEvent): number {
  const mWords = new Set([...placeWords(me.place?.raw), ...placeWords(me.address?.raw)]);
  const cWords = new Set([...placeWords(ce.place?.raw), ...placeWords(ce.address?.raw)]);
  const addrBonus =
    (me.address?.raw && placeContainsAddr(ce.place?.raw, me.address.raw)) ||
    (ce.address?.raw && placeContainsAddr(me.place?.raw, ce.address.raw))
      ? 0.4
      : 0;
  const mLocality = firstPlaceComponent(me.place?.raw);
  const cLocality = firstPlaceComponent(ce.place?.raw);
  const localityBonus = mLocality && mLocality === cLocality ? 0.3 : 0;
  if (mWords.size === 0 && cWords.size === 0 && addrBonus === 0) return 0.3;
  const shared = [...mWords].filter(w => cWords.has(w)).length;
  const total = new Set([...mWords, ...cWords]).size;
  return Math.min(1, (total > 0 ? shared / total : 0) + addrBonus + localityBonus);
}

/** Significant words from a place string, with country-name canonicalization. */
function placeWords(place: string | undefined): Set<string> {
  if (!place) return new Set();
  return new Set(
    foldToken(place)
      .split(/[\s,()\-\/\.]+/)
      .map(w => canonicalPlaceToken(w))
      .filter(w => w.length >= 3),
  );
}

/** The most specific (first) component of a comma-separated place string, canonicalized for comparison. */
function firstPlaceComponent(place: string | undefined): string | undefined {
  if (!place) return undefined;
  const first = place.split(",")[0];
  const canon = canonicalPlaceToken(first);
  return canon || undefined;
}

/** True when `addr` (normalized) appears as a substring inside `place` (normalized). */
function placeContainsAddr(place: string | undefined, addr: string): boolean {
  const norm = foldToken(addr).replace(/\s+/g, "");
  if (norm.length < 5) return false;
  return foldToken(place ?? "").replace(/\s+/g, "").includes(norm);
}


/**
 * Compute the effective address for comparison when one side's address may be
 * embedded inside a packed PLAC (no separate ADDR field). Only extracts when
 * the other side has an ADDR, so we don't add addr rows where neither side has
 * address data.
 *
 * Priority:
 *  1. Own ADDR if present — use it directly.
 *  2. Exact substring match: the other side's ADDR appears verbatim in our PLAC
 *     → return the other addr so the row shows "=".
 *  3. Structural extraction: decompose our packed PLAC; use the street component
 *     (or locality + houseNumber) as the effective addr so a conflict is visible.
 */
function extractEffectiveAddr(
  ownAddr: string | undefined,
  ownPlace: string | undefined,
  otherAddr: string | undefined,
): string | undefined {
  if (ownAddr) return ownAddr;
  if (!ownPlace) return undefined;
  // Structural extraction: decompose the packed PLAC and reassemble
  // the address component (street/house + facility parenthetical).
  // Runs even when the other side has no ADDR, so packed PLACs always
  // surface their embedded address as a separate row.
  const dec = decomposePlace(ownPlace);
  let extracted = dec.street
    ?? (dec.houseNumber ? `${dec.locality ?? ""} ${dec.houseNumber}`.trim() : undefined);
  if (extracted && dec.facility) extracted += ` (${dec.facility})`;
  if (extracted) return extracted;
  // Fallback: exact substring match shows the other addr verbatim (→ "=").
  if (otherAddr && placeContainsAddr(ownPlace, otherAddr)) return otherAddr;
  return undefined;
}

/** A date row's hover when the date carries GEDCOM 7 wording (`PHRASE`): the
 *  value with the wording beside it. */
function phraseTitle(d: GedDate | undefined): string | undefined {
  return d?.phrase ? dateText(d) : undefined;
}

/** A name's translations, one per line with its language, ordered. */
function nameTranslationsText(name: PersonName | undefined): string | undefined {
  if (!name?.translations?.length) return undefined;
  return name.translations.map((tr) => translationLine(tr.full, tr.lang)).sort().join("\n");
}

/** A record's external identifiers, one per line — the id and the system that
 *  gave it — ordered, so the same ids in another file order read as agreement. */
function exidsText(list: ExternalId[] | undefined): string | undefined {
  if (!list?.length) return undefined;
  return list
    .map((x) => (x.type ? `${x.id} (${exidTypeLabel(x.type)})` : x.id))
    .sort()
    .join("\n");
}

/** A record's "did not happen" statements, one per line: the event's name, and
 *  the period when the statement is limited to one. Ordered by tag, so the
 *  same statements in a different file order read as agreement. */
function noEventsText(t: Translate, list: NegativeAssertion[] | undefined): string | undefined {
  if (!list?.length) return undefined;
  return [...list]
    .sort((a, b) => a.tag.localeCompare(b.tag))
    .map((a) => {
      const name = eventDisplayLabel(a.tag, t, EVENT_LABELS[a.tag]);
      return a.date?.raw ? `${name} (${a.date.raw})` : name;
    })
    .join("\n");
}

function sexText(t: Translate, sex: string | undefined): string {
  if (sex === "M") return t("sex.M");
  if (sex === "F") return t("sex.F");
  if (sex === "X") return t("sex.X");
  return "";
}
