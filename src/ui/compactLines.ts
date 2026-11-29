import type { TreeNode } from "../chart/personTree";
import { ANCESTOR_KEY_PREFIX } from "../chart/treeLayout";
import { layoutCompact, layoutCompactBowtie, type CompactLaid, type CompactLine } from "../chart/compactTree";
import { ageStandalone, formatMarriage, lifespanLine, MARRIAGE_SYMBOL } from "../chart/nodeDisplay";
import type { Translate } from "../locales/i18n";
import { compactLineWidth } from "./CompactTreeSvg";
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
  privacyLiving: boolean;
}

/** What is drawn: one direction's tree, or both from the same root. */
export type CompactSource =
  | { tree: TreeNode; mode: "ancestors" | "descendants" }
  | { both: { ancestors: TreeNode; descendants: TreeNode } };

/** A laid-out compact tree with the line of each drawn position, by its key. */
export type CompactChart = CompactLaid & { lines: Map<string, CompactLine & { width: number }> };

/**
 * Write every person of `source` as a line and lay the tree out.
 *
 * A spouse's line leads with the marriage; among ancestors the parents'
 * marriage leads the line of the second of them. A person the privacy setting
 * hides keeps the name it leaves them and nothing else. With `marks`, a line
 * cut short says so at its end ("+12" not shown, "→" drawn elsewhere).
 */
export function layCompact(
  t: Translate,
  display: CompactDisplay,
  livingNameOf: LivingNameOf,
  source: CompactSource,
  marks = true,
): CompactChart {
  const fields = { date: display.showMarriageDate, place: display.showMarriagePlace };
  // A line by the key it is drawn under (a bowtie's ancestors carry a
  // prefix), its width by the node the layout asks about.
  const lines: CompactChart["lines"] = new Map();
  const widths = new Map<TreeNode, number>();
  let prefix = "";
  // Walking ancestors: a node's children are its parents, and its marriage
  // is theirs.
  let ancestral = false;
  const add = (n: TreeNode, lead?: string) => {
    const hidden = hiddenName(t, display.privacyLiving, livingNameOf, n.main ?? n.incoming, n.living, n.sex);
    const span = hidden
      ? undefined
      : lifespanLine(display, { years: n.years, age: n.age, ageText: n.age !== undefined ? ageStandalone(t, n.sex, n.age) : undefined });
    const line: CompactLine = {
      lead,
      name: hidden ?? n.name,
      years: span,
      approx: span ? n.yearsApprox : undefined,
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
  const widthOf = (n: TreeNode) => widths.get(n) ?? 0;
  if ("both" in source) {
    const { ancestors, descendants } = source.both;
    walk(descendants);
    prefix = ANCESTOR_KEY_PREFIX;
    ancestral = true;
    walk(ancestors);
    return { ...layoutCompactBowtie(ancestors, descendants, widthOf), lines };
  }
  ancestral = source.mode === "ancestors";
  walk(source.tree);
  return { ...layoutCompact(source.tree, widthOf), lines };
}
