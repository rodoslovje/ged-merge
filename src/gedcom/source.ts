import type { GedNode, SourceCitation } from "./types";
import type { SourceFormatProfile, SourceLayout } from "../normalize/types";
import { familySearchImageNumber, linkKey, parseFamilySearchUrl } from "../normalize/links";
import { childText, childValue, childrenByTag, firstChild, hasChild } from "./node";
import { isPointer, isWebAddress, looksLikeUrl, stripTrailingPunct, URL_RE } from "./uri";

// Re-exported: callers across the app import these from the source module.
// `childText` now lives in ./node; keep re-exporting it here for existing callers.
export { isPointer, isWebAddress, looksLikeUrl, childText };

/**
 * Resolves event-level `SOUR` citations into a displayable, linkable
 * `SourceCitation` — the source's title/agency/filing number plus, when
 * resolvable, a direct link to the cited page (or a fallback link to the
 * source's lone image or its holding repository).
 *
 * Source records vary a lot by exporter (MacFamilyTree archive scans,
 * Ancestry.com generic databases, plain book citations, or no `SOUR` record
 * at all — just inline text). Resolution is done per-citation from the
 * record's own shape rather than a single global assumption, so a single
 * file that mixes styles (as MacFamilyTree exports do) still resolves each
 * citation correctly. `inferSourceFormat` is a separate, standalone helper
 * that *reports* the file's dominant convention (shown in the load summary
 * like place/date format) — it does a full-dataset scan, so it's called only
 * once at load time, not as part of this context (which is rebuilt on every
 * edit and must stay cheap).
 */

/** Map of top-level `SOUR` record xref -> the record itself. */
export type SourceIndex = Map<string, GedNode>;

/** Map of top-level `OBJE` record xref -> its file URL, (nested) title, and any
 *  descriptive content fields (date the media depicts, place, free-text
 *  description). `file` is the raw `FILE` value (URL or bare local filename);
 *  `url` is set only when that value is a usable link. The `CHAN`/`CREA` edit
 *  timestamps are deliberately not captured — those are bookkeeping. */
export interface ObjeInfo {
  url?: string;
  file?: string;
  title?: string;
  /** A level-1 `DATE` — the date the media depicts (not an edit timestamp). */
  date?: string;
  place?: string;
  /** Free-text description, from `_DSCR` or `NOTE`. */
  description?: string;
}
export type ObjeIndex = Map<string, ObjeInfo>;

/** Map of top-level `REPO` record xref -> its name and website. */
export type RepoIndex = Map<string, { name?: string; url?: string }>;

export interface SourceContext {
  sourceIndex: SourceIndex;
  objeIndex: ObjeIndex;
  repoIndex: RepoIndex;
}

/**
 * The human-readable display name for a `SOUR` record. Exporters disagree on
 * which tag holds the title, so this mirrors the precedence used when resolving
 * event citations: `TITL`, then `PERI` (the periodical title MacFamilyTree's
 * newspaper templates use instead of `TITL`), then `ABBR` (which names the
 * actual archive/register when the others are absent), then `AUTH` + `PUBL`.
 * Returns undefined only when the record carries no descriptive text at all.
 */
export function sourceTitle(node: GedNode): string | undefined {
  const auth = childText(node, "AUTH");
  const publ = childText(node, "PUBL");
  const authPubl = [auth, publ].filter(Boolean).join(", ");
  return (
    childText(node, "TITL") ??
    periodicalOf(node) ??
    childText(node, "ABBR") ??
    (authPubl || undefined)
  );
}

/**
 * A source record's filing number and periodical title — GEDCOM 5.5-EL's
 * `FILN` and `PERI`, which neither 5.5.1 nor 7.0 has. The programs that keep
 * them write them bare; GED Merge writes the standard's forms instead (the
 * call number, the title — see `settleSourceFields`), but files saved by
 * earlier versions carry `_FILN`/`_PERI`. Both spellings read alike.
 */
export function filingNumberOf(rec: GedNode): string | undefined {
  return childText(rec, "FILN") ?? childText(rec, "_FILN");
}

/** See {@link filingNumberOf}. */
export function periodicalOf(rec: GedNode): string | undefined {
  return childText(rec, "PERI") ?? childText(rec, "_PERI");
}

/** Structural/bookkeeping child tags excluded from the descriptive tooltip. */
const TOOLTIP_SKIP_TAGS = new Set(["OBJE", "REPO", "_STE", "CHAN", "CREA"]);

/**
 * Every descriptive scalar field on a record, one `TAG: value` per line, for a
 * hover tooltip — so a record whose label falls back to its bare xref (or even
 * a named one) still surfaces all of its detail. Pointers and the given
 * bookkeeping tags (media/repo links, edit timestamps) are omitted.
 */
function descriptiveTooltip(node: GedNode): string {
  const lines: string[] = [];
  for (const c of node.children) {
    if (TOOLTIP_SKIP_TAGS.has(c.tag)) continue;
    // Standard coverage lives one level down — surface each EVEN block (and
    // DATA's own AGNC) so a spec-shaped source tooltips like a flat one.
    if (c.tag === "DATA") {
      for (const d of c.children) {
        const v = d.value?.trim();
        if (d.tag === "EVEN") {
          const detail = [v, childText(d, "DATE"), childText(d, "PLAC")].filter(Boolean).join(" · ");
          if (detail) lines.push(`EVEN: ${detail}`);
        } else if (v && !isPointer(v)) {
          lines.push(`${d.tag}: ${v}`);
        }
      }
      continue;
    }
    const v = c.value?.trim();
    if (!v || isPointer(v)) continue;
    lines.push(`${c.tag}: ${v}`);
  }
  return lines.join("\n");
}

/** Descriptive fields of a `SOUR` record, for a hover tooltip. */
export function sourceTooltip(node: GedNode): string {
  return descriptiveTooltip(node);
}

/** Descriptive fields of a `REPO` record (name, address, contact), for a hover tooltip. */
export function repoTooltip(node: GedNode): string {
  return descriptiveTooltip(node);
}

