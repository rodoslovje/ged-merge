import { useFormatOverrides } from "./TargetFormatContext";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { Dataset, GedNode } from "../gedcom/types";
import { getSourceLookup, memoOnContent, sourceCoverageShape, type EditSourceFields, type NewSourceFields } from "../gedcom/edit";
import { findExistingSource, sourceTitle, type FsSourceHint } from "../gedcom/source";
import { buildSourceSearch, searchSources, sourceWithTitle } from "../gedcom/sourceSearch";
import { parseSourceInput } from "../gedcom/citationParse";
import { inferMainProfile } from "../normalize/profile";
import { familySearchPageUrl, rewriteLinkLang } from "../normalize/links";
import { fetchedSiteRepo, makePlaceResolver, narrowFsRegister, proposedSiteRepo, recognizeSourceUrl, siteQuay, siteSourceTitle, SITE_ICON, sourceRegisterOf, splitFsRegisters, type RecognizedSourceUrl, type ReshapeMeta, type ReshapeSite } from "../tools/sourceReshape";
import { detectSourceCoverage, repoLinkWanted } from "../gedcom/source";
import { childText } from "../gedcom/node";
import { useSettings } from "./SettingsContext";
import { useDebounced } from "./tools/shared";
import { SelectMenu } from "./DropdownMenu";
import { coverageFieldsOffered, foldPeriodical, idField, periodicalOffered, useTitleTakesPeriodical } from "./source/standardFields";
import { QuayField, SourceFieldsForm, SourceGroupHead } from "./source/SourceFieldsForm";
import { useSourceLookup } from "./source/useSourceLookup";
import { trackPendingAdd } from "./source/pendingAdds";
import { SourceDialogShell } from "./source/SourceDialogShell";
import { SourceLinkRow } from "./source/SourceLinkRow";
import type { Translate } from "../locales/i18n";

/** Fields confirmed by the dialog, ready for `EditView`'s commit handler to
 * decide whether to reuse an existing `SOUR`/`OBJE` or create new ones.
 * `site`/`place`/`dateRange` are set when the URL matched one of the cleanup
 * tool's known sites — the commit side then applies the same PLAC/DATE/REPO
 * extras the Organize sources tool writes. */
export type AddSourceResult = NewSourceFields & {
  /** A source of the file the reader picked by name (the dialog's search, a
   *  title that matches, "Cite again"): the citation points at this record,
   *  and nothing but its page and quality is written. */
  sourceXref?: string;
  page?: string;
  /** How good the evidence is (`QUAY`), for the citation about to be written
   * — a recognized link proposes it, the reader confirms or clears it. */
  quay?: string;
  site?: ReshapeSite;
  place?: string;
  dateRange?: string;
  /** The Repository dropdown's explicit choice: an existing `REPO` xref, or
   * `""` for none. Always sent by the dialog, so what it showed is what the
   * save writes — the automatic site-repo fallback only serves older callers. */
  repoXref?: string;
  /** Create the recognized site's repository record and link it (the
   * dropdown's "＋ …" option). */
  repoCreateSite?: boolean;
  /** Create a new repository with this name and link it (the dropdown's
   * "New repository" option). */
  repoCreateName?: string;
  /** Call number (`CALN`) written on the source's repository link. */
  repoCaln?: string;
  /** The FamilySearch collection behind the link, when the lookup found it —
   *  names the repository the "＋ …" choice would create, and gives it the
   *  collection's own page as WWW. */
  collection?: string;
  collectionId?: string;
  /** The film's own image number, when the link's `i=` or the lookup said it —
   *  the number the page-image title may carry. Never the hand-editable Page
   *  field: a typed value could be the book's printed page instead. */
  fsImage?: string;
};

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** The confirmed fields — or, for an Add confirmed while the page lookup
   *  was still running, a promise of the fields the dialog would have shown
   *  once it answered (undefined when the file it was asked for is gone). The
   *  caller writes them to the target the dialog was opened for. */
  onAdd: (fields: AddSourceResult | Promise<AddSourceResult | undefined>) => void;
  dataset: Dataset;
  t: Translate;
  /** When given, the dialog edits an existing citation instead of adding a
   * new one: no paste-and-parse box, fields are prefilled and all editable,
   * and the footer offers Remove alongside Save/Cancel. Omit `onRemove` to
   * hide the Remove button (e.g. a source record other citations still use). */
  editing?: {
    fields: EditSourceFields;
    onSave: (fields: EditSourceFields) => void;
    onRemove?: () => void;
    /** Open the dialog again to cite the same source record once more, with
     *  a page of its own. Omit where there is no record to cite again (an
     *  inline citation) or no place to put it (Tools → Sources). */
    onCiteAgain?: () => void;
  };
  /** Standalone mode (Tools → Sources): the confirmed fields create a `SOUR`
   * record cited by nothing yet, so a URL that matches an existing source has
   * nothing to add — the match hint says so and the Add button is disabled. */
  standalone?: boolean;
  /** Text to put in the paste box when the dialog opens (a link to cite). */
  initialText?: string;
  /** A source record the dialog opens already picked ("Cite again"): only
   *  the page and the quality are asked for. */
  citeXref?: string;
}

interface FormState {
  title: string;
  author: string;
  periodical: string;
  publisher: string;
  agency: string;
  place: string;
  /** The years the source covers — offered only while editing a record. */
  dateRange: string;
  filingNumber: string;
  page: string;
  quay: string;
  url: string;
  note: string;
}

const EMPTY_FORM: FormState = {
  title: "", author: "", periodical: "", publisher: "", agency: "", place: "", dateRange: "", filingNumber: "", page: "", quay: "", url: "", note: "",
};

