import { preferredFsIdTag, RECORD_LINK_EXTENSION, type FsIdTag } from "../gedcom/edit/records";
import {
  addObjeToSource,
  attachSourceCitation,
  createMediaRecord,
  createSourceRecord,
  keepsFlatCoverage,
  keepsSourceTag,
  settleSourceFields,
  sourceWriteVersion,
  EVENT_CHILD_ORDER,
  EVENT_LINK_TAG,
  FAM_CHILD_ORDER,
  getMediaAndSourceCtx,
  getSourceLookup,
  INDI_CHILD_ORDER,
  insertGrouped,
  insertOrdered,
  linkPageMedia,
  markEventTouched,
  mediaTitleLine,
  memoOnContent,
  setCitationQuay,
  SOUR_TRAILING_TAGS,
  sourceCitationNodes,
  writeMediaTitle,
} from "../gedcom/edit";
import {
  buildSourceContext,
  childText,
  detectCitationPageStyle,
  findExistingSource,
  objeInfoOf,
  objeNodesFor,
  pageTextUrl,
  resolveSourceCitation,
  sourceTitle,
  type CitationPageStyle,
  type SourceContext,
  filingNumberOf,
  periodicalOf,
} from "../gedcom/source";
import { looksLikeUrl } from "../gedcom/builder";
import { firstChild } from "../gedcom/node";
import { isPointer } from "../gedcom/uri";
import { linkKey } from "../normalize/links";
import type { FormatOverrides } from "../normalize/formatOverrides";
import type { Dataset, Family, GedNode, Individual, SourceCitation } from "../gedcom/types";
import {
  applySiteSourceExtras,
  cachedBookMeta,
  detectPageMediaStyle,
  isFetchableSite,
  pageObjeTitle,
  recognizeSourceUrl,
  siteQuay,
  siteSourceTitle,
  smartCitationTarget,
  type PageMediaStyle,
  type ReshapeSite,
  type RecognizedSourceUrl,
} from "../tools/sourceReshape";

/**
 * How the main file stores a record-level link.
 *  - "WWW": a plain `WWW <url>` line (RootsMagic, Ancestry, Synium, …).
 *  - "WEBTAG": Family Historian's `_WEBTAG` block, with the URL on a `URL`
 *    sub-line (`1 _WEBTAG` / `2 URL <url>`).
 *  - "OBJE": a shared multimedia record holding the URL in `FILE`
 *    (`0 @On@ OBJE` / `1 FILE <url>`), referenced via `1 OBJE @On@`.
 */
export type LinkFormat = "WWW" | "_URL" | "WEBTAG" | "OBJE";

/**
 * Everything an incoming link needs to be written the way this file writes its
 * own — the merge's half of the Add Source dialog, which asks the same
 * questions of the same file before it writes anything.
 */
export interface LinkPlacement {
  /** How a link that stays a plain link is written. */
  linkFormat: LinkFormat;
  /** "event": the cited page's image is linked beside the citation as well as
   *  under the source record — the file's own habit (Settings → Page links). */
  pageMedia: PageMediaStyle;
  /** How a citation names its page: by number, the page's image minted under
   *  the source, or by the page's own link in `PAGE` with no image record
   *  (Settings → Cited page; the file's own habit by default, number where
   *  it has none). */
  citationPage: CitationPageStyle;
  /** Settings → GEDCOM, for the citation-placement questions the file's own
   *  habit would otherwise answer. */
  overrides?: FormatOverrides;
  /** The incoming file's own records, for what an incoming citation says
   *  beyond its `PAGE`: the page image its source keeps (which names the page
   *  when the citation does not), and the source record itself, whose title
   *  names a book the main has no source for. */
  incoming?: { records: GedNode[]; sourceCtx: SourceContext };
  /** Book URLs whose source this merge minted from the offline proposal alone,
   *  and which a lookup could still name properly. The save reads these pages
   *  before it writes, when the reader has allowed link lookups; each is listed
   *  once, in the order the merge reached them. */
  pendingLookups?: string[];
  /** The tag the main writes a FamilySearch id with (see `preferredFsIdTag`):
   *  a merged id and a new person's ids follow it, not the incoming file. */
  fsIdTag?: FsIdTag;
}

/** The link-writing questions answered once for a whole merge: how this file
 *  writes plain links, and whether it keeps a cited page's image beside the
 *  citation. `overrides` (Settings → GEDCOM) wins over the file's own habit,
 *  exactly as it does in the Add Source dialog. */