export function buildSourceIndex(records: GedNode[]): SourceIndex {
  const map: SourceIndex = new Map();
  for (const rec of records) {
    if (rec.tag === "SOUR" && rec.xref) map.set(rec.xref, rec);
  }
  return map;
}

/**
 * Cache of a records array → its xref-to-top-level-`OBJE`-node map, for O(1)
 * pointer resolution. Keyed by the array reference (stable per dataset, rebuilt
 * only when the dataset changes), so the map is built once and reused across
 * every photo lookup instead of each collector linearly scanning all records.
 */
const objeNodeCache = new WeakMap<GedNode[], Map<string, GedNode>>();

/** xref → top-level `OBJE` node for `records`, built once per array and cached. */
export function objeNodesFor(records: GedNode[]): Map<string, GedNode> {
  let index = objeNodeCache.get(records);
  if (!index) {
    index = new Map();
    for (const rec of records) {
      if (rec.tag === "OBJE" && rec.xref) index.set(rec.xref, rec);
    }
    objeNodeCache.set(records, index);
  }
  return index;
}

/** Drop the cached xref→`OBJE` map for `records`. Call after adding or removing
 * a top-level `OBJE` record in place, so the next `objeNodesFor` rebuilds it
 * (the cache is keyed on the array reference, which edits mutate in place). */
export function clearObjeNodeCache(records: GedNode[]): void {
  objeNodeCache.delete(records);
}

/**
 * The displayable content of one `OBJE` node — equally a top-level shared media
 * record or an inline event-level link. `file` is the raw `FILE` value (URL or
 * bare local filename); `url` is set only when that value is a usable link.
 * `childText` reads direct children only, so `DATE` here is the level-1 content
 * date — never a CHAN/CREA edit timestamp nested a level deeper.
 */
export function objeInfoOf(node: GedNode): ObjeInfo {
  const fileNode = firstChild(node, "FILE");
  const file = fileNode?.value?.trim();
  const url = file && looksLikeUrl(file) ? file : undefined;
  const title = childText(fileNode ?? node, "TITL") ?? childText(node, "TITL");
  // Family Historian's `_KEYS` keywords ride along with the free-text
  // description so they stay visible in the viewer. A `NOTE @N1@` pointer is
  // a shared note, not an inline description — showing it would surface the
  // raw xref.
  const inlineNote = (() => {
    const v = childText(node, "NOTE");
    return v && isPointer(v) ? undefined : v;
  })();
  const description = [childText(node, "_DSCR") ?? inlineNote, childText(node, "_KEYS")]
    .filter(Boolean)
    .join(" · ") || undefined;
  return {
    url,
    file,
    title,
    // Neither version has a date or place on a media item: the bare tags some
    // programs write, or the extensions a strict target writes (see
    // `mediaInfoTags`).
    date: childText(node, "DATE") ?? childText(node, "_DATE"),
    place: childText(node, "PLAC") ?? childText(node, "_PLACE"),
    description,
  };
}

/**
 * A GEDCOM 7 multimedia-link crop region — the rectangle of a (group) photo that
 * depicts the linking record, in source-image pixels. `top`/`left` default to 0
 * when absent; `width`/`height` are required for a meaningful region. Lives on the
 * `OBJE` *link* (the `1 OBJE @x@` child of an INDI/FAM), not the shared `OBJE`
 * record, so two people can mark different regions of the same image.
 */
export interface CropRegion {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The tag a 5.5.1 file keeps a media link's crop region under: 5.5.1 has no
 *  `CROP`, and a bare one there is a line of another version. */
export const CROP_EXTENSION = "_CROP";

/** Read the `CROP` region from an `OBJE` link node, or undefined when there's no
 *  crop or it lacks usable width/height. Integer subtags per the GEDCOM 7 spec.
 *  Falls back to MyHeritage's `_POSITION x1 y1 x2 y2` (two corner points in
 *  source-image pixels), the same region in that program's vocabulary. */
export function cropOf(linkNode: GedNode): CropRegion | undefined {
  // 7.0's `CROP`, or the `_CROP` a 5.5.1 file keeps it under — and the bare
  // `CROP` this app wrote into 5.5.1 files before it had that stand-in.
  const crop = firstChild(linkNode, "CROP") ?? firstChild(linkNode, CROP_EXTENSION);
  if (crop) {
    const num = (tag: string): number | undefined => {
      const raw = childValue(crop, tag)?.trim();
      if (!raw) return undefined;
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    };
    const width = num("WIDTH");
    const height = num("HEIGHT");
    if (!width || !height || width <= 0 || height <= 0) return undefined;
    return { top: num("TOP") ?? 0, left: num("LEFT") ?? 0, width, height };
  }
  const pos = childValue(linkNode, "_POSITION")?.trim();
  if (pos) {
    const nums = pos.split(/\s+/).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite)) {
      const [x1, y1, x2, y2] = nums;
      if (x2 > x1 && y2 > y1) return { top: y1, left: x1, width: x2 - x1, height: y2 - y1 };
    }
  }
  return undefined;
}

export function buildObjeIndex(records: GedNode[]): ObjeIndex {
  const map: ObjeIndex = new Map();
  for (const rec of records) {
    if (rec.tag !== "OBJE" || !rec.xref) continue;
    map.set(rec.xref, objeInfoOf(rec));
  }
  return map;
}

export function buildRepoIndex(records: GedNode[]): RepoIndex {
  const map: RepoIndex = new Map();
  for (const rec of records) {
    if (rec.tag !== "REPO" || !rec.xref) continue;
    map.set(rec.xref, { name: childText(rec, "NAME"), url: childText(rec, "WWW") });
  }
  return map;
}

export function buildSourceContext(records: GedNode[]): SourceContext {
  return {
    sourceIndex: buildSourceIndex(records),
    objeIndex: buildObjeIndex(records),
    repoIndex: buildRepoIndex(records),
  };
}