function extractPage(url: string): string | undefined {
  return /[?&]pg=(\d+)/i.exec(url)?.[1];
}

/** No link language known while the dialog is shut (nothing is rewritten). */
const CLOSED_LINK_LANGS = { matricula: undefined, geneanet: undefined };

/**
 * Upgrade the seeded fields with what the page lookup said — a field only
 * while it still holds the offline proposal (or is empty), so the user's own
 * edits always win. The archive's id is as good offline as fetched, and the
 * fetched title — a cemetery's name — must not drop it (same as `refetch`).
 * It lands in the field the seed picked: the call number (`idOnCaln`, which
 * the caller fills), or the filing number.
 */
function upgradeFromLookup(
  f: FormState,
  meta: ReshapeMeta,
  recognized: RecognizedSourceUrl | undefined,
  resolvePlace: (place: string | undefined) => string | undefined,
  idOnCaln: boolean,
): FormState {
  const proposal = recognized?.proposed;
  // The seed stitched the id into a Geneanet title, so that — not the bare
  // proposal — is the baseline a fetched title may replace.
  const proposedTitle = siteSourceTitle(recognized?.site, proposal?.title, proposal?.filingNumber) ?? proposal?.title;
  const upgrade = (current: string, proposed: string | undefined, value: string | undefined) =>
    value && (!current.trim() || current === proposed) ? value : current;
  const id = meta.filingNumber ?? proposal?.filingNumber;
  const title = upgrade(f.title, proposedTitle, meta.title);
  return {
    ...f,
    title: siteSourceTitle(recognized?.site, title, id || f.filingNumber) ?? title,
    author: upgrade(f.author, undefined, meta.author),
    periodical: upgrade(f.periodical, undefined, meta.periodical),
    publisher: upgrade(f.publisher, undefined, meta.publisher),
    agency: upgrade(f.agency, proposal?.agency, meta.agency),
    place: upgrade(f.place, resolvePlace(proposal?.place), resolvePlace(meta.place)),
    filingNumber: idOnCaln ? f.filingNumber : upgrade(f.filingNumber, proposal?.filingNumber, id),
    page: upgrade(f.page, recognized?.page, meta.page),
    note: upgrade(f.note, undefined, meta.note),
  };
}

/** The call number a lookup's answer fills in, when the seed put the id on
 *  the repository link (`idOnCaln`). */
function lookupCallNumber(meta: ReshapeMeta, recognized: RecognizedSourceUrl | undefined, idOnCaln: boolean): string | undefined {
  return idOnCaln ? meta.filingNumber ?? recognized?.proposed.filingNumber : undefined;
}

/** The site repository proposal once the lookup has answered: the collection
 *  and the place the records cover are what pick the country's repository.
 *  Nothing when the answer names neither. */
function fetchedRepoProposal(
  records: GedNode[],
  recognized: RecognizedSourceUrl | undefined,
  url: string | undefined,
  meta: ReshapeMeta | undefined,
) {
  if (!recognized || !url) return undefined;
  return fetchedSiteRepo(records, recognized.site, url, recognized.proposed, meta);
}

function titleOf(dataset: Dataset, sourceXref: string): string | undefined {
  const rec = dataset.records.find((r) => r.tag === "SOUR" && r.xref === sourceXref);
  return rec?.children.find((c) => c.tag === "TITL")?.value?.trim();
}

