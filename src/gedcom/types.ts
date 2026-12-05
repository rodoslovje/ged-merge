/**
 * Core GEDCOM types.
 *
 * Two layers:
 *  1. The raw line tree (`GedNode`) — a faithful, lossless representation of the
 *     parsed file. Every line becomes a node; nothing is dropped. This is what
 *     we serialize back out so unmodified records round-trip byte-for-(near)byte.
 *  2. The typed domain model (`Individual`, `Family`, …) — a convenient,
 *     version-agnostic projection built on top of the raw tree for matching and
 *     UI. Domain objects keep a pointer back to their raw node.
 */

/** GEDCOM spec versions we understand. */
export type GedcomVersion = "5.5.1" | "7.0" | "unknown";

/** Declared character encoding from HEAD.CHAR (5.5.1) — 7.0 is always UTF-8. */
export type GedcomCharset =
  | "UTF-8"
  | "UNICODE" // UTF-16, per 5.5.1
  | "ANSEL"
  | "ASCII"
  | "ANSI" // non-standard but common; ambiguous, resolved by detection
  | "WINDOWS-1252" // Western European (the usual meaning of "ANSI")
  | "WINDOWS-1250" // Central European (Brother's Keeper etc. on CE locales)
  | "ISO-8859-1"
  | "ISO-8859-2"
  | "ISO-8859-15"
  | "MACINTOSH" // Mac OS Roman
  | "IBM437" // DOS "IBMPC"
  | "IBM850"; // DOS Western European

/**
 * A single parsed GEDCOM line and its children.
 *
 * A line is: `level [@xref@] tag [value]`. Continuation lines (CONT/CONC) are
 * folded into the owning node's `value` during parsing, so they do not appear
 * as separate nodes.
 */