/**
 * Identity for de-duplicating/comparing citations across main and incoming.
 * Keyed by title+page rather than `sourceId`: a SOUR record's xref is a
 * GEDCOM pointer local to its own file (e.g. "@S5@"), so main and incoming
 * citations describing the exact same archival source never share one even
 * when every visible detail matches. The resolved title (which mirrors the
 * citation's own text for inline, pointer-less citations) is comparable
 * across files; `sourceId` is kept only as a fallback for the rare citation
 * with no title at all (an unresolved pointer).
 */
export function sourceCitationKey(c: SourceCitation): string {
  const title = (c.title ?? "").trim().toLowerCase();
  const page = (c.page ?? "").trim().toLowerCase();
  return title ? `${title}#${page}` : `id:${c.sourceId.toLowerCase()}#${page}`;
}

/** Incoming citations the main side lacks — the ones a merge would actually add. */
export function newSourceCitations(
  mainSources: SourceCitation[] | undefined,
  incomingSources: SourceCitation[] | undefined,
): SourceCitation[] {
  const have = new Set((mainSources ?? []).map(sourceCitationKey));
  return (incomingSources ?? []).filter((c) => !have.has(sourceCitationKey(c)));
}

/** A 1-2 digit run treated as a page number for comparison (drops leading zeros). */
function pageNumOf(s: string): number | undefined {
  const n = parseInt(s.trim(), 10);
  return Number.isFinite(n) ? n : undefined;
}

/** The page numbers an OBJE candidate names itself by — its URL's `?pg=42`
 *  and its title's `#042 - …` — so a citation's `PAGE` can be checked against it. */
function candidatePageNums(candidate: { url?: string; title?: string }): number[] {
  const out: number[] = [];
  const urlMatch = candidate.url ? /[?&]pg=(\d+)/i.exec(candidate.url) : null;
  const urlPage = urlMatch ? pageNumOf(urlMatch[1]) : undefined;
  if (urlPage !== undefined) out.push(urlPage);
  const titleMatch = candidate.title ? /#0*(\d+)\b/.exec(candidate.title) : null;
  const titlePage = titleMatch ? pageNumOf(titleMatch[1]) : undefined;
  if (titlePage !== undefined) out.push(titlePage);
  return out;
}

/** Whether an OBJE candidate's URL (`?pg=42`) or title (`#042 - …`) names the given page. */
export function matchesPage(candidate: { url?: string; title?: string }, page: string): boolean {
  const target = pageNumOf(page);
  if (target === undefined) return false;
  return candidatePageNums(candidate).includes(target);
}

/**
 * Resolve one event-level `SOUR` child node (`2 SOUR @ID@` + `3 PAGE …`, or a
 * plain-text `SOUR` line) into a `SourceCitation`. Returns undefined only
 * when the citation node has no value at all.
 */
export function resolveSourceCitation(citationNode: GedNode, ctx: SourceContext): SourceCitation | undefined {
  const value = citationNode.value?.trim();
  if (!value) return undefined;
  const page = childText(citationNode, "PAGE");
  // A citation naming its page by address — `PAGE https://…/?pg=86`, the
  // shape a file without page images writes — links the page itself.
  const pageUrl = pageTextUrl(page);

  if (!isPointer(value)) {
    // Inline citation: the SOUR value itself is the bibliographic text.
    return { sourceId: value, title: value, page, url: pageUrl, exact: !!pageUrl };
  }

  const sourceNode = ctx.sourceIndex.get(value);
  if (!sourceNode) return { sourceId: value, page, url: pageUrl, exact: !!pageUrl };

  const title = sourceTitle(sourceNode);
  const agency = childText(sourceNode, "AGNC");
  const filingNumber = filingNumberOf(sourceNode);

  const candidates = sourceNode.children
    .filter((c) => c.tag === "OBJE" && c.value)
    .map((c) => ({ xref: c.value!.trim(), ...ctx.objeIndex.get(c.value!.trim()) }))
    .filter((c): c is { xref: string; url?: string; title?: string } => !!c.url);

  let url: string | undefined;
  let exact = false;
  let objeXref: string | undefined;
  if (page) {
    const match = candidates.find((c) => matchesPage(c, page));
    if (match) { url = match.url; exact = true; objeXref = match.xref; }
  }
  // A book keeping a single page image stands for the page cited — unless the
  // citation names a page by number and that image is plainly another page.
  const otherPage =
    candidates.length === 1 &&
    !!page &&
    pageNumOf(page) !== undefined &&
    candidatePageNums(candidates[0]).length > 0;
  if (!url && candidates.length === 1 && !otherPage) {
    url = candidates[0].url;
    exact = true;
    objeXref = candidates[0].xref;
  }
  if (!url && pageUrl) {
    url = pageUrl;
    exact = true;
  }
  if (!url) {
    const repoXref = sourceNode.children.find((c) => c.tag === "REPO" && c.value)?.value?.trim();
    const repo = repoXref ? ctx.repoIndex.get(repoXref) : undefined;
    if (repo?.url) url = repo.url;
  }

  return { sourceId: value, title, agency, filingNumber, page, url, exact, objeXref };
}

/** What of a `SOUR` record its citations show (see {@link resolveSourceCitation}):
 *  the title, agency, filing number, page images and repository. A record
 *  edit that leaves this alone leaves every citing person's projection alone. */
export function citationShownKey(sourceNode: GedNode | null | undefined): string {
  if (!sourceNode) return "";
  return JSON.stringify([
    sourceTitle(sourceNode),
    childText(sourceNode, "AGNC"),
    filingNumberOf(sourceNode),
    sourceNode.children.filter((c) => c.tag === "OBJE" || c.tag === "REPO").map((c) => `${c.tag} ${c.value?.trim() ?? ""}`),
  ]);
}

/** The first address in a citation's `PAGE` text, if any — the page a file
 *  that keeps no page images cites by its link (`PAGE https://…/?pg=86`). */
export function pageTextUrl(page: string | undefined): string | undefined {
  const found = page?.match(URL_RE)?.[0];
  return found ? stripTrailingPunct(found) : undefined;
}