export function AddSourceDialog({ isOpen, onClose, onAdd, dataset, t, editing, standalone, initialText, citeXref }: Props) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (isOpen && initialText) setText(initialText);
  }, [isOpen, initialText]);
  // A source of the file picked by name rather than matched by a link: the
  // search list, a hand-typed title the file already has, or "Cite again".
  const [picked, setPicked] = useState<string | undefined>();
  useEffect(() => {
    if (isOpen) setPicked(citeXref);
  }, [isOpen, citeXref]);
  const [fields, setFields] = useState<FormState>(EMPTY_FORM);
  // The Repository dropdown: "" = none, a REPO xref, "@create@" for the
  // recognized site's proposed new repository, or "@new@" for a hand-named one.
  const [repoSel, setRepoSel] = useState("");
  // Name for the "@new@" repository choice.
  const [repoName, setRepoName] = useState("");
  // Call number (CALN) on the source's repository link.
  const [repoCaln, setRepoCaln] = useState("");
  const [fetched, setFetched] = useState<ReshapeMeta | undefined>();
  // One register of a book that holds several ("Births … 1892-1899 Marriages …
  // 1858-1890"), once the reader says which one this page is.
  const [register, setRegister] = useState<string | undefined>();
  // Whether the Repository dropdown holds a hand-picked choice — a later
  // lookup improves only what the dialog itself put there.
  const repoTouched = useRef(false);
  // Where the seed routed the archive's id — the repository link's call
  // number, or the source's own filing number — so the lookup answering later
  // upgrades the same field instead of filling both.
  const idOnCaln = useRef(false);
  // The page lookup in flight for the pasted link — an Add confirmed before it
  // answers waits for it, and writes what the answer would have filled in.
  const pendingLookup = useRef<{ url: string; answer: Promise<ReshapeMeta | undefined> } | undefined>(undefined);
  // What a waiting Add checks before writing: the file is still the one it
  // was asked for. Not whether the dialog is still mounted — Tools → Sources
  // unmounts it with the tool, and the Add must land all the same.
  const liveDataset = useRef(dataset);
  liveDataset.current = dataset;
  const { settings } = useSettings();
  const formatOverrides = useFormatOverrides();
  const { targetOf, lookUp, begin, fetching } = useSourceLookup(settings.allowLinkFetch);

  // Both derivations walk the whole file, and the dialog is mounted shut on
  // every Edit page — so they wait for it to open (a second each on a
  // 500k-person file, once per file).
  const mainLinkLangs = useMemo(
    () => (isOpen ? inferMainProfile(dataset).linkLangs : CLOSED_LINK_LANGS),
    [dataset, isOpen],
  );
  // Places shown in the dialog already match the file's own place format —
  // the same resolution commit applies, so what you see is what gets saved.
  const resolvePlace = useMemo(
    () => (isOpen ? makePlaceResolver(dataset.records) : (place: string | undefined) => place),
    [dataset, isOpen],
  );
  const parsed = useMemo(() => parseSourceInput(text), [text]);
  const normalizedUrl = useMemo(
    // A FamilySearch link keeps its ark, the image it was copied at and the
    // film that image belongs to: the rest is viewer state, which would make
    // one page look like two sources.
    () => (parsed.url ? familySearchPageUrl(rewriteLinkLang(parsed.url, mainLinkLangs)) : undefined),
    [parsed.url, mainLinkLangs],
  );
  // The same site recognition the Organize sources tool runs — a Matricula /
  // Geneanet / Find a Grave / … URL proposes the identical source fields here,
  // so a hand-added source leaves no work for a later cleanup pass.
  const recognized = useMemo(
    () => (normalizedUrl ? recognizeSourceUrl(normalizedUrl, text) : undefined),
    [normalizedUrl, text],
  );
  // What this FamilySearch link belongs to, beyond what its URL says: two
  // images of one film share no part of their addresses, so the film and the
  // collection — from the pasted citation, or from the lookup once it answers
  // — are what decide which source the page joins.
  const fsHint = useMemo<FsSourceHint | undefined>(
    () =>
      recognized?.site === "familysearch"
        ? {
            film: fetched?.filingNumber ?? recognized.proposed.filingNumber,
            collection: fetched?.collection ?? recognized.collection,
            image: fetched?.page ?? recognized.page,
          }
        : undefined,
    [recognized, fetched?.filingNumber, fetched?.collection, fetched?.page],
  );
  // The existing-source match runs off the version-cached lookup (rebuilt
  // only when a SOUR/OBJE actually changes) — debounced besides, so a URL
  // being typed character by character doesn't re-match on every keystroke
  // (a paste is one change and settles immediately after).
  const settledUrl = useDebounced(normalizedUrl, 250);
  const match = useMemo(
    () => (settledUrl ? findExistingSource(dataset.records, settledUrl, fsHint, getSourceLookup(dataset.records)) : undefined),
    [dataset, settledUrl, fsHint],
  );
  const repos = useMemo(
    () =>
      dataset.records
        .filter((r) => r.tag === "REPO" && r.xref)
        .map((r) => ({ xref: r.xref!, name: childText(r, "NAME")?.trim() || r.xref! }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    // The dataset object is mutated in place by session edits, so re-scan on
    // every open: a repository created by an earlier Add this session must be
    // offered by name — the proposal can pick its xref, and a value missing
    // from the list renders as the raw "@R…@".
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dataset, isOpen],
  );
  // What the automatic site-repo linking would pick for this URL: the site's
  // existing repository, or the name of the one it would create. Depends only
  // on the pasted URL (not the live form fields), so seeding the dropdown from
  // it can't clobber the user's later edits.
  const repoDefault = useMemo(
    () =>
      recognized && normalizedUrl
        ? proposedSiteRepo(
            dataset.records,
            recognized.site,
            normalizedUrl,
            recognized.proposed.agency,
            // The place and collection a pasted citation names say which
            // country's repository holds the source; a bare URL says neither.
            {
              title: recognized.collection ?? recognized.proposed.title,
              place: recognized.proposed.place,
            },
          )
        : undefined,
    [recognized, normalizedUrl, dataset],
  );
  // The same proposal once the lookup has answered: it names the collection
  // and the place the records cover, which is what picks the country's
  // repository. Deliberately separate from `repoDefault` — it must not re-seed
  // the fields the lookup just filled.
  const repoFetched = useMemo(
    () => fetchedRepoProposal(dataset.records, recognized, normalizedUrl, fetched),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recognized, normalizedUrl, dataset, fetched?.collection, fetched?.collectionId, fetched?.place],
  );
  const repoProposal = repoFetched ?? repoDefault;
  // The registers this book holds, and the metadata as the chosen one leaves
  // it — what the Add actually writes.
  const registers = useMemo(() => splitFsRegisters(fetched?.book), [fetched?.book]);
  const chosen = useMemo(
    () => (fetched && register ? narrowFsRegister(fetched, register) : fetched),
    [fetched, register],
  );
  // Whether the file's convention hangs sources off repositories — decides if
  // the create-proposal is preselected or merely offered.
  const layoutPrefersRepos = useMemo(
    () => repoLinkWanted(dataset.records, formatOverrides.sourceLayout),
    [formatOverrides.sourceLayout, dataset],
  );
  // Which shape this file states a source's coverage in — it decides where
  // the file states an archive's id.
  const coverage = useMemo(() => {
    const override = formatOverrides.sourceCoverage ?? "auto";
    return override !== "auto" ? override : detectSourceCoverage(dataset.records);
  }, [formatOverrides.sourceCoverage, dataset]);
  // Which shape the save writes the agency, place and years in — whether the
  // Place and Agency fields are the standard's own or the flat vendor ones,
  // and so whether they are marked.
  const writeCoverage = useMemo(
    () => sourceCoverageShape(dataset.records, { standard: formatOverrides.standard, sourceCoverage: formatOverrides.sourceCoverage }).coverage,
    [formatOverrides.standard, formatOverrides.sourceCoverage, dataset],
  );
  /** Whether this file states the archive's id beside the repository — then
   *  the source's own filing-number field is not the one that gets written. */
  const idOnRepo = useMemo(
    () => idField(dataset.records, coverage, repoSel !== "", formatOverrides.standard).caln,
    [dataset, coverage, repoSel, formatOverrides.standard],
  );
  // The periodical is a field of its own only where the file keeps its PERI
  // lines; elsewhere it is part of the title.
  const offerPeriodical = periodicalOffered(dataset.records, formatOverrides.standard);
  useTitleTakesPeriodical(offerPeriodical, fields.periodical, setFields);
  // The place and the years: the standard's own fields where the source states
  // its coverage in DATA › EVEN (an edited one that has the block, a new one
  // whose register is known), else only where the file writes them flat.
  const offerCoverage = coverageFieldsOffered(
    dataset.records,
    formatOverrides.standard,
    editing
      ? !!editing.fields.statesCoverage
      : writeCoverage === "standard" && sourceRegisterOf(recognized?.site, fields.title) !== "unknown",
  );
  const matchTitle = useMemo(() => (match ? titleOf(dataset, match.sourceXref) : undefined), [dataset, match]);
  // The file's sources by name, for finding one that has no link to match by
  // — a book. Built once per file state, and only where a citation is added.
  const searchable = isOpen && !editing && !standalone;
  const sourceEntries = useMemo(
    () => (searchable ? memoOnContent(dataset.records, "sourceSearch", () => buildSourceSearch(dataset.records)) : []),
    [dataset, searchable],
  );
  const pickedSource = useMemo(() => {
    const node = isOpen && picked ? getSourceLookup(dataset.records).sourceNodes.get(picked) : undefined;
    return node && { title: sourceTitle(node)?.trim() || t("source.untitled"), author: childText(node, "AUTH")?.trim() };
  }, [dataset, isOpen, picked, t]);
  const query = useDebounced(text, 150);
  const suggestions = useMemo(
    () => (picked || parsed.url ? [] : searchSources(sourceEntries, query)),
    [sourceEntries, query, picked, parsed.url],
  );
  // What the reader types into the Title field may be a source the file
  // already has. Only proposed: two registers can share a title.
  const titleMatch = useMemo(() => {
    if (picked || match || fields.url.trim()) return undefined;
    const found = sourceWithTitle(sourceEntries, fields.title, fields.author);
    return found && !suggestions.some((s) => s.xref === found.xref) ? found : undefined;
  }, [sourceEntries, suggestions, picked, match, fields.url, fields.title, fields.author]);
  const urlOnly =
    parsed.url !== undefined &&
    parsed.title === undefined && parsed.author === undefined &&
    parsed.periodical === undefined && parsed.publisher === undefined && parsed.note === undefined;

  // Re-seed the editable fields whenever the pasted text (and therefore its
  // parse) changes — but not on every render, so the user's own edits to a
  // field afterward (without touching the textarea again) aren't clobbered.
  // Skipped while editing an existing citation (no textarea to parse).
  // A new link drops the previous link's lookup answer. Only a new link: the
  // answer can name the film that makes the link match an existing source,
  // and dropping it on that match would lose the match again — the form then
  // flips between the full entry and "matches an existing source" forever.
  useEffect(() => {
    if (!editing) setFetched(undefined);
  }, [editing, normalizedUrl]);
  useEffect(() => {
    if (editing) return;
    const preselectCreate = !match && !repoDefault?.xref && Boolean(repoDefault?.createName) && layoutPrefersRepos;
    const repoPre = match ? "" : repoDefault?.xref ?? (preselectCreate ? "@create@" : "");
    // The archive's id — a Geneanet view, a Matricula book — goes in the one
    // field this file states ids in: the repository link's call number (when
    // there is a repository to hang it on), else the source's own filing
    // number. Never both (see `writesCallNumbers`).
    const proposedId = match ? undefined : recognized?.proposed.filingNumber;
    idOnCaln.current = idField(dataset.records, coverage, repoPre !== "", formatOverrides.standard).caln;
    setFields({
      // For a recognized site the composed proposal ("Katarina Abdonec - WW2 -
      // SIstory.si") beats the generic parse's bare quoted name — same title
      // the cleanup tool would write, id included: without it every grave of
      // one Geneanet cemetery proposes an identical title.
      title: match ? "" : siteSourceTitle(recognized?.site, recognized?.proposed.title, proposedId) ?? parsed.title ?? "",
      author: match ? "" : parsed.author ?? recognized?.proposed.author ?? "",
      // A recognized FamilySearch citation's details are already claimed by
      // the proposal's own fields — the generic parse's leftovers ("images,
      // FamilySearch" as periodical, the access date as publisher, the entry
      // repeated as note) say nothing the source wants.
      periodical: match || recognized?.cited ? "" : parsed.periodical ?? "",
      // When the site proposal claims the parenthesized institute as the
      // agency (SIstory), it doesn't repeat as the publisher.
      publisher: match || recognized?.cited || parsed.publisher === recognized?.proposed.agency ? "" : parsed.publisher ?? "",
      agency: match ? "" : recognized?.proposed.agency ?? "",
      place: match ? "" : resolvePlace(recognized?.proposed.place ?? parsed.place) ?? "",
      dateRange: "",
      filingNumber: idOnCaln.current ? "" : proposedId ?? "",
      page: match?.page ?? recognized?.page ?? extractPage(normalizedUrl ?? "") ?? "",
      // What kind of evidence the recognized site's page is — a register scan
      // is primary, an index or a gravestone secondary, a compiled tree
      // questionable. It describes this citation, not the source record, so a
      // link matching a source the file already keeps proposes it just the
      // same. Unrecognized links leave it for the reader to judge.
      quay: (recognized && siteQuay(recognized.site, normalizedUrl)) ?? "",
      url: normalizedUrl ?? "",
      note: match || recognized?.cited ? "" : parsed.note ?? "",
    });
    setRepoSel(repoPre);
    // The proposed record's name sits in the editable name field, so the
    // user can adjust it before anything is created.
    setRepoName(preselectCreate ? repoDefault!.createName! : "");
    setRepoCaln(idOnCaln.current ? proposedId ?? "" : "");
    setRegister(undefined);
    repoTouched.current = false;
  }, [editing, text, parsed, normalizedUrl, match, recognized, resolvePlace, repoDefault, layoutPrefersRepos, dataset, coverage, formatOverrides.standard]);

  // A collection the lookup named can point at the file's own repository for
  // it, which the URL alone could not find; and the archive it named is the
  // better name for a repository still to be created ("Nadškofijski arhiv
  // Ljubljana", not the link's "Ljubljana") — unless the user has edited it.
  useEffect(() => {
    if (!repoFetched || repoTouched.current) return;
    if (repoFetched.xref) setRepoSel(repoFetched.xref);
    else if (repoSel === "@create@" && repoFetched.createName) setRepoName(repoFetched.createName);
  }, [repoFetched, repoSel]);

  // Editing an existing citation: seed directly from its current fields.
  useEffect(() => {
    if (!editing) return;
    const f = editing.fields;
    setFields({
      title: f.title ?? "",
      author: f.author ?? "",
      periodical: f.periodical ?? "",
      publisher: f.publisher ?? "",
      agency: f.agency ?? "",
      place: f.place ?? "",
      dateRange: f.dateRange ?? "",
      filingNumber: f.filingNumber ?? "",
      page: f.page ?? "",
      quay: f.quay ?? "",
      url: f.url ?? "",
      note: f.note ?? "",
    });
    setRepoSel(f.repoXref ?? "");
    setRepoName("");
    setRepoCaln(f.repoCaln ?? "");
  }, [editing]);

  /**
   * Read the page behind the URL again and fill these fields from it — the
   * button the editor offers. A record written offline (or before the site
   * could answer) holds what the link alone said: an id for a title and
   * little else. The answer lands in the form, not in the file, so it is
   * checked before Save writes any of it; a field the lookup cannot speak to
   * keeps what it has.
   */
  async function refetch() {
    const url = fields.url.trim();
    if (!url || fetching) return;
    const asked = rewriteLinkLang(url, mainLinkLangs);
    const site = targetOf(asked);
    const meta = await lookUp(asked, { anyPage: true });
    if (!meta) return;
    setFetched(meta);
    const keep = (current: string, value: string | undefined) => value?.trim() || current;
    // The archive's id — a Geneanet view, a Matricula book — is as good
    // offline as it is after the lookup, and goes in the one field this file
    // states ids in: the repository link's call number, or the source's own
    // filing number. Never both (see `writesCallNumbers`).
    const id = meta.filingNumber ?? site?.proposed.filingNumber;
    const callNumbers = idField(dataset.records, coverage, repoSel !== "", formatOverrides.standard).caln;
    setFields((f) => {
      const filingNumber = callNumbers ? f.filingNumber : keep(f.filingNumber, id);
      // The title takes the id itself, not the field it happened to land in:
      // in a call-number file the filing number stays empty, and the graves of
      // one cemetery would go back to sharing a name.
      const named = id || f.filingNumber || repoCaln;
      return {
        ...f,
        // Named the way the tool names one: what the page calls the thing,
        // with the id that tells this cemetery's graves apart.
        title: siteSourceTitle(site?.site, keep(f.title, meta.title), named) ?? f.title,
        author: keep(f.author, meta.author),
        periodical: keep(f.periodical, meta.periodical),
        publisher: keep(f.publisher, meta.publisher),
        agency: keep(f.agency, meta.agency),
        place: keep(f.place, resolvePlace(meta.place)),
        filingNumber,
        page: keep(f.page, meta.page ?? site?.page),
        note: keep(f.note, meta.note),
      };
    });
    if (callNumbers) setRepoCaln((caln) => caln.trim() || id || fields.filingNumber);
  }

  // Best-effort metadata fetch for a bare URL with nothing else to go on.
  // Gated behind the opt-in setting — this is the one path that sends a URL off
  // the user's machine (to the public CORS relay), so it's off by default.
  // A recognized site URL goes through the cleanup tool's per-site parsers
  // (curated title, agency, place, date range) instead of the raw page title.
  useEffect(() => {
    if (editing || !settings.allowLinkFetch || !urlOnly || match || !normalizedUrl) return;
    let cancelled = false;
    const { answer, current } = begin(normalizedUrl, { anyPage: true });
    pendingLookup.current = { url: normalizedUrl, answer };
    void current.then((meta) => {
      if (pendingLookup.current?.answer === answer) pendingLookup.current = undefined;
      if (cancelled || !meta) return;
      setFetched(meta);
      setFields((f) => (f.url !== normalizedUrl ? f : upgradeFromLookup(f, meta, recognized, resolvePlace, idOnCaln.current)));
      const id = lookupCallNumber(meta, recognized, idOnCaln.current);
      if (id) setRepoCaln((caln) => (caln.trim() ? caln : id));
    });
    return () => { cancelled = true; };
  }, [editing, normalizedUrl, urlOnly, match, settings.allowLinkFetch, recognized, resolvePlace, begin]);

  if (!isOpen) return null;

  /** The repository the source hangs off, and the call number written on
   *  that link — handed to the form, which places it directly under the
   *  source's own fields: both say what the book is and where it is kept. */
  const repositoryBlock = match ? undefined : (
      <div className="add-source-details-grid">
        <label className="add-source-field">
          <span>{t("addSource.field.repo")}</span>
          <SelectMenu
            className="edit-input"
            value={repoSel}
            onChange={(v) => {
              repoTouched.current = true;
              setRepoSel(v);
              // Picking the site proposal seeds its name for editing; a
              // hand-named repository starts from a blank field.
              if (v === "@create@") setRepoName(repoProposal?.createName ?? "");
              else if (v === "@new@") setRepoName("");
            }}
            // The special choices sit outside the sorted repository
            // group: no-repo first, the create actions last.
            groups={[
              { items: [{ value: "", label: t("tools.sources.noRepo") }] },
              {
                label: t("tools.sources.dupKind.repo"),
                items: repos.map((r) => ({ value: r.xref, label: r.name })),
              },
              {
                items: [
                  ...(!editing && !repoProposal?.xref && repoProposal?.createName
                    ? [{ value: "@create@", label: t("addSource.repo.create", { name: repoProposal.createName }) }]
                    : []),
                  { value: "@new@", label: t("addSource.repo.new") },
                ],
              },
            ]}
          />
        </label>
        {/* The call number is written on this link (`REPO > CALN`), so
            it stands beside it — and only where the file states its ids
            there: the same value would otherwise be asked for twice,
            once as the source's own filing number. */}
        {idOnRepo && (
          <label className="add-source-field">
            <span>{t("addSource.field.caln")}</span>
            <input className="edit-input" value={repoCaln} onChange={(e) => setRepoCaln(e.target.value)} />
          </label>
        )}
        {/* After the call number, so the long name gets its own
            full-width row under the dropdown | call-number pair. */}
        {(repoSel === "@new@" || repoSel === "@create@") && (
          <label className="add-source-field add-source-field-wide">
            <span>{t("addSource.field.repoName")}</span>
            {/* autoFocus only for the hand-named choice: the proposal can
                be preselected by the paste itself, mid-typing. */}
            <input
              className="edit-input"
              value={repoName}
              onChange={(e) => {
                // An edited name is a hand-picked choice — the lookup
                // must not replace it with the repository it finds.
                repoTouched.current = true;
                setRepoName(e.target.value);
              }}
              autoFocus={repoSel === "@new@"}
            />
          </label>
        )}
      </div>
  );

  function reset() {
    setText("");
    setPicked(undefined);
    setFields(EMPTY_FORM);
    setRepoSel("");
    setRepoName("");
    setRepoCaln("");
    setFetched(undefined);
    setRegister(undefined);
    repoTouched.current = false;
  }

  /** Pick one register of a multi-register book (or all of it again): the
   *  title follows, and with it the event the citation lands on. */
  function pickRegister(part: string | undefined) {
    setRegister(part);
    const narrowed = fetched && part ? narrowFsRegister(fetched, part) : fetched;
    if (narrowed?.title) setFields((f) => ({ ...f, title: narrowed.title! }));
  }

  function handleClose() {
    reset();
    onClose();
  }

  function trimmedFields(fields: FormState) {
    const trim = (s: string) => s.trim() || undefined;
    const url = trim(fields.url);
    return {
      title: trim(fields.title),
      author: trim(fields.author),
      periodical: trim(fields.periodical),
      publisher: trim(fields.publisher),
      agency: trim(fields.agency),
      place: trim(fields.place),
      filingNumber: trim(fields.filingNumber),
      page: trim(fields.page),
      quay: trim(fields.quay),
      // The same normalization the paste path applies — a viewer-state URL
      // pasted straight into the field must not store what the paste box
      // would have trimmed.
      url: url && familySearchPageUrl(rewriteLinkLang(url, mainLinkLangs)),
      note: trim(fields.note),
    };
  }

  /** What an Add writes from the dialog's state: the fields, the repository
   *  choice, and the lookup's answer (`picked`: narrowed to the chosen register). */
  function addResult(
    form: FormState,
    repo: { sel: string; name: string; caln: string },
    answer: ReshapeMeta | undefined,
    picked: ReshapeMeta | undefined,
  ): AddSourceResult {
    // The film's own image number for the page-image title: what the link's
    // `i=` or the lookup said, never the Page field the user may have retyped
    // (a typed number could be the book's printed page, which the film does
    // not count). `recognized.page` can also be a pasted citation's worded
    // entry — only a plain number is the film's.
    const fsImage =
      recognized?.site === "familysearch"
        ? [recognized.page, picked?.page].find((p) => !!p && /^\d+$/.test(p))
        : undefined;
    return {
      ...trimmedFields(form),
      fsImage,
      site: recognized?.site,
      // Fetched over offline-recognized — Newspapers.com carries the issue
      // date right in the citation prose, with no fetchable page behind it.
      dateRange: picked?.dateRange ?? recognized?.proposed.dateRange,
      // The lookup's collection first; the citation's own quoted one when no
      // lookup ran — either names the repository the "＋ …" choice creates.
      collection: answer?.collection ?? recognized?.collection,
      collectionId: answer?.collectionId,
      repoXref: repo.sel === "@create@" || repo.sel === "@new@" ? undefined : repo.sel,
      repoCreateSite: repo.sel === "@create@" || undefined,
      // For the site proposal this is the (possibly edited) name of the record
      // to create — the site/collection WWW still goes under it.
      repoCreateName: repo.sel === "@new@" || repo.sel === "@create@" ? repo.name.trim() || undefined : undefined,
      repoCaln: repo.caln.trim() || undefined,
    };
  }

  function handleAdd() {
    if (pickedSource) {
      onAdd({ sourceXref: picked, page: fields.page.trim() || undefined, quay: fields.quay.trim() || undefined });
      reset();
      return;
    }
    const repo = { sel: repoSel, name: repoName, caln: repoCaln };
    const inFlight = pendingLookup.current;
    if (!inFlight || !fetching || inFlight.url !== normalizedUrl) {
      onAdd(addResult(fields, repo, fetched, chosen));
      reset();
      return;
    }
    // The page lookup is still on its way: the dialog closes now, and the Add
    // waits for the answer to write exactly what the open dialog would have
    // shown — the upgrades the lookup effect, the repository effect and the
    // periodical fold make, applied to the state as it was at the click.
    const asked = dataset;
    const url = inFlight.url;
    const site = recognized;
    const onCaln = idOnCaln.current;
    const touched = repoTouched.current;
    const form = fields;
    const answered = inFlight.answer.then((meta) => {
      if (liveDataset.current !== asked) return undefined;
      if (!meta) return addResult(form, repo, undefined, undefined);
      const upgraded = foldPeriodical(upgradeFromLookup(form, meta, site, resolvePlace, onCaln), offerPeriodical);
      const id = lookupCallNumber(meta, site, onCaln);
      const fetchedRepo = fetchedRepoProposal(asked.records, site, url, meta);
      const sel = !touched && fetchedRepo?.xref ? fetchedRepo.xref : repo.sel;
      // The archive the lookup named, for a proposed repository not yet renamed.
      const name = !touched && sel === "@create@" && fetchedRepo?.createName ? fetchedRepo.createName : repo.name;
      return addResult(upgraded, { sel, name, caln: repo.caln.trim() || !id ? repo.caln : id }, meta, meta);
    });
    onAdd(answered);
    // After `onAdd`, so the caller's write is chained first: Save, waiting on
    // this, finds the source already in the file.
    trackPendingAdd(answered);
    reset();
  }

  function handleSave() {
    if (!editing) return;
    // A picked repo (or an explicit clear, when the prefill carried a repo
    // field) is sent as-is; an untouched dropdown on a prefill without one
    // (the legacy-link promote) stays undefined so the automatic site-repo
    // behavior still applies. "@new@" sends the typed name instead — and with
    // the name still empty, the repository link is simply left as it was.
    const repoCreateName = repoSel === "@new@" ? repoName.trim() || undefined : undefined;
    const repoXref = repoSel === "@new@" ? undefined : repoSel || (editing.fields.repoXref !== undefined ? "" : undefined);
    editing.onSave({
      ...trimmedFields(fields),
      // Written as given, emptied too: an empty field clears the years.
      dateRange: fields.dateRange.trim(),
      objeXref: editing.fields.objeXref, repoXref, repoCreateName, repoCaln,
    });
    reset();
  }

  function handleRemove() {
    if (!editing?.onRemove) return;
    editing.onRemove();
    reset();
  }

  const canAdd = Boolean(pickedSource) || (Boolean(fields.url.trim() || fields.title.trim()) && !(standalone && match));

  /**
   * Confirm the dialog from the keyboard — what the Add / Save button does,
   * without tabbing the length of the form to reach it. ⌘/Ctrl+Enter works in
   * every field, including the paste box where a plain Enter is a line break;
   * a plain Enter confirms from the one-line fields, the way a form submits.
   * A menu's own Enter (the Repository dropdown) is left alone.
   */
  function onDialogKeyDown(e: ReactKeyboardEvent) {
    if (e.key !== "Enter" || e.defaultPrevented || e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return;
    const el = e.target as HTMLElement;
    if (el.tagName !== "INPUT" || (el as HTMLInputElement).type !== "text") return;
    if (editing) {
      e.preventDefault();
      handleSave();
    } else if (canAdd) {
      e.preventDefault();
      handleAdd();
    }
  }
  return (
    <SourceDialogShell
      icon="📖"
      title={t(editing ? "editSource.title" : "addSource.title")}
      t={t}
      onClose={handleClose}
      onKeyDown={onDialogKeyDown}
      onConfirm={editing ? handleSave : canAdd ? handleAdd : undefined}
      actions={
        <>
          {editing?.onRemove && (
            <button className="tree-open-btn add-source-remove" onClick={handleRemove}>{t("editSource.remove")}</button>
          )}
          {editing?.onCiteAgain && (
            <button
              className="tree-open-btn"
              title={t("editSource.citeAgainHint")}
              onClick={() => {
                const citeAgain = editing.onCiteAgain!;
                reset();
                citeAgain();
              }}
            >
              {t("editSource.citeAgain")}
            </button>
          )}
          <button className="tree-open-btn" onClick={handleClose}>{t("addSource.cancel")}</button>
          {editing ? (
            <button className="add-source-submit" onClick={handleSave}>{t("editSource.save")}</button>
          ) : (
            <button className="add-source-submit" disabled={!canAdd} onClick={handleAdd}>{t("addSource.add")}</button>
          )}
        </>
      }
    >
          {!editing && !pickedSource && (
            <label className="add-source-field">
              <span>{t("addSource.field.link")}</span>
              <textarea
                className="edit-input add-source-textarea"
                rows={3}
                autoFocus
                placeholder={t("addSource.placeholder")}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          )}
          {suggestions.length > 0 && (
            <div className="add-source-found">
              <span className="add-source-registers-label">{t("addSource.found")}</span>
              <ul className="add-source-found-list">
                {suggestions.map((s) => (
                  <li key={s.xref}>
                    <button type="button" className="add-source-found-row" onClick={() => setPicked(s.xref)}>
                      <span aria-hidden="true">📖</span>
                      <span className="add-source-found-title">{s.title}</span>
                      {s.author && <span className="add-source-found-author">{s.author}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {pickedSource && (
            <div className="add-source-chip">
              <span aria-hidden="true">📖</span>
              <span className="add-source-picked-title">
                {pickedSource.title}
                {pickedSource.author && <span className="add-source-found-author"> {pickedSource.author}</span>}
              </span>
              <span className="add-source-chip-site">{t("addSource.pickedTag")}</span>
              {!citeXref && (
                <button
                  type="button"
                  className="add-source-picked-clear"
                  title={t("addSource.pickOther")}
                  aria-label={t("addSource.pickOther")}
                  onClick={() => setPicked(undefined)}
                >
                  ×
                </button>
              )}
            </div>
          )}
          {titleMatch && (
            <div className="add-source-hint add-source-same-title">
              <span>{t("addSource.sameTitle", { title: titleMatch.title })}</span>
              <button type="button" className="add-source-register" onClick={() => setPicked(titleMatch.xref)}>
                {t("addSource.citeExisting")}
              </button>
            </div>
          )}
          {match && (
            <div className="add-source-hint">
              {standalone
                ? matchTitle
                  ? t("addSource.matchStandaloneTitled", { title: matchTitle })
                  : t("addSource.matchStandalone")
                : matchTitle
                  ? t("addSource.matchTitled", { title: matchTitle })
                  : t("addSource.match")}
            </div>
          )}
          {!match && !editing && recognized && (
            <div className={`add-source-chip${fetching ? " is-fetching" : ""}`}>
              <span className="add-source-chip-check" aria-hidden="true">{fetching ? "…" : "✓"}</span>
              <span>{t(fetching ? "addSource.fetching" : "addSource.recognized")}</span>
              <span className="add-source-chip-site">
                {SITE_ICON[recognized.site]} {t(`tools.sources.reshapeSite.${recognized.site}`)}
              </span>
            </div>
          )}
          {!match && !editing && registers.length > 1 && (
            <div className="add-source-registers">
              <span className="add-source-registers-label">{t("addSource.register")}</span>
              <button
                type="button"
                className={`add-source-register${register === undefined ? " is-on" : ""}`}
                onClick={() => pickRegister(undefined)}
              >
                {t("addSource.register.whole")}
              </button>
              {registers.map((part) => (
                <button
                  key={part}
                  type="button"
                  className={`add-source-register${register === part ? " is-on" : ""}`}
                  onClick={() => pickRegister(part)}
                >
                  {part}
                </button>
              ))}
            </div>
          )}
          {!match && !editing && recognized && !settings.allowLinkFetch && (
            <div className="add-source-hint">{t("addSource.recognizedFetchOff", { setting: t("settings.links.fetch") })}</div>
          )}
          {fetching && !recognized && <div className="add-source-hint is-fetching">{t("addSource.fetching")}</div>}
          {!match && !pickedSource && (
            <SourceFieldsForm
              values={fields}
              onChange={(key, value) => setFields((f) => ({ ...f, [key]: value }))}
              show={{
                // Page is citation-local — editing the record itself (Tools →
                // Sources) has no citation to carry it. A source's own year
                // range is the record's: offered while editing one (a new
                // source gets it from the site lookup).
                page: !(standalone && editing),
                // The quality belongs to a citation; standalone mode (Tools →
                // Sources) writes a source record with no citation to carry it.
                quay: !standalone,
                dateRange: !!editing && offerCoverage,
                place: offerCoverage,
                periodical: offerPeriodical,
              }}
              coverage={writeCoverage}
              idOnRepo={idOnRepo}
              // Tools → Sources writes a record cited by nothing: there the
              // page names the image the link opens, not an entry in a book.
              citation={!standalone}
              t={t}
              repositoryRow={repositoryBlock}
            />
          )}
          {/* A link that matches a source the file already has adds only what
              the new citation itself says — its entry and how good that
              evidence is; the source's own fields are the file's, not a
              proposal's. */}
          {(match || pickedSource) && !standalone && (
            <>
              <SourceGroupHead group="citation" t={t} />
              <div className="add-source-details-grid">
                <label className="add-source-field">
                  <span>{t("addSource.field.page")}</span>
                  <input
                    className="edit-input"
                    // A picked source leaves the page as the one thing to type.
                    autoFocus={Boolean(pickedSource)}
                    value={fields.page}
                    onChange={(e) => setFields((f) => ({ ...f, page: e.target.value }))}
                  />
                </label>
                <QuayField value={fields.quay} onChange={(v) => setFields((f) => ({ ...f, quay: v }))} t={t} />
              </div>
            </>
          )}
          {!pickedSource && <SourceGroupHead group="media" t={t} />}
          {/* Read the page again and fill these fields from it — for a record
              made before the lookup could answer, or made offline from the
              link alone. Offered while editing a record that has a link; the
              fields are the reader's to check before Save writes any of it. */}
          {!pickedSource && <SourceLinkRow
            label={t("addSource.field.url")}
            value={fields.url}
            onChange={(v) => setFields((f) => ({ ...f, url: v }))}
            onLookUp={editing && fields.url.trim() ? () => void refetch() : undefined}
            fetching={fetching}
            lookupAllowed={settings.allowLinkFetch}
            t={t}
          />}
    </SourceDialogShell>
  );
}
