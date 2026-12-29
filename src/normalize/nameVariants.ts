import type { Dataset, GedcomVersion, GedNode } from "../gedcom/types";
import { childrenByTag, firstChild } from "../gedcom/node";
import { nameValueText, spellNameType } from "../gedcom/name";
import type { NameLayout, NameProfile, NameVariantKind, NameVariantTarget, NormChange } from "./types";
import { walkNodes } from "./walk";
import { relevel } from "../gedcom/mediaForm";

/** Where a variant's name text lives: the surname slot or the given slot. */
type Slot = "surname" | "given";

interface VariantSpec {
  /** Lowercased `2 TYPE` tokens that denote this variant on a separate NAME record. */
  types: string[];
  /** Inline sub-tags (on the primary NAME) that denote it; the first is canonical. */
  tags: string[];
  /** Which name component the inline tag carries. */
  slot: Slot;
}

/**
 * The variants we reshape and the tags/types that denote each. Custom tags whose
 * meaning is ambiguous (`_FORMERNAME` is a former *given* name; `_RNAME`/
 * `_RUFNAME` a call name; `_OTHN` "other") are deliberately left out — they are
 * passed through untouched rather than risk mangling them.
 */
const VARIANTS: Record<NameVariantKind, VariantSpec> = {
  married: { types: ["married"], tags: ["_MARNM"], slot: "surname" },
  birth: { types: ["birth", "maiden"], tags: ["_BIRN"], slot: "surname" },
  aka: { types: ["aka"], tags: ["_AKA", "_AKAN"], slot: "given" },
  nick: { types: ["nick"], tags: ["NICK"], slot: "given" },
};

const KINDS = Object.keys(VARIANTS) as NameVariantKind[];

/** Each variant's standard form in both versions: a `NAME` record with its
 *  `TYPE` (spelled per version by `spellNameType`), and the nickname as the
 *  `NICK` name part — 7.0's NAME-TYPE has no `nick`. */
const STANDARD_FORM: Record<NameVariantKind, NameVariantTarget> = {
  married: { form: "record", type: "married" },
  birth: { form: "record", type: "birth" },
  aka: { form: "record", type: "aka" },
  nick: { form: "tag", tag: "NICK" },
};

/** Sub-tag order within a NAME node; the variant tags sit with the name parts. */
const NAME_CHILD_ORDER = ["NPFX", "GIVN", "NICK", "SPFX", "SURN", "_MARNM", "_BIRN", "_AKA", "_AKAN", "NSFX", "TYPE", "NOTE", "SOUR"];

/**
 * Detect, per variant, how the main writes it — a separate `TYPE` record or an
 * inline tag — by tallying both across the file. The dominant form wins; for the
 * record form the most-used `TYPE` spelling is kept (so incoming records are
 * recased to it), and for the tag form the most-used tag.
 */
export function inferNameVariants(dataset: Dataset): NameProfile {
  // kind -> tag/type string -> count
  const tagCounts: Record<NameVariantKind, Map<string, number>> = blankCounts();
  const typeCounts: Record<NameVariantKind, Map<string, number>> = blankCounts();

  walkNodes(dataset.records, (node) => {
    if (node.tag !== "NAME") return;
    const type = firstChild(node, "TYPE")?.value?.trim();
    for (const kind of KINDS) {
      const spec = VARIANTS[kind];
      if (type && spec.types.includes(type.toLowerCase())) bump(typeCounts[kind], type);
      for (const child of node.children) {
        if (spec.tags.includes(child.tag) && child.value?.trim()) bump(tagCounts[kind], child.tag);
      }
    }
  });

  const profile = {} as NameProfile;
  for (const kind of KINDS) {
    const tags = total(tagCounts[kind]);
    const records = total(typeCounts[kind]);
    if (tags === 0 && records === 0) profile[kind] = { form: "none" };
    else if (tags >= records) profile[kind] = { form: "tag", tag: mostFrequent(tagCounts[kind]) };
    else profile[kind] = { form: "record", type: mostFrequent(typeCounts[kind]) };
  }
  return profile;
}

/** The dominant storage style across all variants — the loader's {@link NameLayout}. */
export function storageStyleOf(profile: NameProfile): NameLayout {
  let tags = 0;
  let records = 0;
  for (const kind of KINDS) {
    if (profile[kind].form === "tag") tags++;
    else if (profile[kind].form === "record") records++;
  }
  if (tags === 0 && records === 0) return "none";
  return tags > records ? "tags" : "records"; // ties favor the standard record form
}