/**
 * Classify the dataset's dominant source-citation convention from its raw
 * records, for display in the load summary (like the detected place/date
 * format). See `SourceLayout` for the categories.
 */
export function inferSourceFormat(records: GedNode[]): SourceFormatProfile {
  const objeIndex = buildObjeIndex(records);
  let paginated = 0;
  let repository = 0;
  let literature = 0;
  let total = 0;
  // A file that cites pages by their link keeps the book's page links in the
  // citations rather than under the source: each such citation is one page
  // link of its book, as an `OBJE` page image would be.
  const citedLinks = new Map<string, number>();
  forEachCitationNode(records, (node) => {
    const value = node.value!.trim();
    if (isPointer(value) && pageTextUrl(childText(node, "PAGE"))) citedLinks.set(value, (citedLinks.get(value) ?? 0) + 1);
  });
  for (const rec of records) {
    if (rec.tag !== "SOUR" || !rec.xref) continue;
    total++;
    // The vote weighs actual links (URLs), not source records: a register
    // book carrying 24 page links counts 24, a single-page grave/article
    // source counts its one (only OBJE with a real resolvable URL count — a
    // locally-cached filename isn't a page link), and a repo-only source
    // counts the one link it reaches through its repository's WWW.
    const objeCount = childrenByTag(rec, "OBJE").filter((c) => c.value && objeIndex.get(c.value.trim())?.url).length;
    const pageLinks = objeCount + (citedLinks.get(rec.xref) ?? 0);
    const hasRepo = hasChild(rec, "REPO");
    const hasBiblio = hasChild(rec, ["TEXT", "AUTH", "PUBL", "PERI", "_PERI"]);
    if (pageLinks >= 1) paginated += pageLinks;
    else if (hasRepo) repository++;
    else if (hasBiblio) literature++;
  }

  let inlineCitations = 0;
  let pointerCitations = 0;
  forEachCitationValue(records, (value) => {
    if (isPointer(value)) pointerCitations++;
    else inlineCitations++;
  });

  let layout: SourceLayout;
  if (total === 0 && pointerCitations === 0 && inlineCitations === 0) layout = "unknown";
  else if (inlineCitations > pointerCitations) layout = "inline";
  else if (paginated > 0 && paginated >= repository && paginated >= literature) layout = "paginated";
  else if (repository > 0 && repository >= literature) layout = "repository";
  else if (literature > 0) layout = "literature";
  else layout = "unknown";

  return { layout };
}

/**
 * Whether the file's convention hangs sources off repository records —
 * independent of the page-link shape (most files with page-link sources ALSO
 * link each source to a REPO). Drives repository creation for new sources.
 */
export function prefersSourceRepos(records: GedNode[], exclude?: GedNode): boolean {
  const objeIndex = buildObjeIndex(records);
  let withRepo = 0;
  let without = 0;
  for (const rec of records) {
    if (rec.tag !== "SOUR" || !rec.xref || rec === exclude) continue;
    // Same link-weighted vote as inferSourceFormat: a book's many page links
    // count individually; a linkless source still counts once.
    const links = Math.max(
      1,
      childrenByTag(rec, "OBJE").filter((c) => c.value && objeIndex.get(c.value.trim())?.url).length,
    );
    if (hasChild(rec, "REPO")) withRepo += links;
    else without += links;
  }
  return withRepo > without;
}

/**
 * Whether a new source gets a repository link, given the reader's *Records*
 * choice. That choice names the dominant **record shape**, not whether
 * repositories are used — a file whose sources carry page images almost
 * always hangs them off a `REPO` as well, and the two readings are counted
 * separately (see {@link inferSourceFormat} and {@link prefersSourceRepos}).
 *
 * So "source, repository" asks for one outright, even where the file keeps
 * none yet; every other choice — pinned or auto — leaves the question to the
 * file's own REPO majority. Picking "source, page links" must never cost a
 * file the repositories it already keeps.
 */
export function repoLinkWanted(
  records: GedNode[],
  layout: SourceLayout | "auto" | undefined,
  exclude?: GedNode,
): boolean {
  return layout === "repository" || prefersSourceRepos(records, exclude);
}

/**
 * How a file's sources state what they cover: the spec's `DATA > EVEN`
 * structure (period + jurisdiction per recorded event type — PAF lineage,
 * webtrees, GEDCOM 7) or flat vendor fields (level-1 `PLAC`/`DATE`,
 * MacFamilyTree-style). Counted per source record; ties and silence read as
 * "vendor" — the shape everything wrote before this choice existed.
 */
export function detectSourceCoverage(records: GedNode[]): "vendor" | "standard" {
  let standard = 0;
  let vendor = 0;
  for (const rec of records) {
    if (rec.tag !== "SOUR" || !rec.xref) continue;
    if (childrenByTag(firstChild(rec, "DATA") ?? rec, "EVEN").length > 0 && firstChild(rec, "DATA")) standard++;
    else if (hasChild(rec, ["PLAC", "DATE"])) vendor++;
  }
  return standard > vendor ? "standard" : "vendor";
}

/** The file's own habit for baptism-book citations: whichever of BIRT/BAPM
 *  already carries more `SOUR` children (default BIRT). */
export function countBaptismTarget(records: GedNode[]): "BIRT" | "BAPM" {
  let birt = 0;
  let bapm = 0;
  for (const rec of records) {
    if (rec.tag !== "INDI") continue;
    for (const ev of rec.children) {
      if (ev.tag === "BIRT") birt += childrenByTag(ev, "SOUR").length;
      else if (ev.tag === "BAPM") bapm += childrenByTag(ev, "SOUR").length;
    }
  }
  return bapm > birt ? "BAPM" : "BIRT";
}

/**
 * Whether this file states an archive's own identifier as the repository
 * link's call number (`CALN`) — the standard's spot for it — or as the
 * source's `FILN`, which is what MacFamilyTree and its kin write and read.
 *
 * One id belongs in one place: a file carrying it in both says the same thing
 * twice, and a reader editing one of them leaves the other stale. So the file
 * decides. A `CALN` already in it settles the question outright; failing
 * that, a standard-coverage file gets the standard field (its `FILN`s are
 * folded into `CALN` by the same conversion), and a vendor-shaped one keeps
 * the field its own program understands.
 */