export function linkPlacementFor(main: Dataset, overrides?: FormatOverrides, compare?: Dataset): LinkPlacement {
  // Each habit is a scan of the whole file, so it is read once per state of
  // the file (see `memoOnContent`), not once per merged pair.
  const records = main.records;
  return {
    linkFormat: strictLinkFormat(memoOnContent(records, "linkFormat", () => detectLinkFormat(main)), overrides),
    pageMedia: overrides?.pageMedia ?? memoOnContent(records, "pageMedia", () => detectPageMediaStyle(records)),
    citationPage:
      overrides?.citationPage ?? memoOnContent(records, "citationPage", () => detectCitationPageStyle(records)) ?? "number",
    overrides,
    incoming: compare && {
      records: compare.records,
      sourceCtx: memoOnContent(compare.records, "sourceCtx", () => buildSourceContext(compare.records)),
    },
    pendingLookups: [],
    fsIdTag: memoOnContent(records, "fsIdTag", () => preferredFsIdTag(main, overrides), overrides?.standard ?? ""),
  };
}

/**
 * What an incoming citation, as the incoming file wrote it, says about the
 * page it cites: the page's address — in its `PAGE`, or behind the page image
 * its own source keeps — and that source record, for a book the main has no
 * source of its own for. Undefined where the citation names no page address
 * either way; the caller then copies it as it is.
 */
export function incomingCitationPage(
  citation: GedNode,
  placement: LinkPlacement,
): { url: string; source?: GedNode } | undefined {
  const value = citation.value?.trim();
  // The incoming file does not change during a merge: its source index is
  // built once with the placement, so a citation is a lookup, not a scan.
  const source = value && isPointer(value) ? placement.incoming?.sourceCtx.sourceIndex.get(value) : undefined;
  const own = pageTextUrl(childText(citation, "PAGE"));
  if (own) return { url: own, source };
  if (!placement.incoming) return undefined;
  const resolved = resolveSourceCitation(citation, placement.incoming.sourceCtx);
  return resolved?.exact && resolved.url ? { url: resolved.url, source } : undefined;
}

/**
 * The incoming file's own media record of a page, under the xref the merge
 * brings it across with — so a citation of a page the main does not keep yet
 * can link that record instead of minting a second one for the same address
 * (the incoming record follows anyway, wherever the incoming file points at
 * it). Undefined when the incoming file keeps no record of the page, or the
 * merge has not promised it an xref.
 */
export function incomingPageObje(
  url: string,
  placement: LinkPlacement,
  sourMap: ReadonlyMap<string, string>,
): string | undefined {
  const incoming = placement.incoming;
  if (!incoming) return undefined;
  const byUrl = memoOnContent(incoming.records, "objeByUrlKey", () => {
    const map = new Map<string, string>();
    for (const [xref, info] of incoming.sourceCtx.objeIndex) {
      if (!info.url) continue;
      const key = linkKey(info.url);
      if (!map.has(key)) map.set(key, xref);
    }
    return map;
  });
  const xref = byUrl.get(linkKey(url));
  return xref ? sourMap.get(xref) : undefined;
}

/**
 * Which `LinkFormat` the main file uses for its own record-level links, so
 * newly added links are written the same way. Counts `WWW` lines, `_WEBTAG`
 * blocks, and `OBJE` pointers to a media record whose `FILE` is a URL, across
 * all individuals and families (including their events), and picks whichever
 * the main already uses most; defaults to plain `WWW` lines when the main
 * has none of these (or is ambiguous).
 */
export function detectLinkFormat(main: Dataset): LinkFormat {
  const objeFiles = new Map<string, string>();
  for (const rec of main.records) {
    if (rec.tag !== "OBJE" || !rec.xref) continue;
    const file = firstChild(rec, "FILE")?.value?.trim();
    if (file) objeFiles.set(rec.xref, file);
  }

  let www = 0;
  let webtag = 0;
  let obje = 0;
  const visit = (node: GedNode): void => {
    if (node.tag === "WWW" && node.value) www++;
    else if (node.tag === "_WEBTAG") webtag++;
    else if (node.tag === "OBJE" && node.value) {
      const file = objeFiles.get(node.value.trim());
      if (file && looksLikeUrl(file)) obje++;
    }
    for (const child of node.children) visit(child);
  };
  for (const indi of main.individuals.values()) visit(indi.raw);
  for (const fam of main.families.values()) visit(fam.raw);

  const max = Math.max(www, webtag, obje);
  // No habit: the record-level link extension (neither version has WWW on a
  // record — see `recordLinkTag`).
  if (max === 0) return "_URL";
  if (obje === max) return "OBJE";
  if (webtag === max) return "WEBTAG";
  return "WWW";
}