export interface GedNode {
  level: number;
  /** Cross-reference id this line *defines*, e.g. `@I1@` on a record line. */
  xref?: string;
  /** The tag, upper-cased: every comparison in the app is made against this. */
  tag: string;
  /**
   * The tag as the file wrote it, when that was not upper-case (`_myTag`).
   * GEDCOM tags are case-insensitive, so `tag` folds them; the serializer
   * writes this spelling back while it still names the same tag, so an
   * untouched line saves as it was read.
   */
  spelling?: string;
  /** Line value, with CONT/CONC already folded in. May be an xref pointer. */
  value?: string;
  children: GedNode[];
  /**
   * Runtime-only annotation (never serialized): the line's value before a
   * load-time reshape replaced it, kept so the UI can still show the
   * original text in a tooltip. See `normalize/normalize.ts`.
   */
  reshapedFrom?: string;
  /**
   * Runtime-only marker (never serialized): set on an event node when an edit
   * or merge adds it ("new") or modifies it ("changed"), so save-time audit
   * stamping (`stampChanCrea`) writes CHAN/CREA onto exactly the events that
   * changed rather than guessing. Preserved by `cloneNode` — the merge stamps
   * a clone of the edit-marked main, and undo/redo snapshots restore the
   * marker state of their side. Consumed (and cleared) during stamping.
   */
  auditStamp?: "new" | "changed";
  /**
   * Runtime-only marker (never serialized): set on an `ASSO` node the merge
   * copied out of the compare file, whose pointer is still in the compare
   * file's xref namespace. `remapMergedAssociations` resolves each one to the
   * main-side record the merge gave that person and clears the marker; the
   * ones that resolve to nothing are dropped, since a pointer left behind
   * would dangle — or, worse, land on an unrelated main record that happens to
   * share the xref. Nothing may serialize while a marker is still set.
   */
  foreignPointer?: true;
  /**
   * Runtime-only marker (never serialized): the vendor line a conversion to
   * GEDCOM 7 turned into this standard structure (`_FID` → `EXID`, `_MARNM`
   * → a married `NAME`, `_UID` → `UID`) — its tag, spelling and, for a line
   * moved out of its parent, its position there and its value as written. The
   * conversion back to 5.5.1 reads it to restore the very line the file had.
   * See `normalize/migrate.ts`.
   */
  upgradedFrom?: { tag: string; spelling?: string; index?: number; value?: string };
  /**
   * A source line the parser could not interpret, kept verbatim so saving
   * never silently drops it. Such a node carries the empty tag "" (so no
   * tag-matching logic ever picks it up) and serializes back as exactly this
   * text at its original position in the stream. It has no children, except a
   * bare level line (`1 `, a MyHeritage event with its tag lost): the lines
   * below it are its own, not the previous event's.
   */
  verbatim?: string;
  /**
   * Where the source file broke this value across `CONC` continuation lines:
   * `at` holds the offsets into {@link value} at which each continuation line
   * started, and `of` is the value those offsets were measured against.
   *
   * Folding `CONC` loses the original wrap positions, so re-wrapping on save
   * rewrote every long TEXT/NOTE in the file and buried the real edits in a
   * diff of thousands of untouched lines. The serializer reproduces these
   * breaks exactly — but only while `of === value`, so the moment anything
   * rewrites the value the stale positions are ignored and it wraps afresh.
   * (`of` costs nothing: it is the same string, not a copy.)
   */
  conc?: { at: number[]; of: string };
  /**
   * The file wrote this tag with one space and nothing after it (`1 NOTE `),
   * which reads as an empty value. The serializer puts the space back while
   * the tag line still carries no text, so an untouched line saves as read.
   */
  spaced?: true;
  /**
   * A 5.5.x value the file wrote with bare at-signs (`ana@example.si`) where
   * 5.5.1 asks for `@@` — what many exporters do, and many readers expect.
   * Holds the value it describes: while `value` still equals it the line is
   * untouched, and the serializer writes its at-signs back the way they were
   * read (a leading `@` is still doubled, or it would read as a pointer). An
   * edited value follows the version's rule. Like {@link conc}, it costs
   * nothing: it is the same string.
   */
  atBare?: string;
  /**
   * The file escaped a value that reads like a pointer (`1 NOTE @@I1@` in 7.0,
   * `@@I1@@` in 5.5.x): decoded, it is the text `@I1@`, which looks exactly
   * like a link. Holds the value it describes: while `value` still equals it
   * the value is text, not a pointer — the builder reads it as a note's words
   * and the serializer escapes it again. An edited value is read afresh. Like
   * {@link atBare}, it costs nothing: it is the same string.
   */
  atText?: string;
}

/** Result of parsing raw bytes into a tree, plus detected metadata. */
export interface ParseResult {
  version: GedcomVersion;
  charset: GedcomCharset;
  /** Top-level records (level 0 nodes), including HEAD and TRLR. */
  records: GedNode[];
  /** Non-fatal issues encountered during parse/decode. */
  warnings: ParseWarning[];
  /** Original line-ending ("\n" or "\r\n"), preserved for faithful round-trip. */
  eol: string;
  /** Whether the source ended with a trailing newline. */
  finalNewline: boolean;
  /** Whether the source opened with a UTF-8 byte-order mark (re-emitted on download). */
  bom?: boolean;
}

export interface ParseWarning {
  kind:
    | "encoding"
    | "syntax"
    | "unknown-tag"
    | "version"
    | "structure"
    | "date"
    | "place";
  message: string;
  line?: number;
  /** Machine-readable tag for the warnings the UI reacts to, so it never has to
   *  match on `message`. `undecodable`: bytes the decoder replaced with `�`,
   *  which no save can bring back. */
  code?: "undecodable";
}

// ---------------------------------------------------------------------------
// Typed domain model
// ---------------------------------------------------------------------------

/** `X` is GEDCOM 7's "neither only male nor only female" (see `gedcom/sex.ts`). */
export type Sex = "M" | "F" | "U" | "X";