export function writesCallNumbers(records: GedNode[], coverage?: "vendor" | "standard"): boolean {
  for (const rec of records) {
    if (rec.tag !== "SOUR" || !rec.xref) continue;
    for (const link of childrenByTag(rec, "REPO")) if (childText(link, "CALN")) return true;
  }
  return (coverage ?? detectSourceCoverage(records)) === "standard";
}

/** Whether any source record states coverage at all — without one the
 *  coverage-shape question is moot (Settings shows no detected value). */
export function hasSourceCoverage(records: GedNode[]): boolean {
  for (const rec of records) {
    if (rec.tag !== "SOUR" || !rec.xref) continue;
    if (firstChild(rec, "DATA") || hasChild(rec, ["PLAC", "DATE"])) return true;
  }
  return false;
}

/** `linkKey`, but with any `pg=` page-number query param stripped first, so two
 * URLs that cite different pages of the same paginated archive book compare equal. */
export function bookKeyOf(url: string): string {
  const [base, query] = url.split("?");
  if (!query) return linkKey(url);
  const params = query.split("&").filter((p) => !/^pg=/i.test(p));
  return linkKey(params.length ? `${base}?${params.join("&")}` : base);
}

/** The `pg=` query param of a URL, if any (Matricula-style page number). */
export function pageParamOf(url: string): string | undefined {
  return /[?&]pg=(\d+)/i.exec(url)?.[1];
}

/** Letters and digits only, lowercased — so "FamilySearch.org - Croatia Church
 *  Books 1516-1994" and "Croatia, Church Books, 1516-1994" compare equal where
 *  it matters, whatever punctuation each side chose. */