/** What became of one incoming link the merge wrote into the main file. */
export interface PlacedLink {
  /** The URL, as the incoming file gave it. */
  url: string;
  /** The event node the link landed on — the one it arrived on, or the one its
   *  register documents. Absent when it stayed at record level. */
  event?: GedNode;
  /** The citation written for it, for the save preview's source icons. Absent
   *  when the URL stayed a plain link. */
  citation?: SourceCitation;
  /** Set when a brand-new `SOUR` record was minted to hold the link, rather
   *  than a source the main already had being cited again. */
  createdSource?: true;
}

/**
 * Write one record-level incoming link into the main record, respecting the
 * main file's own source structure instead of leaving a disconnected link.
 *
 * Three outcomes, in order of preference:
 *  1. The main already cites the book this URL belongs to (Matricula, a
 *     FamilySearch film, a Geneanet cemetery, …) ⇒ a `SOUR` citation on that
 *     source, reusing its page `OBJE` or adding one for this page.
 *  2. The URL is of a site we recognize but the main has no source for ⇒ a
 *     brand-new `SOUR` — with the title, page `OBJE` and `PLAC`/`DATE`/`REPO`
 *     extras the Add Source dialog and the Organize sources tool write — and a
 *     citation to it.
 *  3. Neither ⇒ the plain link the merge has always written, in the main's own
 *     `LinkFormat`.
 *
 * The citation goes on the event the register documents (grave → `BURI`,
 * death → `DEAT`, baptism → the file's own `BIRT`/`BAPM`) when the main file's
 * habit is to cite events and the record already carries that event —
 * including one this very merge has just brought in, since record-level links
 * are written after every other row (see `applyLinks`); otherwise it stays on
 * the record. It is never placed on an event the merge would have to invent:
 * an event appearing with no decision behind it is a change the save preview
 * cannot explain, and the Organize sources tool relocates such links later
 * with the whole file in view.
 */
export function placeRecordLink(
  record: GedNode,
  url: string,
  records: GedNode[],
  placement: LinkPlacement,
  /** Xrefs already promised to compare shared records — a minted `SOUR`/`OBJE`
   *  must not squat on one, or the promised import would be skipped and its
   *  pointers would resolve here instead. */
  reserved?: ReadonlySet<string>,
): PlacedLink {
  const recognized = recognizeSourceUrl(url);
  const source = resolveSource(records, url, recognized, placement, reserved);
  if (!source) {
    insertOrdered(record, buildLinkNode(placement.linkFormat, url, records, sourceWriteVersion(placement.overrides), reserved), childOrderOf(record));
    return { url };
  }
  const target = citationTarget(record, records, recognized, source.sourceXref, placement);
  return attach(target, url, records, source, placement);
}

/**
 * Write one incoming link that arrived attached to an event. The incoming file
 * has already said where it belongs, so this only decides *what* it becomes —
 * the same citation-over-plain-link ladder as {@link placeRecordLink}, with the
 * event's own link tag as the last resort.
 */
export function placeEventLink(
  event: GedNode,
  url: string,
  records: GedNode[],
  placement: LinkPlacement,
  reserved?: ReadonlySet<string>,
): PlacedLink {
  const source = resolveSource(records, url, recognizeSourceUrl(url), placement, reserved);
  if (!source) {
    insertOrdered(event, { level: event.level + 1, tag: EVENT_LINK_TAG, value: url, children: [] }, EVENT_CHILD_ORDER);
    markEventTouched(event, "changed");
    return { url, event };
  }
  return attach(event, url, records, source, placement);
}

/**
 * The address a citation names its page by, where it does — a file that keeps
 * `PAGE https://data.matricula-online.eu/…/03176/?pg=86` instead of the page's
 * number (the Organize sources tool's `pageUrl` shape). Nothing for a numeric
 * or prose `PAGE`.
 */