/** A structured personal name parsed from a NAME line. */
export interface PersonName {
  /** Full reconstructed name for display. */
  full: string;
  given?: string;
  surname?: string;
  prefix?: string;
  suffix?: string;
  nickname?: string;
  /** `2 TYPE` value (e.g. "married", "maiden", "aka", "nick") for non-primary names. */
  type?: string;
  /** GEDCOM 7 `TYPE`.`PHRASE`: the type in the file's own words ("Klostername"
   *  under `TYPE OTHER`), shown in place of the coded type. */
  typePhrase?: string;
  /** Married surname carried inline on the primary name as a `2 _MARNM` sub-tag
   * (the alternative to a separate `1 NAME` + `2 TYPE married` record). */
  married?: string;
  /** The name in other languages or scripts (`TRAN`, or 5.5.1 `ROMN`/`FONE`) —
   *  see `gedcom/translation.ts`. */
  translations?: NameTranslation[];
}

/** A translation of a place or a note: its text and the language it is in. */
export interface Translation {
  value: string;
  /** BCP 47 language tag (`LANG`), or a 5.5.1 variant's `TYPE` ("romaji"). */
  lang?: string;
}

/** A name's translation, parsed into its parts like the name itself. */
export interface NameTranslation {
  full: string;
  given?: string;
  surname?: string;
  lang?: string;
}

/**
 * Field ordering of a numeric date (e.g. "DMY" = `DD.MM.YYYY`, "MDY" =
 * `MM/DD/YYYY`, "YMD" = `YYYY-MM-DD`). Used both to disambiguate numeric dates
 * when parsing and to re-render them in a target style.
 */
export type DateOrder = "DMY" | "MDY" | "YMD";

/** Date qualifier per the GEDCOM date grammar. */
export type DateQualifier =
  | "exact"
  | "about" // ABT / EST / CAL — see GedDate.approx
  | "before" // BEF
  | "after" // AFT
  | "between" // BET..AND
  | "from" // FROM
  | "to" // TO
  | "range" // FROM..TO
  | "interpreted"
  | "unknown";

/**
 * A calendar a `DATE` value can name for itself — 5.5.1 writes it as an escape
 * (`@#DJULIAN@ 14 JAN 1700`), GEDCOM 7 as a leading keyword (`JULIAN 14 JAN
 * 1700`). Values that name none are Gregorian, which is the overwhelming
 * majority and is left unmarked (see {@link GedDate.calendar}).
 */
export type GedCalendar =
  | "GREGORIAN"
  | "JULIAN"
  | "HEBREW"
  | "FRENCH_R" // French Republican; 5.5.1 spells the escape "@#DFRENCH R@"
  | "ROMAN" // 5.5.1 only, and never defined by it
  | "UNKNOWN"; // "@#DUNKNOWN@" — the file says it doesn't know

/**
 * A semantically-parsed date, kept alongside its original text so it can be
 * rendered back in the main's observed format.
 */