export function looseKey(text: string | undefined): string {
  return (text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** A film/catalog number as it compares: digits only, without the leading
 *  zeros and grouping commas one citation writes and the next leaves out
 *  ("FHL microfilm 005,498,154" and "DGS 5498154" are one film). A value
 *  holding anything but digits is some other kind of id — an ark, a shelf
 *  mark — and names no film, so it never answers for one. */
function filmKey(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  if (!trimmed || !/^[\d,\s]+$/.test(trimmed)) return undefined;
  const digits = trimmed.replace(/\D/g, "").replace(/^0+/, "");
  return digits || undefined;
}

/**
 * What a FamilySearch link is known to belong to beyond what its own URL says:
 * the film and the collection a pasted citation (or a lookup) named, and which
 * image of the film this is. Two pages of one film share no part of their
 * URLs — each image has its own ark — so this, not the link, is what decides
 * which source a FamilySearch citation joins.
 */
export interface FsSourceHint {
  /** Film / Image Group (DGS) number — the book the pages belong to. */
  film?: string;
  /** Published collection title, for records that belong to no single film. */
  collection?: string;
  /** Which image of the film, as FamilySearch numbers it (from 1). */
  image?: string;
}

/** The film, collection and image a link plus its hint together name, for a
 *  FamilySearch link; undefined for every other site. The URL's own `cat=`
 *  and `i=` win over the hint: they describe *this* link, while a pasted
 *  citation may have been copied alongside a different page. */
function fsWanted(url: string, hint: FsSourceHint | undefined): FsSourceHint | undefined {
  const fs = parseFamilySearchUrl(url);
  if (!fs || fs.kind === "tree") return undefined;
  return {
    film: filmKey(fs.cat) ?? filmKey(hint?.film),
    collection: hint?.collection,
    image: familySearchImageNumber(fs.image) ?? hint?.image,
  };
}

/** The film numbers a `SOUR` record states: its filing number, and the film
 *  named by any page link it already holds. */
function sourceFilms(rec: GedNode, objeIndex: ObjeIndex): Set<string> {
  const films = new Set<string>();
  const filn = filmKey(filingNumberOf(rec));
  if (filn) films.add(filn);
  for (const child of childrenByTag(rec, "OBJE")) {
    const url = child.value ? objeIndex.get(child.value.trim())?.url : undefined;
    const cat = url ? filmKey(parseFamilySearchUrl(url)?.cat) : undefined;
    if (cat) films.add(cat);
  }
  return films;
}

/** Which image of its film a page `OBJE` holds: what its link selects, else
 *  the number the page-media title carries ("#22 - Chicago …"). */
function objeImageNumber(info: ObjeInfo | undefined): string | undefined {
  const fromUrl = info?.url ? familySearchImageNumber(parseFamilySearchUrl(info.url)?.image) : undefined;
  return fromUrl ?? /^#(\d+)\b/.exec(info?.title?.trim() ?? "")?.[1];
}

/** The page `OBJE` of `rec` that already holds this image, if any — so the
 *  same page pasted twice reuses its image record instead of adding a second. */
function fsPageObje(rec: GedNode, objeIndex: ObjeIndex, image: string | undefined): string | undefined {
  if (!image) return undefined;
  for (const child of childrenByTag(rec, "OBJE")) {
    const xref = child.value?.trim();
    if (xref && objeImageNumber(objeIndex.get(xref)) === image) return xref;
  }
  return undefined;
}

/**
 * Find a `SOUR` record already in the dataset that a new citation for `url`
 * should reuse, rather than minting a duplicate — paginated archive registers
 * (Matricula, parish books, FamilySearch films) are cited page-by-page but
 * share one `SOUR`.
 * - An existing `OBJE` whose URL matches exactly (mod language/case/slash) ⇒
 *   reuse that very `OBJE` too (no new records needed at all).
 * - A FamilySearch link whose film (or, failing that, collection) a source
 *   already states ⇒ reuse that `SOUR`; its page `OBJE` too when the file
 *   already holds this image. Matched on the resolved film/collection rather
 *   than on the link, since every image of a film has its own ark and no two
 *   of their URLs look alike.
 * - One whose URL matches only with the page stripped (same book, different
 *   page) ⇒ reuse the `SOUR`, but the caller must add a new `OBJE` for this page.
 * - No match ⇒ undefined; caller creates a brand-new `SOUR`+`OBJE`.
 */
export function findExistingSource(
  records: GedNode[],
  url: string,
  hint?: FsSourceHint,
  /** A prebuilt {@link buildSourceLookup} for hot loops (the merge resolves
   *  one incoming link after another) — without it, each call scans every
   *  record. Pass a *current* one: any SOUR/OBJE creation stales it. */
  lookup?: SourceLookup,
): { sourceXref: string; objeXref?: string; page?: string } | undefined {
  const lk = lookup ?? buildSourceLookup(records);
  const fs = fsWanted(url, hint);
  const page = pageParamOf(url) ?? fs?.image;

  // The ark names the image itself, and the link key already folds away the
  // `i=` the viewer counts it by — so one key is one page, however the two
  // links were navigated to.
  const exact = lk.byLinkKey.get(linkKey(url));
  if (exact) return { sourceXref: exact.sourceXref, objeXref: exact.objeXref, page };
  // A film is the book itself; a collection spans many films, so it only
  // answers for a link that names no film of its own.
  const filmMatch = fs?.film ? lk.byFilm.get(fs.film) : undefined;
  const collectionMatch = fs?.collection ? lk.byLooseTitle.get(looseKey(fs.collection)) : undefined;
  const fsMatch = filmMatch ?? (fs?.film ? undefined : collectionMatch);
  if (fsMatch) {
    return { sourceXref: fsMatch.xref!, objeXref: fsPageObje(fsMatch, lk.objeIndex, fs?.image), page };
  }
  const bookMatch = lk.byBookKey.get(bookKeyOf(url));
  return bookMatch ? { sourceXref: bookMatch, page } : undefined;
}

/** Everything {@link findExistingSource} matches against, indexed in one pass
 *  over the records — page URLs, book keys, FamilySearch films and collection
 *  titles, first record in file order winning each slot (the same answer the
 *  old per-call scan gave). Build once per (records, source-cache version):
 *  `getSourceLookup` in `edit/cache` does exactly that. */
export interface SourceLookup {
  /** A page's link → the source holding it, and the page's image record where
   *  the source keeps one (a page cited by its link alone has none). */
  byLinkKey: Map<string, { sourceXref: string; objeXref?: string }>;
  byBookKey: Map<string, string>;
  byFilm: Map<string, GedNode>;
  byLooseTitle: Map<string, GedNode>;
  objeIndex: ObjeIndex;
  /** xref → the first top-level `SOUR` / `OBJE` record carrying it — what a
   *  `records.find` by tag and xref answers, without the scan. */
  sourceNodes: Map<string, GedNode>;
  objeNodes: Map<string, GedNode>;
}

export function buildSourceLookup(records: GedNode[]): SourceLookup {
  const objeIndex = buildObjeIndex(records);
  const byLinkKey = new Map<string, { sourceXref: string; objeXref?: string }>();
  const byBookKey = new Map<string, string>();
  const byFilm = new Map<string, GedNode>();
  const byLooseTitle = new Map<string, GedNode>();
  const sourceNodes = new Map<string, GedNode>();
  const objeNodes = new Map<string, GedNode>();
  for (const rec of records) {
    if (rec.tag === "OBJE" && rec.xref && !objeNodes.has(rec.xref)) objeNodes.set(rec.xref, rec);
    if (rec.tag !== "SOUR" || !rec.xref) continue;
    if (!sourceNodes.has(rec.xref)) sourceNodes.set(rec.xref, rec);
    for (const child of rec.children) {
      if (child.tag !== "OBJE" || !child.value) continue;
      const objeXref = child.value.trim();
      const objeUrl = objeIndex.get(objeXref)?.url;
      if (!objeUrl) continue;
      const key = linkKey(objeUrl);
      if (!byLinkKey.has(key)) byLinkKey.set(key, { sourceXref: rec.xref, objeXref });
      const bookKey = bookKeyOf(objeUrl);
      if (!byBookKey.has(bookKey)) byBookKey.set(bookKey, rec.xref);
    }
    for (const film of sourceFilms(rec, objeIndex)) {
      if (!byFilm.has(film)) byFilm.set(film, rec);
    }
    const titleKey = looseKey(childText(rec, "TITL"));
    if (!byLooseTitle.has(titleKey)) byLooseTitle.set(titleKey, rec);
  }
  // A file that cites pages by their link (`3 PAGE https://…/?pg=56`) names
  // its books nowhere else: the citations are where the book's address lives.
  forEachCitationNode(records, (node) => {
    const value = node.value!.trim();
    if (!isPointer(value)) return;
    const url = pageTextUrl(childText(node, "PAGE"));
    if (!url) return;
    const key = linkKey(url);
    if (!byLinkKey.has(key)) byLinkKey.set(key, { sourceXref: value });
    const bookKey = bookKeyOf(url);
    if (!byBookKey.has(bookKey)) byBookKey.set(bookKey, value);
  });
  return { byLinkKey, byBookKey, byFilm, byLooseTitle, objeIndex, sourceNodes, objeNodes };
}

/** Tags that point to another top-level record rather than describing this
 * one's own content — their pointer values are file-local `@..@` numbering,
 * never identity. The `REPO` link is half-relational: the pointer is skipped
 * but its own children are content (see `sourceContentKey`). */
const SOURCE_RELATIONAL_TAGS = new Set(["OBJE", "REPO"]);

/** Bookkeeping that records when a program last touched the record, not what
 * the record describes: two exports of the same parish register routinely
 * differ only in their `CHAN` stamps — and the app itself re-stamps a shared
 * record it saves — so these must never enter the identity. `RIN` is an
 * exporter's internal automated id, same nature. */
const SOURCE_BOOKKEEPING_TAGS = new Set(["CHAN", "CREA", "RIN"]);

/** The custom tags of the same bookkeeping nature — a program's change stamp
 *  (MyHeritage `_UPD`) and its own record id — skipped even where `_` tags
 *  otherwise count (see {@link SourceKeyOptions.sameFile}). */
const SOURCE_CUSTOM_STAMP_TAGS = new Set(["_UPD", "_UID"]);

/** A line that stamps when or by whom a record was made, not what it says. */
export function isSourceStampTag(tag: string): boolean {
  return SOURCE_BOOKKEEPING_TAGS.has(tag) || SOURCE_CUSTOM_STAMP_TAGS.has(tag);
}

export interface SourceKeyOptions {
  /** Both records live in ONE file (the duplicates tool), so what is
   *  file-local there means something: the repository a source's `REPO`
   *  points at (two "Census 1900" held by different archives are two
   *  sources), and the exporter's own `_` tags (a `_TMPLT` citation template
   *  must not be dropped with its record). Across two files the pointers are
   *  unrelated numbering and vendor markup differs, so neither counts. */
  sameFile?: boolean;
  /** Repositories already known to be one record under several xrefs, each
   *  mapped to one shared name: a source held by either copy is held by the
   *  same archive, so the duplicates scan finds it in the same pass as the
   *  repositories rather than only after they are merged. */
  repoAlias?: ReadonlyMap<string, string>;
}

/**
 * A content-identity key for a top-level `SOUR` or `REPO` record: every
 * descendant tag/value pair except relational pointers (`OBJE`, `REPO`),
 * bookkeeping stamps (`CHAN`, `CREA`, `RIN`) and custom `_`-prefixed tags
 * (cosmetic exporter markup, e.g. `_ITALIC`). A `REPO` link's own children
 * DO count: the `CALN` call number is what tells two films of the same
 * FamilySearch collection apart once they share a repository — without it,
 * a duplicates pass would collapse different registers into one. Two records
 * with the same key describe the same real-world source even under different
 * xrefs — two GEDCOM exports of overlapping family lines routinely cite the
 * same parish register under unrelated `@S..@` numbering. Empty string means
 * the record has no identity-bearing content to key on (the caller should
 * treat that as "no match", not match every other empty one).
 */
export function sourceContentKey(node: GedNode, opts?: SourceKeyOptions): string {
  return sourceContentParts(node, opts).join("|");
}

/**
 * For each `SOUR`/`REPO` record that says less than another of its title — the
 * same title (a repository's `NAME`) and nothing the other lacks, but not all
 * the other says — the xref of that fuller record. Only one fuller record
 * may qualify: two (two films of one title, told apart by their `CALN`) leave
 * the choice open and the record is not listed. `among` defaults to `records`.
 */
export function fullerSourceOf(
  records: GedNode[],
  among: GedNode[] = records,
  opts?: SourceKeyOptions,
): Map<string, string> {
  const titleOf = (rec: GedNode, parts: string[]) => {
    const t = parts.find((p) => p.startsWith(rec.tag === "SOUR" ? "TITL=" : "NAME="));
    return t && !t.endsWith("=") ? `${rec.tag}:${t}` : undefined;
  };
  const byTitle = new Map<string, { xref: string; parts: Set<string>; key: string }[]>();
  for (const m of among) {
    if ((m.tag !== "SOUR" && m.tag !== "REPO") || !m.xref) continue;
    const parts = sourceContentParts(m, opts);
    const t = titleOf(m, parts);
    if (t) (byTitle.get(t) ?? byTitle.set(t, []).get(t)!).push({ xref: m.xref, parts: new Set(parts), key: parts.join("|") });
  }
  const out = new Map<string, string>();
  for (const rec of records) {
    if ((rec.tag !== "SOUR" && rec.tag !== "REPO") || !rec.xref) continue;
    const parts = sourceContentParts(rec, opts);
    const t = titleOf(rec, parts);
    if (!t) continue;
    const key = parts.join("|");
    const fuller = (byTitle.get(t) ?? []).filter((m) => m.key !== key && parts.every((p) => m.parts.has(p)));
    // The fullest of them: a record that says less than another candidate is
    // a step on the way, not a second choice.
    const fullest = fuller.filter((m) => !fuller.some((o) => o.key !== m.key && [...m.parts].every((p) => o.parts.has(p))));
    // Identical copies of the one fullest record are one candidate, not two.
    if (fullest.length && fullest.every((m) => m.key === fullest[0].key)) out.set(rec.xref, fullest[0].xref);
  }
  return out;
}

/** A title shared by more records than this is a generic one ("Census"),
 *  not one register imported twice — pairing them all is not worth it. */
const COMPLEMENT_MAX_VARIANTS = 50;

/**
 * Same-titled `SOUR`/`REPO` records that each say something the other lacks
 * but contradict each other nowhere — one carries the repository and call
 * number, the other its program's citation template — mapped xref → the xref
 * of the group's first record. Two records contradict where the same line
 * (by its path, `REPO>CALN`) holds values neither of which covers the other's:
 * two films told apart by their `CALN`, two archives, two different `DATA`.
 * A group is taken only when every two of its records agree, so a lean
 * record that fits two films joins neither. Complements {@link fullerSourceOf},
 * which only knows a record saying *less* than one other.
 */
export function complementarySourcesOf(records: GedNode[], opts?: SourceKeyOptions): Map<string, string> {
  const byTitle = new Map<string, Map<string, { xrefs: string[]; fields: Map<string, Set<string>> }>>();
  for (const rec of records) {
    if ((rec.tag !== "SOUR" && rec.tag !== "REPO") || !rec.xref) continue;
    const fields = sourceFieldValues(rec, opts);
    const title = [...(fields.get(rec.tag === "SOUR" ? "TITL" : "NAME") ?? [])][0];
    if (!title) continue;
    const variants = byTitle.get(`${rec.tag}:${title}`) ?? byTitle.set(`${rec.tag}:${title}`, new Map()).get(`${rec.tag}:${title}`)!;
    const key = sourceContentKey(rec, opts);
    const v = variants.get(key);
    if (v) v.xrefs.push(rec.xref);
    else variants.set(key, { xrefs: [rec.xref], fields });
  }
  const agree = (a: Map<string, Set<string>>, b: Map<string, Set<string>>) => {
    for (const [path, va] of a) {
      const vb = b.get(path);
      if (vb && ![...va].every((x) => vb.has(x)) && ![...vb].every((x) => va.has(x))) return false;
    }
    return true;
  };
  const out = new Map<string, string>();
  for (const variants of byTitle.values()) {
    if (variants.size < 2 || variants.size > COMPLEMENT_MAX_VARIANTS) continue;
    const list = [...variants.values()];
    // Records that agree, chained: a group whose two members disagree is
    // ambiguous and dropped whole.
    const seen = new Set<number>();
    for (let i = 0; i < list.length; i++) {
      if (seen.has(i)) continue;
      const group = [i];
      seen.add(i);
      for (let g = 0; g < group.length; g++) {
        for (let j = 0; j < list.length; j++) {
          if (!seen.has(j) && agree(list[group[g]].fields, list[j].fields)) { seen.add(j); group.push(j); }
        }
      }
      if (group.length < 2) continue;
      if (!group.every((a, x) => group.slice(x + 1).every((b) => agree(list[a].fields, list[b].fields)))) continue;
      const rep = list[group[0]].xrefs[0];
      for (const idx of group) for (const xref of list[idx].xrefs) out.set(xref, rep);
    }
  }
  return out;
}

/** What a record says, line by line: each line's path below the record
 *  (`DATA>EVEN`, `REPO>CALN`) and the values it holds there, as
 *  {@link walkSourceContent} reads them; a `REPO` link's pointer is kept as `REPO`. */
function sourceFieldValues(node: GedNode, opts?: SourceKeyOptions): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (path: string, value: string) => (out.get(path) ?? out.set(path, new Set()).get(path)!).add(value);
  walkSourceContent(node, opts, (path, _tag, value) => add(path, value), add);
  return out;
}

/** The `tag=value` pairs {@link sourceContentKey} joins, for a caller that
 *  compares two records part by part rather than as a whole. */
export function sourceContentParts(node: GedNode, opts?: SourceKeyOptions): string[] {
  const parts: string[] = [];
  const repos = new Set<string>();
  walkSourceContent(node, opts, (_path, tag, value) => parts.push(`${tag}=${value}`), (_path, xref) => repos.add(xref));
  // Order-free: which repositories hold it, not the order they are listed.
  for (const r of [...repos].sort()) parts.push(`REPO=${r}`);
  return parts;
}

/**
 * The lines of a `SOUR`/`REPO` record that say what it is, depth first: each
 * line's path below the record (`DATA>EVEN`, `REPO>CALN`), tag and trimmed
 * value. Skipped: bookkeeping stamps, `_` tags across files, and the
 * relational links — except a repository link, whose own subtree (its `CALN`,
 * its `MEDI`) identifies which film or book this is, and whose pointer is
 * handed to `repo` (aliased) within one file only, the xref being file-local.
 */
function walkSourceContent(
  node: GedNode,
  opts: SourceKeyOptions | undefined,
  line: (path: string, tag: string, value: string) => void,
  repo: (path: string, xref: string) => void,
): void {
  const sameFile = !!opts?.sameFile;
  const walk = (n: GedNode, prefix: string): void => {
    for (const child of n.children) {
      if (SOURCE_BOOKKEEPING_TAGS.has(child.tag) || SOURCE_CUSTOM_STAMP_TAGS.has(child.tag)) continue;
      if (child.tag.startsWith("_") && !sameFile) continue;
      const path = prefix + child.tag;
      if (SOURCE_RELATIONAL_TAGS.has(child.tag)) {
        if (child.tag === "REPO") {
          const v = child.value?.trim();
          if (sameFile && v && isPointer(v)) repo(path, opts?.repoAlias?.get(v) ?? v);
          walk(child, path + ">");
        }
        continue;
      }
      line(path, child.tag, (child.value ?? "").trim());
      walk(child, path + ">");
    }
  };
  walk(node, "");
}

/** Depth-first visit of every sub-record `SOUR` citation's value (skips top-level `SOUR` records, which have an xref). */
function forEachCitationValue(records: GedNode[], visit: (value: string) => void): void {
  forEachCitationNode(records, (node) => visit(node.value!.trim()));
}

/** Depth-first visit of every sub-record `SOUR` citation node with a value
 *  (skips top-level `SOUR` records, which have an xref). */
function forEachCitationNode(records: GedNode[], visit: (node: GedNode) => void): void {
  const stack: GedNode[] = [...records];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.tag === "SOUR" && !node.xref && node.value?.trim()) visit(node);
    for (const child of node.children) stack.push(child);
  }
}