export function citationPageUrl(citation: GedNode): string | undefined {
  return pageTextUrl(childText(citation, "PAGE"));
}

/**
 * Write an incoming citation that names its page by address the way this file
 * cites that page — the same ladder {@link placeEventLink} climbs for a bare
 * link: the main's own source for the book, else one minted for a recognized
 * site, with the page's number in `PAGE`, the page image where the file keeps
 * one beside the citation, and the site's `QUAY`. The citation's own words
 * come along: the prose beside the address, its `DATA`/`NOTE`, and its `QUAY`
 * where the incoming file graded the evidence itself. Returns nothing, and
 * writes nothing, for an address nothing can be named from that the main has
 * no source for either — the caller then copies the citation as it is.
 *
 * `citation` is the incoming node already cloned for the main file (pointers
 * remapped); its children are moved, not copied, onto the written citation.
 */
export function placeCitation(
  container: GedNode,
  citation: GedNode,
  url: string,
  records: GedNode[],
  placement: LinkPlacement,
  reserved?: ReadonlySet<string>,
  /** The incoming file's own record of the book, which names a source minted
   *  for it ahead of the address's offline proposal. */
  incomingSource?: GedNode,
  /** The incoming file's media record of this page, as the merge brings it
   *  across (see {@link incomingPageObje}). */
  incomingObje?: string,
): PlacedLink | undefined {
  const source = resolveSource(records, url, recognizeSourceUrl(url), placement, reserved, incomingSource, incomingObje);
  if (!source) return undefined;
  // The page as this file writes it: a `PAGE` holding the address keeps its
  // prose with the address swapped for what the file writes; one naming the
  // page by number is kept in a file that does the same, and gives way to
  // the link in a file that cites by link.
  const pageText = childText(citation, "PAGE") ?? "";
  const ownUrl = pageTextUrl(pageText);
  const page = ownUrl
    ? carriedPageText(pageText, ownUrl, source.page) || source.page
    : placement.citationPage === "url"
      ? source.page
      : pageText || source.page;
  const onEvent = container.tag !== "INDI" && container.tag !== "FAM";
  // The same page of the same book cited on this container already — the
  // main's own citation, kept under "both" — is not cited a second time.
  const twin = sourceCitationNodes(container).find(
    (c) => c.value?.trim() === source.sourceXref && (childText(c, "PAGE") ?? "") === (page ?? ""),
  );
  if (twin) {
    return {
      url,
      event: onEvent ? container : undefined,
      citation: resolveSourceCitation(twin, getMediaAndSourceCtx(records).sourceCtx),
      createdSource: source.createdSource,
    };
  }
  const placed = attach(container, url, records, { ...source, page }, placement);
  const nodes = sourceCitationNodes(container);
  const written = nodes[nodes.length - 1];
  // Everything the citation said beyond the address goes on the written one,
  // ahead of the QUAY the site proposed; a page image the incoming file linked
  // on the citation is left behind — the page's image is written the main's
  // way above. The incoming file's own grade of the evidence wins over the
  // site's proposal.
  const carried = citation.children.filter((c) => c.tag !== "PAGE" && c.tag !== "OBJE" && c.tag !== "QUAY");
  const quay = firstChild(written, "QUAY");
  written.children.splice(quay ? written.children.indexOf(quay) : written.children.length, 0, ...carried);
  const ownQuay = childText(citation, "QUAY");
  if (ownQuay) setCitationQuay(written, ownQuay);
  return { ...placed, citation: resolveSourceCitation(written, getMediaAndSourceCtx(records).sourceCtx) };
}

/** A `PAGE` text with its address swapped for the page's number — "fol. 23,
 *  <url>" → "fol. 23, 5" — or removed where the address names no page; empty
 *  when nothing but separators remains. */