export interface GedDate {
  /** Original date string exactly as it appeared in the file. */
  raw: string;
  qualifier: DateQualifier;
  /**
   * The calendar the value named for itself, when it named one. Absent means
   * the value made no declaration and is read as Gregorian — nearly every date
   * in nearly every file.
   *
   * Only `JULIAN` and `GREGORIAN` also carry components: they share the
   * standard month names and count years from the same epoch, so a Julian date
   * sorts, matches and dates an event exactly as a Gregorian one does (its
   * 10–13-day offset is *not* applied — the file states a Julian date and the
   * app shows the Julian date). The others count from a different epoch
   * entirely — Tishrei 5760, Vendémiaire an I — so their components are left
   * unparsed rather than placing a person three millennia in the future; the
   * calendar is what marks such a value understood rather than broken.
   */
  calendar?: GedCalendar;
  /**
   * Primary date as components; undefined parts mean "not specified". A `year`
   * is negative when the value counts backwards from year 1 (`44 BCE` → -44),
   * which is what makes it order and subtract correctly against ordinary years.
   */
  year?: number;
  month?: number; // 1-12
  day?: number; // 1-31
  /** Second endpoint for between/range qualifiers. */
  year2?: number;
  month2?: number;
  day2?: number;
  /**
   * The raw value was a deliberate all-unknown placeholder date (e.g.
   * ".__.____" / "__.__.____"): no component is known, but it is an intentional
   * "date unknown" marker, not uninterpretable text. Lets reshaping re-render it
   * in the main's placeholder layout instead of preserving a foreign marker
   * verbatim. (Partial placeholder dates that keep a real year/month are parsed
   * into those components and don't need this flag.)
   */
  placeholder?: boolean;
  /**
   * Which standard keyword an `about` date wrote, when it was not `ABT`:
   * `CAL` (calculated from other data, e.g. an age) or `EST` (estimated from
   * another event). All three read as "about" everywhere, but they are distinct
   * in GEDCOM, so re-rendering the date writes this keyword back. Absent for
   * `ABT` and for its non-standard look-alikes (`CA`, `okoli`, `~`).
   */
  approx?: "CAL" | "EST";
  /**
   * A day the month does not have (`31 FEB 1850`, `0.3.1850`). The components
   * are kept as written, so the year still dates the person; the health check
   * reports the value. February 29 counts as possible in every fourth year, as
   * the Julian calendar has it, since most files do not say which calendar
   * they use.
   */
  impossible?: boolean;
  /**
   * The year was written with two digits and widened by a sliding window
   * (`5.3.05` → 2005). Almost never right in a family tree, where the century
   * is the part that matters, so the health check reports it.
   */
  shortYear?: boolean;
  /** GEDCOM 7 `DATE`.`PHRASE`: the date in the file's own words, shown beside
   *  (or, with an empty payload, instead of) the value. See `gedcom/phrase.ts`. */
  phrase?: string;
}

/** A decimal-degree coordinate lifted from `PLAC.MAP` (`LATI`/`LONG`). */
export interface GeoCoord {
  lat: number;
  lon: number;
}

/** A place, kept raw plus split into its comma-separated hierarchy. */
export interface GedPlace {
  raw: string;
  /** Jurisdiction parts, outermost-last as GEDCOM convention (city..country). */
  parts: string[];
  /** Coordinates from the place's `MAP` structure, when present and parseable. */
  coord?: GeoCoord;
  /**
   * Most-specific "place detail" extracted from the leading part — typically a
   * house number (Slovenian hišna številka), e.g. "23" in "Šentvid 23". Two
   * places with the same locality but different detail are different locations.
   */
  detail?: string;
  /** Pre-reshape text, when a load-time reshape changed `raw` (see `GedNode.reshapedFrom`). */
  originalRaw?: string;
  /** The place's `FORM`, naming the jurisdiction level each part stands for
   *  ("Place,Upravna Enota,Country"). Only meaningful on a `PLAC`. */
  form?: string;
  /** The place name in other languages (`TRAN`, or 5.5.1 `ROMN`/`FONE`). */
  translations?: Translation[];
}

/**
 * A source citation (`SOUR`) attached to an event, resolved from a pointer to
 * a top-level `SOUR` record (or, for simpler exporters, the citation's own
 * free-text value). See `gedcom/source.ts` for how `url`/`exact` are derived.
 */
export interface SourceCitation {
  /** The cited source's xref (e.g. "@S123@"), or the literal text for an inline citation. */
  sourceId: string;
  /** SOUR.TITL, or an "AUTH, PUBL" fallback when there is no title. */
  title?: string;
  /** SOUR.AGNC — the archive/agency that holds the source. */
  agency?: string;
  /** SOUR.FILN — an archival filing/book number. */
  filingNumber?: string;
  /** The citation's own `PAGE` sub-tag, e.g. a folio or page number. */
  page?: string;
  /** Best link we could resolve: the exact cited page, the source's only
   *  image, or (last resort) the holding repository's website. */
  url?: string;
  /** True when `url` points at the precise cited page rather than a fallback. */
  exact: boolean;
  /** The `OBJE` record xref backing `url`, when it's a specific page image
   *  rather than a repository fallback — lets an edit retarget just that
   *  page's file without touching any other citation of the same source. */
  objeXref?: string;
}