/** How a file's citations say which page of a register they mean: by its
 *  number, with the page's image under the source (`3 PAGE 56` beside
 *  `0 SOUR › 1 OBJE`), or by the page's own link (`3 PAGE https://…/?pg=56`,
 *  webtrees-style, no image record at all). */
export type CitationPageStyle = "number" | "url";

/**
 * The file's own habit for naming a cited page — see {@link CitationPageStyle}.
 * Counts every citation that says so either way: a `PAGE` holding an address
 * votes "url", a `PAGE` without one on a source that keeps page images votes
 * "number". Undefined for a file whose citations say neither (a bibliographic
 * or repository-only file), so a caller can fall back to its own default.
 */
export function detectCitationPageStyle(records: GedNode[]): CitationPageStyle | undefined {
  const objeIndex = buildObjeIndex(records);
  const paginated = new Set<string>();
  for (const rec of records) {
    if (rec.tag !== "SOUR" || !rec.xref) continue;
    if (childrenByTag(rec, "OBJE").some((c) => c.value && objeIndex.get(c.value.trim())?.url)) paginated.add(rec.xref);
  }
  let url = 0;
  let number = 0;
  forEachCitationNode(records, (node) => {
    const page = childText(node, "PAGE");
    if (!page) return;
    if (pageTextUrl(page)) url++;
    else if (paginated.has(node.value!.trim())) number++;
  });
  if (url === 0 && number === 0) return undefined;
  return url > number ? "url" : "number";
}