/** A dataset's name-storage style, for the loader's "Name format" line. */
export function inferNameLayout(dataset: Dataset): NameLayout {
  return storageStyleOf(inferNameVariants(dataset));
}

/**
 * Reshape one individual's alternate names into the main's convention, in
 * place. Returns a before/after change per item rewritten (for the load report).
 */
export function reshapeNameVariants(
  indi: GedNode,
  profile: NameProfile,
  version: GedcomVersion = "unknown",
): NormChange[] {
  const primary = firstChild(indi, "NAME");
  if (!primary) return [];
  const changes: NormChange[] = [];
  for (const kind of KINDS) {
    // A variant the main never writes takes the standard form: the main
    // copies no habit it does not have (a bare `_MARNM` included).
    const target = profile[kind].form === "none" ? STANDARD_FORM[kind] : profile[kind];
    // The main's own spelling, unless its version spells the type otherwise
    // (a 7.0 file that writes `aka` still gets `AKA` from the merge).
    if (target.form === "record") toRecord(indi, primary, VARIANTS[kind], spellNameType(target.type!, version), changes);
    else toTag(indi, primary, VARIANTS[kind], target, changes);
  }
  return changes;
}

/** Main uses `TYPE` records: fold inline tags into records and recase existing records. */
function toRecord(indi: GedNode, primary: GedNode, spec: VariantSpec, typeValue: string, changes: NormChange[]): void {
  // Inline tags on the primary name → separate records.
  for (const tagChild of primary.children.filter((c) => spec.tags.includes(c.tag) && c.value?.trim())) {
    const text = spec.slot === "surname" ? surnameOfValue(tagChild.value!) : givenOfValue(tagChild.value!);
    primary.children = primary.children.filter((c) => c !== tagChild);
    if (!text) continue;
    addRecord(indi, spec.slot, text, typeValue, tagChild.children);
    changes.push({ before: `${tagChild.tag} ${tagChild.value!.trim()}`, after: `${recordValue(spec.slot, text)} (${typeValue})` });
  }
  // Existing records of this kind → recase the TYPE token to the main's. Only
  // the same word: `birth` and `maiden` are both the standard's, and a man's
  // birth name is no maiden name.
  for (const rec of indi.children) {
    if (rec === primary || rec.tag !== "NAME") continue;
    const typeNode = firstChild(rec, "TYPE");
    const tv = typeNode?.value?.trim();
    if (!tv || tv.toLowerCase() !== typeValue.toLowerCase() || tv === typeValue) continue;
    changes.push({ before: `(${tv})`, after: `(${typeValue})` });
    typeNode!.value = typeValue;
  }
}

/** Main uses an inline tag: fold records into the tag (when lossless) and rename sibling tags. */
function toTag(indi: GedNode, primary: GedNode, spec: VariantSpec, target: NameVariantTarget, changes: NormChange[]): void {
  const tag = target.tag!;
  for (const rec of indi.children.filter((c) => c !== primary && c.tag === "NAME" && hasType(c, spec))) {
    const { given, surname } = nameParts(rec);
    let text: string | undefined;
    if (spec.slot === "surname") {
      text = surname; // a record's own given is the person's; the tag carries only the surname
    } else if (!surname) {
      text = given; // given-slot tags can't hold a surname — keep such records as records
    }
    if (!text || !foldsLosslessly(rec, primary, spec)) continue;
    indi.children = indi.children.filter((c) => c !== rec);
    addTag(primary, tag, text);
    changes.push({ before: `${displayName(rec)} (${typeOf(rec)})`, after: `${tag} ${text}` });
  }
  // A sibling tag for the same kind (e.g. `_AKAN` when the main uses `_AKA`) → canonical tag.
  for (const child of primary.children) {
    if (child.tag !== tag && spec.tags.includes(child.tag) && child.value?.trim()) {
      changes.push({ before: child.tag, after: tag });
      child.tag = tag;
    }
  }
}

// --- node helpers ----------------------------------------------------------

/** Lines a variant record may hold and still become one inline tag: what the
 *  tag restates (the name parts) and the `TYPE` the tag itself replaces. */