/**
 * One record-level note as an editable reference: its verbatim text plus the
 * shared `0 @N…@ NOTE` record it points to, when it's a pointer note. Unlike
 * the display-oriented `notes` (URLs stripped, markup tidied), `text` is the
 * stored text as-is, so writing it back round-trips losslessly and an edit to
 * a pointer note can be applied to the shared record instead of flattening
 * the pointer into an inline copy.
 */
export interface NoteRef {
  /** xref of the shared NOTE record this note points to; absent = inline note. */
  xref?: string;
  /** Full note text, verbatim — for a pointer note, the referenced record's text. */
  text: string;
  /** Flagged private (MacFamilyTree `PRIV`, MyHeritage `_PRIV Y`, standard
   *  `RESN privacy`/`confidential`) — excluded from publishing, and its URLs
   *  are never surfaced as links or moved into sources. */
  private?: boolean;
  /** The note in other languages (`TRAN`) — read for display, kept by edits. */
  translations?: Translation[];
}

/** A role from GEDCOM 7's `ASSO`.`ROLE` enumeration — see `gedcom/assoc.ts`. */
export type AssocRole =
  | "CHIL"
  | "CLERGY"
  | "FATH"
  | "FRIEND"
  | "GODP"
  | "HUSB"
  | "MOTH"
  | "MULTIPLE"
  | "NGHBR"
  | "OFFICIATOR"
  | "PARENT"
  | "SPOU"
  | "WIFE"
  | "WITN"
  | "OTHER";

/**
 * Someone a record names who is not its relative — a godparent, a witness, the
 * officiating priest. Read from `ASSO` in either dialect and normalized; see
 * `gedcom/assoc.ts` for the shapes and the role vocabulary.
 */
export interface Association {
  /** Pointer to the associated record, or `@VOID@` when the file names the
   *  associate without recording them as a person (GEDCOM 7 only). */
  targetId: string;
  /** A 5.5.1 `TYPE` sub-tag saying what kind of record `targetId` names. 7.0
   *  files leave it out — the pointer's own target settles it. */
  targetKind?: "INDI" | "FAM";
  /** The role, normalized onto the 7.0 enumeration. */
  role: AssocRole;
  /** The role in the file's own words: a 5.5.1 `RELA` value, or the `PHRASE`
   *  under a 7.0 `ROLE`. Display prefers it — "botra" is what the file says,
   *  and translating it back at the reader is how wording gets lost. */
  roleText?: string;
  /** For a `@VOID@` association: the associate's name, from the `ASSO`'s own
   *  `PHRASE`. */
  name?: string;
  /** A `DATE` on the association itself, where the file writes one. */
  date?: GedDate;
  /** Notes on the association itself — why these two are connected, and on a
   *  DNA match the numbers behind it. Both dialects allow them
   *  (`ASSOCIATION_STRUCTURE` carries `<<NOTE_STRUCTURE>>` in 5.5.1 and 7.0),
   *  and they read like any other record's: many per association, shared-note
   *  pointers kept, privacy flags honoured. */
  noteRefs?: NoteRef[];
  /** Back-reference to the `ASSO` node, so an edit can rewrite exactly it. */
  raw: GedNode;
}

