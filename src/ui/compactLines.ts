import type { TreeNode } from "../chart/personTree";
import { ANCESTOR_KEY_PREFIX } from "../chart/treeLayout";
import type { FamiliesTree } from "../chart/familiesTree";
import { layoutCompact, layoutCompactBowtie, layoutCompactFamilies, type CompactLaid, type CompactLine, type CompactNote, type CompactWidths } from "../chart/compactTree";
import { ageStandalone, formatMarriage, lifespanLine, MARRIAGE_SYMBOL } from "../chart/nodeDisplay";
import type { Translate } from "../locales/i18n";
import { compactLineWidth, compactNoteWidth } from "./CompactTreeSvg";
import { hiddenName, type LivingNameOf } from "./useLivingName";

// The compact tree's lines, as text, and the tree laid out around them — one
// rule for every page that draws one (the Tree's Compact layout, a calendar
// picture).

/** The chart settings a compact line reads. */
export interface CompactDisplay {
  showLifespan: boolean;
  showAge: boolean;
  showPlace: boolean;
  showMarriageDate: boolean;
  showMarriagePlace: boolean;
  fullDates?: boolean;
  privacyLiving: boolean;
}

/** What is drawn: one direction's tree, both from the same root, or the
 *  root's four families. */
export type CompactSource =
  | { tree: TreeNode; mode: "ancestors" | "descendants" }
  | { both: { ancestors: TreeNode; descendants: TreeNode } }
  /** The 4 Families chart, of at least one tree. */
  | { families: FamiliesTree };

/** A laid-out compact tree with the line of each drawn position, by its key. */
export type CompactChart = Omit<CompactLaid, "notes"> & {
  lines: Map<string, CompactLine & { width: number }>;
  notes: (CompactNote & { text: string })[];
};

/**
 * Write every person of `source` as a line and lay the tree out.
 *
 * A marriage with a date or a place is a line of its own above the spouse's;
 * among ancestors, above the second parent's — where that column is mostly
 * empty anyway. A bare marriage sign leads the spouse's line instead. A person
 * the privacy setting hides keeps the name it leaves them and nothing else. With `marks`, a line
 * cut short says so at its end ("+12" not shown, "→" drawn elsewhere).
 */
export function layCompact(
  t: Translate,
  display: CompactDisplay,
  livingNameOf: LivingNameOf,
  source: CompactSource,
  marks = true,
): CompactChart {
  const fields = { date: display.showMarriageDate, place: display.showMarriagePlace, full: display.fullDates };
  // A line by the key it is drawn under (a bowtie's ancestors carry a
  // prefix), its width by the node the layout asks about.
  const lines: CompactChart["lines"] = new Map();
  const widths = new Map<TreeNode, number>();
  const noteWidths = new Map<TreeNode, number>();
  const noteTexts = new Map<string, string>();
  let prefix = "";
  // Walking ancestors: a node's children are its parents, and its marriage
  // is theirs.
  let ancestral = false;
  const add = (n: TreeNode, marriage?: string) => {
    // A marriage that says when or where takes the line above; a lone sign
    // (the wedding's, a divorce's) stays ahead of the name.
    const note = marriage?.includes(" ") ? marriage : undefined;
    const lead = note ? undefined : marriage;
    if (note) {
      noteWidths.set(n, compactNoteWidth(note));
      noteTexts.set(prefix + n.key, note);
    }
    const hidden = hiddenName(t, display.privacyLiving, livingNameOf, n.main ?? n.incoming, n.living, n.sex);
    const span = hidden
      ? undefined
      : lifespanLine(display, { years: n.years, dates: n.dates, age: n.age, ageText: n.age !== undefined ? ageStandalone(t, n.sex, n.age) : undefined });
    const line: CompactLine = {
      lead,
      name: hidden ?? n.name,
      years: span,
      approx: span && !(display.fullDates && n.dates) ? n.yearsApprox : undefined,
      rest: !hidden && display.showPlace ? n.place : undefined,
      mark: !marks ? undefined : n.repeat && n.repeatOf ? "→" : n.hidden !== undefined ? `+${n.hidden}` : undefined,
    };
    const width = compactLineWidth(line);
    widths.set(n, width);
    lines.set(prefix + n.key, { ...line, width });
  };
  const marriageOf = (n: TreeNode) => formatMarriage(n.marriage, fields, display.privacyLiving);
  const walk = (n: TreeNode, lead?: string) => {
    add(n, lead);
    const wed = ancestral ? marriageOf(n) : undefined;
    n.children.forEach((c, i) => walk(c, i === n.children.length - 1 ? wed : undefined));
    for (const p of n.partners) {
      add(p, marriageOf(p) ?? MARRIAGE_SYMBOL);
      p.children.forEach((c) => walk(c));
    }
  };
  const widthOf: CompactWidths = { line: (n) => widths.get(n) ?? 0, note: (n) => noteWidths.get(n) };
  const chart = (laid: CompactLaid): CompactChart => ({
    ...laid,
    lines,
    notes: laid.notes.map((n) => ({ ...n, text: noteTexts.get(n.key) ?? "" })),
  });
  if ("both" in source) {
    const { ancestors, descendants } = source.both;
    walk(descendants);
    prefix = ANCESTOR_KEY_PREFIX;
    ancestral = true;
    walk(ancestors);
    return chart(layoutCompactBowtie(ancestors, descendants, widthOf));
  }
  if ("families" in source) {
    const { trees, links, rootKey } = source.families;
    trees.forEach((f) => walk(f.tree));
    return chart(layoutCompactFamilies(trees, links, rootKey, widthOf));
  }
  ancestral = source.mode === "ancestors";
  walk(source.tree);
  return chart(layoutCompact(source.tree, widthOf));
}