const FOLDABLE_RECORD_TAGS = new Set(["TYPE", "GIVN", "SURN"]);

/**
 * Whether a variant NAME record says nothing an inline tag would lose: no
 * citation, note, prefix or other line of its own, and — for a surname tag,
 * which carries only the surname — no given name other than the person's.
 * `1 NAME Mary /Smith/` + `2 TYPE married` + `2 SOUR @S1@` stays a record.
 */
function foldsLosslessly(rec: GedNode, primary: GedNode, spec: VariantSpec): boolean {
  if (rec.children.some((c) => !FOLDABLE_RECORD_TAGS.has(c.tag))) return false;
  if (spec.slot !== "surname") return true;
  const own = nameParts(rec).given?.toLowerCase();
  return !own || own === nameParts(primary).given?.toLowerCase();
}

/** Add a variant NAME record; `carried` are the inline tag's own lines (a
 *  citation or note on `2 _MARNM`), which move under the record. */
function addRecord(indi: GedNode, slot: Slot, text: string, typeValue: string, carried: GedNode[] = []): void {
  const node: GedNode = {
    level: indi.level + 1, tag: "NAME", value: recordValue(slot, text),
    children: [{ level: indi.level + 2, tag: "TYPE", value: typeValue, children: [] }],
  };
  for (const line of carried) {
    relevel(line, indi.level + 2);
    insertOrdered(node, line);
  }
  const names = childrenByTag(indi, "NAME");
  const last = names[names.length - 1];
  indi.children.splice(indi.children.indexOf(last) + 1, 0, node);
}

function addTag(primary: GedNode, tag: string, value: string): void {
  if (primary.children.some((c) => c.tag === tag && c.value?.trim() === value)) return; // no exact dup
  insertOrdered(primary, { level: primary.level + 1, tag, value, children: [] });
}

function recordValue(slot: Slot, text: string): string {
  return slot === "surname" ? `/${text}/` : `${text} //`;
}

function hasType(node: GedNode, spec: VariantSpec): boolean {
  const tv = firstChild(node, "TYPE")?.value?.trim().toLowerCase();
  return !!tv && spec.types.includes(tv);
}

function typeOf(node: GedNode): string {
  return firstChild(node, "TYPE")?.value?.trim() ?? "";
}

function nameParts(node: GedNode): { given?: string; surname?: string } {
  const slash = node.value?.match(/^(.*?)\/([^/]*)\//);
  const given = (slash ? slash[1].trim() : node.value?.trim()) || firstChild(node, "GIVN")?.value?.trim();
  const surname = (slash ? slash[2].trim() : undefined) || firstChild(node, "SURN")?.value?.trim();
  return { given: given || undefined, surname: surname || undefined };
}

/** The record's NAME value as written — not `displayName`'s parsed form, which
 *  would fall back to GIVN/SURN: the change log quotes the line being moved. */
function displayName(node: GedNode): string {
  return nameValueText(node.value ?? "");
}

function surnameOfValue(value: string): string | undefined {
  return value.match(/\/([^/]*)\//)?.[1].trim() || value.trim() || undefined;
}

function givenOfValue(value: string): string | undefined {
  return (value.match(/^(.*?)\//)?.[1].trim() ?? value.trim()) || undefined;
}

function insertOrdered(parent: GedNode, child: GedNode): void {
  const rank = (t: string) => { const i = NAME_CHILD_ORDER.indexOf(t); return i === -1 ? Infinity : i; };
  const at = parent.children.findIndex((c) => rank(c.tag) > rank(child.tag));
  if (at === -1) parent.children.push(child);
  else parent.children.splice(at, 0, child);
}

// --- counting helpers ------------------------------------------------------

function blankCounts(): Record<NameVariantKind, Map<string, number>> {
  return { married: new Map(), birth: new Map(), aka: new Map(), nick: new Map() };
}
function bump(m: Map<string, number>, key: string): void {
  m.set(key, (m.get(key) ?? 0) + 1);
}
function total(m: Map<string, number>): number {
  let n = 0;
  for (const v of m.values()) n += v;
  return n;
}
function mostFrequent(m: Map<string, number>): string {
  let best = "";
  let bestCount = -1;
  for (const [k, c] of m) if (c > bestCount) { best = k; bestCount = c; }
  return best;
}