/** A dated/placed life event (BIRT, DEAT, MARR, …). */
export interface GedEvent {
  tag: string;
  /** Direct value on the event line itself, e.g. "Farmer" in `1 OCCU Farmer`. */
  value?: string;
  /** `2 TYPE` sub-tag value — event sub-type or custom event description (e.g. "Graduation"). */
  type?: string;
  date?: GedDate;
  /** The time of day under the DATE (`3 TIME 14:30`), as written. */
  time?: string;
  /** GEDCOM 7 `SDATE` (5.5.1 `_SDATE`): a date to sort the event by, for when
   *  its own date is missing or only a phrase. Never shown as the event's
   *  date. See `gedcom/sortDate.ts`. */
  sortDate?: GedDate;
  place?: GedPlace;
  /** Street/house address (ADDR), parsed like a place so it gains a house-number detail. */
  address?: GedPlace;
  /** The address's labelled lines (`ADDR` → `ADR1`…`CTRY`), only when the
   *  ADDR carries any. `address` above is still the address as one string —
   *  the ADDR's own text, or these lines joined when it has none. */
  addressParts?: Partial<Record<"ADR1" | "ADR2" | "ADR3" | "CITY" | "STAE" | "POST" | "CTRY", string>>;
  /** The ADDR's own line text, when the ADDR also carries labelled lines — so
   *  an editor can tell the line apart from the joined `address`. */
  addressLine?: string;
  /** Contact lines beside the address (`PHON`, `EMAIL`, `FAX`) — the first of
   *  each the event carries. */
  phone?: string;
  email?: string;
  fax?: string;
  /** The age the record states at this event (`AGE`), verbatim — see
   *  `ageValue.ts` for the grammar. Evidence in its own right, unlike the age
   *  `age.ts` computes from two dates. */
  age?: string;
  /** On a family event, each spouse's stated age (`HUSB`/`WIFE` → `AGE`). */
  husbandAge?: string;
  wifeAge?: string;
  /** Agency (AGNC) that recorded or organised the event (e.g. hospital, parish). */
  agency?: string;
  /** Cause (CAUS) associated with the event, e.g. cause of death. */
  cause?: string;
  /** An LDS ordinance's temple (`TEMP`) — a temple code in 5.5.1, a code or
   *  name in 7.0. Only the ordinance tags (see `LDS_ORDINANCE_TAGS`) carry it. */
  temple?: string;
  /** An LDS ordinance's status (`STAT`: `COMPLETED`, `SUBMITTED`, …). */
  status?: string;
  /** The date that status was set (`STAT`.`DATE`), as the file writes it. */
  statusDate?: string;
  /** The family an LDS child-to-parents sealing (`SLGC`) seals the person
   *  to — its `FAMC` pointer. */
  family?: string;
  /** First inline NOTE sub-tag on this event (e.g. parish/facility from packed-place decomposition). */
  note?: string;
  /** The same note with its URLs kept in place — present only when `note`
   *  had links stripped out of it (they live in `links` for merging).
   *  Renderers that show the note verbatim (reports) prefer this. */
  noteWithLinks?: string;
  /** When the event's first NOTE sub-tag is a pointer to a shared NOTE record,
   *  that record's xref — note edits are applied to the record, keeping the
   *  pointer (and the record's sharing) intact. */
  noteXref?: string;
  /** Every note on the event as an editable reference (verbatim text + shared
   *  identity + private flag), the way a record carries {@link Individual.noteRefs}.
   *  `note` above is the first of these, projected for display. */
  noteRefs?: NoteRef[];
  /** URLs (WWW/URL/_LINK/OBJE.FILE or embedded in text) attached to this event. */
  links?: string[];
  /** The subset of `links` borne by the event's own direct link tags
   *  (WWW/URL/…) — the only ones a link edit may rewrite. The rest live in
   *  note text or shared media records: rewriting those as WWW lines would
   *  duplicate them, and "removing" them would be a no-op. */
  editableLinks?: string[];
  /** The subset of `links` resolved from the event's own direct `OBJE`
   *  children (media links). Unlike note-borne links these are removable —
   *  deleting the `OBJE` pointer/subtree really removes them — but they are
   *  not rewritable as WWW lines, so they are neither editable nor merely
   *  harvested. */
  mediaLinks?: string[];
  /** A media link's title (the `OBJE`'s `TITL`), keyed by its URL in
   *  `mediaLinks` — only for the links that carry one. */
  mediaTitles?: Record<string, string>;
  /** How many of the event's own direct `OBJE` children name a local file —
   *  the photos and scans of the event itself, which a media folder shows. */
  mediaFiles?: number;
  /** Source citations (`SOUR`) attached to this event. */
  sources?: SourceCitation[];
  /** People this event names who are not the record's relatives — the
   *  godparents at a baptism, the witnesses at a wedding. */
  associations?: Association[];
  /** The event itself is flagged private (`RESN privacy`/`confidential`,
   *  `_PRIV Y`, `PRIV` — see {@link NoteRef.private}): never published. */
  private?: boolean;
}