function carriedPageText(text: string, url: string, page: string | undefined): string {
  const out = text
    .replace(url, page ?? "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[\s:–—,-]+|[\s:–—,-]+$/g, "");
  return /[\p{L}\p{N}]/u.test(out) ? out : "";
}

/** The source a link is cited from, and everything written alongside that
 *  citation: which page of it (`PAGE`), that page's image, and how good the
 *  site's evidence is (`QUAY`) — the Add Source dialog's own proposals. */
interface ResolvedSource {
  sourceXref: string;
  page?: string;
  /** The top-level `OBJE` holding this page's image, once the source has one. */
  pageObje?: string;
  quay?: string;
  createdSource?: true;
}

/** The `SOUR` a link should be cited from: the one the main already has for this
 *  book, else one minted for a recognized site. Undefined ⇒ a plain link. */
function resolveSource(
  records: GedNode[],
  url: string,
  recognized: RecognizedSourceUrl | undefined,
  placement: LinkPlacement,
  reserved: ReadonlySet<string> | undefined,
  incomingSource?: GedNode,
  incomingObje?: string,
): ResolvedSource | undefined {
  const quay = recognized && siteQuay(recognized.site, url);
  // A file that cites a page by its link writes the link itself as the page
  // and keeps no image record of it.
  const byLink = placement.citationPage === "url";
  // The cached lookup makes this O(1) per link instead of a full-forest scan;
  // every record-minting helper bumps the cache version, so a source or page
  // OBJE created for one link is visible to the next link's lookup.
  const existing = findExistingSource(records, url, undefined, getSourceLookup(records));
  if (existing) {
    if (byLink) return { sourceXref: existing.sourceXref, page: url, quay };
    const pageObje =
      existing.objeXref ??
      (incomingObje && linkObjeToSource(records, existing.sourceXref, incomingObje)) ??
      addObjeToSource(records, existing.sourceXref, url, sourceWriteVersion(placement.overrides), pageTitleFor(records, existing.sourceXref, recognized), reserved)
        .xref ??
      undefined;
    return { sourceXref: existing.sourceXref, page: existing.page, pageObje, quay };
  }
  if (!recognized) return undefined;
  const source = mintSource(records, recognized, url, placement, reserved, incomingSource);
  return { ...source, page: byLink ? url : recognized.page, quay, createdSource: true };
}

/**
 * The books a merge of these incoming links would have to read: the page of
 * every recognized link the main file keeps no source for, and so would mint
 * one from — the same question {@link mintSource} answers as it writes, asked
 * early enough to be answered before the save needs it (see `queueBookPages`).
 *
 * A link the main already cites needs no page: the source is already named.
 * A citation that names its page by address counts as a link of that page,
 * since the merge writes it as one (see {@link placeCitation}).
 */
export function pendingBookLookups(
  records: GedNode[],
  from: readonly (Individual | Family)[],
): string[] {
  const books: string[] = [];
  const seen = new Set<string>();
  const lookup = getSourceLookup(records);
  const citedUrls = (sources: SourceCitation[] | undefined): string[] =>
    (sources ?? []).map((c) => pageTextUrl(c.page)).filter((u): u is string => !!u);
  const links = from.flatMap((r) => [
    ...(r.links ?? []),
    ...citedUrls(r.sources),
    ...r.events.flatMap((e) => [...(e.links ?? []), ...citedUrls(e.sources)]),
  ]);
  for (const url of links) {
    const recognized = recognizeSourceUrl(url);
    if (!recognized) continue;
    const bookUrl = recognized.bookUrl ?? url;
    if (seen.has(bookUrl)) continue;
    seen.add(bookUrl);
    if (!isFetchableSite(recognized.site, bookUrl)) continue;
    if (findExistingSource(records, url, undefined, lookup)) continue;
    books.push(bookUrl);
  }
  return books;
}

/**
 * The citation an incoming link would become, without writing anything — Edit
 * mode's preview of a confirmed match, which would otherwise show the bare
 * address and say nothing of the source it is about to join. Follows the same
 * ladder {@link placeRecordLink} writes by: the source the file already keeps
 * for this book, else the one a recognized link would mint (named from the
 * book's page where it has been read). Undefined where the link would stay a
 * plain link, which is what the preview then shows.
 */
export function previewLinkCitation(records: GedNode[], url: string): SourceCitation | undefined {
  const existing = findExistingSource(records, url, undefined, getSourceLookup(records));
  if (existing) {
    const node = topRecord(records, "SOUR", existing.sourceXref);
    return {
      sourceId: existing.sourceXref,
      title: node && sourceTitle(node),
      agency: node && childText(node, "AGNC"),
      filingNumber: node && filingNumberOf(node),
      page: existing.page,
      url,
      exact: true,
      objeXref: existing.objeXref,
    };
  }
  const recognized = recognizeSourceUrl(url);
  if (!recognized) return undefined;
  const p = recognized.proposed;
  const fetched = cachedBookMeta(recognized.site, recognized.bookUrl ?? url);
  const filingNumber = fetched?.filingNumber || p.filingNumber;
  return {
    sourceId: "",
    title: siteSourceTitle(recognized.site, fetched?.title ?? p.title, filingNumber) ?? p.title,
    agency: fetched?.agency ?? p.agency,
    filingNumber,
    page: recognized.page,
    url,
    exact: true,
  };
}

/**
 * The same preview, plus where the citation would land: the tag of the event
 * this register documents, when the merge would move the citation there (the
 * file cites events and the record — or, with `incomingEventTags`, the merge
 * itself — carries that one), and nothing when it would stay on the record.
 */
export function previewLinkPlacement(
  record: GedNode,
  url: string,
  records: GedNode[],
  opts: {
    overrides?: FormatOverrides;
    /** The file's page-image habit, resolved by the caller (it costs a scan of
     *  the whole forest, and a preview asks this of link after link). Only
     *  "event" puts the cited page's image beside the citation, so only then
     *  does the preview name one. */
    pageMedia?: PageMediaStyle;
    /** Events the incoming record brings that the main one lacks. The merge
     *  applies record-level links last, by which time such an event exists to
     *  receive the citation (see `applyLinks`) — so the review must offer the
     *  choice on that event's row, where the reader can see the burial the
     *  grave link documents, rather than on the person's own row. */
    incomingEventTags?: ReadonlySet<string>;
  } = {},
): { citation?: SourceCitation; eventTag?: string; pageImage?: string } {
  const citation = previewLinkCitation(records, url);
  if (!citation) return {};
  return {
    citation,
    eventTag: citationEventTag(record, records, recognizeSourceUrl(url)?.site, citation.title, opts.overrides, opts.incomingEventTags),
    pageImage: opts.pageMedia === "event" ? pageImageUrl(records, citation, url) : undefined,
  };
}

/**
 * The first top-level `SOUR` / `OBJE` record with this xref — `records.find`
 * answered from the cached source lookup, which every helper that adds such a
 * record refreshes through the source-cache version bump. A hit is checked
 * against the node itself and a miss falls back to the scan, so a record
 * added without a bump is still found.
 */
function topRecord(records: GedNode[], tag: "SOUR" | "OBJE", xref: string): GedNode | undefined {
  const lookup = getSourceLookup(records);
  const hit = (tag === "SOUR" ? lookup.sourceNodes : lookup.objeNodes).get(xref);
  if (hit && hit.tag === tag && hit.xref === xref) return hit;
  return records.find((r) => r.tag === tag && r.xref === xref);
}

/** The file of the page image that would be linked beside the citation: the
 *  one the source already holds for this page, else the link itself — which is
 *  what a page `OBJE` minted for it would carry. */
function pageImageUrl(records: GedNode[], citation: SourceCitation, url: string): string {
  const node = citation.objeXref ? objeNodesFor(records).get(citation.objeXref) : undefined;
  return (node && objeInfoOf(node).url) || url;
}

/**
 * Link the incoming file's record of a page under the main's source of its
 * book — the record itself arrives with the other shared records the merge
 * imports. Returns the xref, or undefined when the source is not there.
 */
function linkObjeToSource(records: GedNode[], sourceXref: string, objeXref: string): string | undefined {
  const sourceNode = topRecord(records, "SOUR", sourceXref);
  if (!sourceNode) return undefined;
  if (!sourceNode.children.some((c) => c.tag === "OBJE" && c.value?.trim() === objeXref)) {
    insertGrouped(sourceNode, { level: sourceNode.level + 1, tag: "OBJE", value: objeXref, children: [] }, SOUR_TRAILING_TAGS);
  }
  return objeXref;
}

/** The name a page image added to a source the file already has gets — the
 *  same `#40 - Krstna knjiga …` the Add Source dialog writes, built from the
 *  source's own title so the page says which book it is a page of. */
function pageTitleFor(
  records: GedNode[],
  sourceXref: string,
  recognized: RecognizedSourceUrl | undefined,
): string | undefined {
  const sourceNode = topRecord(records, "SOUR", sourceXref);
  if (!sourceNode) return undefined;
  return pageObjeTitle(recognized?.site, sourceTitle(sourceNode), recognized?.page, undefined, recognized?.collection);
}

/** Write the citation onto its container and describe it for the save preview. */
function attach(
  container: GedNode,
  url: string,
  records: GedNode[],
  source: ResolvedSource,
  placement: LinkPlacement,
): PlacedLink {
  const onEvent = container.tag !== "INDI" && container.tag !== "FAM";
  const order = onEvent ? EVENT_CHILD_ORDER : childOrderOf(container);
  attachSourceCitation(container, source.sourceXref, source.page, order, source.quay);
  // Files that keep a cited page's image beside the citation get it here too —
  // a merged citation and a hand-added one must leave the same shape behind.
  if (placement.pageMedia === "event") linkPageMedia(container, source.pageObje, order);
  if (onEvent) markEventTouched(container, "changed");
  const nodes = sourceCitationNodes(container);
  return {
    url,
    event: onEvent ? container : undefined,
    citation: resolveSourceCitation(nodes[nodes.length - 1], getMediaAndSourceCtx(records).sourceCtx),
    createdSource: source.createdSource,
  };
}

/**
 * Where a record-level citation belongs: the event this register documents,
 * when the main file cites events at all and already carries that event —
 * otherwise the record itself.
 *
 * The register's type is read off the source that will be cited, not off the
 * link: a Matricula address names its book by number, while the file's own
 * `SOUR` for it says "Krstna knjiga" and settles the question. The site is
 * consulted too, for the grave and obituary sites whose kind is inherent.
 */
function citationTarget(
  record: GedNode,
  records: GedNode[],
  recognized: RecognizedSourceUrl | undefined,
  sourceXref: string,
  placement: LinkPlacement,
): GedNode {
  const sourceNode = topRecord(records, "SOUR", sourceXref);
  const title = (sourceNode && sourceTitle(sourceNode)) || recognized?.proposed.title;
  const tag = citationEventTag(record, records, recognized?.site, title, placement.overrides);
  return (tag && firstChild(record, tag)) || record;
}

/**
 * The event tag a record-level citation of this book would move to, or nothing
 * when it stays on the record. Shared by the write and the preview so Edit
 * shows the citation where the save will actually put it.
 */
function citationEventTag(
  record: GedNode,
  records: GedNode[],
  site: ReshapeSite | undefined,
  title: string | undefined,
  overrides: FormatOverrides | undefined,
  /** Event tags the same merge is about to bring in from the incoming record,
   *  which may hold the citation even though the main record has none yet —
   *  see {@link previewLinkPlacement}. */
  incomingTags?: ReadonlySet<string>,
): string | undefined {
  const want = smartCitationTarget(records, site ?? "other", title, {
    citations: overrides?.citations ?? "auto",
    baptism: overrides?.baptism ?? "auto",
  });
  // A marriage register's citation belongs on the couple's `MARR`, which lives
  // on the family record — a record other than the one being applied, whose
  // change would never reach this record's preview card. Left at record level
  // for the Organize sources tool, which moves it with every record in view.
  if (!want || (want.onFam && record.tag !== "FAM")) return undefined;
  if (firstChild(record, want.eventTag)) return want.eventTag;
  return incomingTags?.has(want.eventTag) ? want.eventTag : undefined;
}

/**
 * Mint the `SOUR` record for a recognized link the main has nothing to cite —
 * the same title, page image and `PLAC`/`DATE`/`REPO` extras the Add Source
 * dialog and the Organize sources tool produce, so the merge leaves no cleanup
 * behind. Where the book's own page has already been read (the save's lookup
 * pass, an earlier Add Source, the Organize sources tool), what it said names
 * the source; where it has not, the link's own offline proposal does and the
 * book joins {@link LinkPlacement.pendingLookups} for the save to read.
 * Between the two, the incoming file's own record of the book: its title and
 * fields name the source better than the address does, though the book's
 * own page still wins where it has been read.
 *
 * A file that cites pages by their link gets a source with no page image:
 * the link goes in the citation's `PAGE` instead.
 */
function mintSource(
  records: GedNode[],
  recognized: RecognizedSourceUrl,
  url: string,
  placement: LinkPlacement,
  reserved: ReadonlySet<string> | undefined,
  incomingSource?: GedNode,
): { sourceXref: string; pageObje?: string } {
  const p = recognized.proposed;
  const bookUrl = recognized.bookUrl ?? url;
  const fetched = cachedBookMeta(recognized.site, bookUrl);
  if (!fetched && isFetchableSite(recognized.site, bookUrl) && !placement.pendingLookups?.includes(bookUrl)) {
    placement.pendingLookups?.push(bookUrl);
  }
  const own = (tag: string) => (incomingSource ? childText(incomingSource, tag) : undefined);
  const ownTitle = incomingSource && sourceTitle(incomingSource);
  const filingNumber = fetched?.filingNumber || (incomingSource && filingNumberOf(incomingSource)) || p.filingNumber;
  const title = fetched?.title
    ? (siteSourceTitle(recognized.site, fetched.title, filingNumber) ?? fetched.title)
    : ownTitle || (siteSourceTitle(recognized.site, p.title, filingNumber) ?? p.title);
  // Read before the record is written: its own FILN must not count as the
  // main file's habit.
  const keepFiln = keepsSourceTag(records, "FILN", placement.overrides);
  // A source's agency, place and years go flat on the record only in a file
  // that already writes them so; any other file gets the standard's forms, so
  // a minted source adds no kind of line the file did not have.
  const flat = keepsFlatCoverage(records, placement.overrides);
  const writeStandard = placement.overrides?.standard ?? (flat ? undefined : sourceWriteVersion(placement.overrides));
  const source = createSourceRecord(
    records,
    {
      title,
      author: fetched?.author ?? own("AUTH") ?? p.author,
      periodical: fetched?.periodical ?? (incomingSource && periodicalOf(incomingSource)),
      publisher: fetched?.publisher ?? own("PUBL"),
      agency: fetched?.agency ?? own("AGNC") ?? p.agency,
      filingNumber,
      url: placement.citationPage === "url" ? undefined : url,
    },
    reserved,
    flat ? placement.overrides : { ...placement.overrides, standard: writeStandard },
  );
  applySiteSourceExtras(records, source, recognized.site, bookUrl, {
    place: fetched?.place ?? p.place,
    dateRange: fetched?.dateRange ?? p.dateRange,
    collection: recognized.collection,
    collectionId: filingNumber,
  }, { standard: writeStandard, sourceCoverage: placement.overrides?.sourceCoverage ?? (flat ? undefined : "standard") });
  // The id settles on the repository link the extras may just have added.
  if (!keepFiln) settleSourceFields(source, sourceWriteVersion(placement.overrides), { PERI: true });
  const objeXref = firstChild(source, "OBJE")?.value;
  if (objeXref) {
    const objeNode = topRecord(records, "OBJE", objeXref);
    const objeTitle = pageObjeTitle(recognized.site, title, recognized.page, undefined, recognized.collection);
    if (objeNode && objeTitle && !mediaTitleLine(objeNode)) writeMediaTitle(objeNode, objeTitle);
  }
  return { sourceXref: source.xref!, pageObje: objeXref };
}

/** The canonical child order for a top-level record's own children. */
function childOrderOf(record: GedNode): string[] {
  return record.tag === "FAM" ? FAM_CHILD_ORDER : INDI_CHILD_ORDER;
}

/** A strict target format never writes `WWW` on a record, which neither
 *  version allows there, nor Family Historian's `_WEBTAG`, which the health
 *  check reports as a dialect form: the record-level link extension instead. */
function strictLinkFormat(format: LinkFormat, overrides?: FormatOverrides): LinkFormat {
  return overrides?.standard && (format === "WWW" || format === "WEBTAG") ? "_URL" : format;
}

/**
 * Build a new plain link node for `url`, shaped per `format`. For "OBJE", the
 * shared `createMediaRecord` mints the top-level record — same FORM line,
 * record grouping, xref bookkeeping and cache bump as an editor-added one —
 * and this returns a pointer to it.
 */
function buildLinkNode(
  format: LinkFormat,
  url: string,
  records: GedNode[],
  /** The version a media record is written in — the main's target's. */
  version: "5.5.1" | "7.0",
  reserved?: ReadonlySet<string>,
): GedNode {
  if (format === "WEBTAG") {
    return { level: 0, tag: "_WEBTAG", children: [{ level: 1, tag: "URL", value: url, children: [] }] };
  }
  if (format === "OBJE") {
    const obje = createMediaRecord(records, url, version, undefined, reserved);
    return { level: 0, tag: "OBJE", value: obje.xref, children: [] };
  }
  return { level: 0, tag: format === "_URL" ? RECORD_LINK_EXTENSION : "WWW", value: url, children: [] };
}