/**
 * A GEDCOM 7 negative assertion (`NO MARR`): the file states the event did not
 * happen, over the whole life or over its `DATE` period. See `gedcom/negative.ts`.
 */
export interface NegativeAssertion {
  /** The denied event's tag, upper-cased (`MARR`, `CHR`, …). */
  tag: string;
  /** The period the assertion covers; absent means "never". */
  date?: GedDate;
  /** The assertion's first inline note. */
  note?: string;
  /** The `NO` (or 5.5.1 `_NO`) line itself. */
  raw: GedNode;
}

/** A GEDCOM 7 external identifier: an id another system gave the record. */
export interface ExternalId {
  id: string;
  /** The `TYPE` URI naming the system; absent on a (deprecated) untyped EXID. */
  type?: string;
}

export interface Individual {
  id: string; // xref, e.g. "@I1@"
  names: PersonName[];
  sex: Sex;
  events: GedEvent[];
  /** Family ids where this person is a child (FAMC). */
  childOf: string[];
  /** Family ids where this person is a spouse/parent (FAMS). */
  spouseOf: string[];
  /** URLs attached directly to the record (not to a specific event). */
  links?: string[];
  /** The subset of `links` a link edit may rewrite — see GedEvent.editableLinks. */
  editableLinks?: string[];
  /** The subset of `links` from the record's own direct `OBJE` children — see GedEvent.mediaLinks. */
  mediaLinks?: string[];
  /** Free-text NOTE records attached directly to the individual. */
  notes?: string[];
  /** The same notes with their URLs kept in place — present only when `notes`
   *  had links stripped (they live in `links` for merging). Renderers that
   *  show notes verbatim (reports) prefer this. */
  notesWithLinks?: string[];
  /** Every record-level note as an editable reference (verbatim text + shared-record
   *  identity), including notes `notes` hides because only a URL remains after
   *  stripping. The editing UI works on these; `notes` stays display-only. */
  noteRefs?: NoteRef[];
  /** Source citations (`SOUR`) attached directly to the individual (not to a specific event). */
  sources?: SourceCitation[];
  /** Record-level unique identifiers (`_UID` vendor tag / GEDCOM 7 `UID`),
   *  verbatim. Two records carrying the same identifier are the same person
   *  (same software lineage), which matching uses as a certain pre-match. */
  uids?: string[];
  /** FamilySearch person ids (`_FID` MacFamilyTree / `_FSFTID` RootsMagic /
   *  GEDCOM 7 `EXID` with the FamilySearch type), verbatim — a second identity
   *  namespace for the same pre-match. */
  fsids?: string[];
  /** Every other GEDCOM 7 external identifier (`EXID` + `TYPE`) — see `gedcom/exid.ts`. */
  exids?: ExternalId[];
  /** Record flagged private (see {@link NoteRef.private} for the dialects). */
  private?: boolean;
  /** Associations recorded on the record itself rather than on one of its
   *  events — where every 5.5.1 file puts them, since the dialect has no
   *  event-level form. */
  associations?: Association[];
  /** Events the file states did not happen (`NO`) — see {@link NegativeAssertion}. */
  noEvents?: NegativeAssertion[];
  /** Back-reference to the raw record for lossless round-tripping. */
  raw: GedNode;
}

export interface Family {
  id: string; // xref, e.g. "@F1@"
  husband?: string; // individual xref
  wife?: string; // individual xref
  children: string[]; // individual xrefs
  events: GedEvent[]; // MARR, DIV, …
  /** URLs attached directly to the family record (not to a specific event). */
  links?: string[];
  /** The subset of `links` a link edit may rewrite — see GedEvent.editableLinks. */
  editableLinks?: string[];
  /** The subset of `links` from the record's own direct `OBJE` children — see GedEvent.mediaLinks. */
  mediaLinks?: string[];
  /** Free-text NOTE records attached directly to the family. */
  notes?: string[];
  /** The same notes with their URLs kept in place (see {@link Individual.notesWithLinks}). */
  notesWithLinks?: string[];
  /** Editable note references (see {@link Individual.noteRefs}). */
  noteRefs?: NoteRef[];
  /** Source citations (`SOUR`) attached directly to the family (not to a specific event). */
  sources?: SourceCitation[];
  /** Record flagged private (see {@link NoteRef.private} for the dialects). */
  private?: boolean;
  /** Associations on the family record itself — a 5.5.1 file records a
   *  marriage witness here, pointing the other way (`ASSO @F…@ / TYPE FAM`). */
  associations?: Association[];
  /** Events the file states did not happen to the couple (`NO MARR`). */
  noEvents?: NegativeAssertion[];
  raw: GedNode;
}

/**
 * Whether the main GEDCOM file uses CHAN/CREA audit timestamps, detected on
 * load. Drives whether `stampChanCrea` writes them into the saved output.
 */
export interface ChanCreaUsage {
  /** Any INDI or FAM record has a direct CHAN child. */
  recordChan: boolean;
  /** Any INDI or FAM record has a direct CREA child. */
  recordCrea: boolean;
  /** Any event node under an INDI/FAM has a direct CHAN child. */
  eventChan: boolean;
  /** Any event node under an INDI/FAM has a direct CREA child. */
  eventCrea: boolean;
  /**
   * Which MyHeritage `_UPD` change stamp the file writes on its INDI/FAM
   * records, if any: the `1 _UPD <timestamp>` tag, or the older event
   * spelling (`1 EVEN <timestamp>` + `2 TYPE _UPD`). `false` when the file
   * uses neither. A file that stamps its records this way has them refreshed
   * on save exactly as a CHAN file does, so its own convention stays true
   * rather than going stale on the records this app touched.
   */
  recordUpd: false | "tag" | "event";
  /**
   * The same three, detected over the *shared* records instead — sources,
   * repositories, shared notes and media objects, which the Sources and media
   * tools edit. Held apart from the INDI/FAM flags above because a file may
   * stamp its people and not its sources (or the reverse), and stamping a kind
   * of record the file never stamps would invent a convention it doesn't have.
   */
  sharedChan: boolean;
  sharedCrea: boolean;
  sharedUpd: false | "tag" | "event";
}

/** Fully-built, version-agnostic dataset ready for matching and display. */
export interface Dataset {
  version: GedcomVersion;
  charset: GedcomCharset;
  individuals: Map<string, Individual>;
  families: Map<string, Family>;
  records: GedNode[];
  warnings: ParseWarning[];
  /** Original line-ending ("\n" or "\r\n"), preserved for faithful round-trip. */
  eol: string;
  /** Whether the source ended with a trailing newline. */
  finalNewline: boolean;
  /** Whether the source opened with a UTF-8 byte-order mark (re-emitted on download). */
  bom?: boolean;
  /** Detected CHAN/CREA usage — governs whether save stamps audit timestamps. */
  chanCreaUsage: ChanCreaUsage;
  /**
   * Set on datasets imported from a source whose format doesn't reliably carry
   * birth dates (the genealogical-index matches CSV, whose family rows often
   * record only a marriage date). Matching uses it to scope the marriage-based
   * birth plausibility fallback: only a record from such a source may
   * substitute marriage-year plausibility for a missing birth date. For a
   * regular GEDCOM a missing birth date is a data gap, and the flat
   * missing-key penalty stands.
   */
  sparseBirthDates?: boolean;
  /**
   * Incoming records the matcher's duplicate consolidation folded together:
   * survivor id → every original record id it now stands for (itself first).
   * Set by `consolidateDuplicates`, so the review can say the record on the
   * right is one assembled from several.
   */
  consolidatedFrom?: Map<string, string[]>;
}
