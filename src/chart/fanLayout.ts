// Radial ancestor (pedigree) layout for the Fan and Circle chart types.
//
// Draws a person's ancestry as concentric rings: the root sits in a centre disk,
// parents fill the first ring (each spanning half the sweep), grandparents the
// next, and so on — every generation doubling the slot count. A "fan" uses a 230°
// sweep (empty notch at the bottom, ancestors fanning up); a "circle" uses 360°.
//
// Labels (Webtrees style): the lifespan is always on its own line beneath the
// name. Inner/mid generations curve a given-name line, surname line and lifespan
// line along their own concentric arcs (`<textPath>`); the narrow outer rings
// keep the full name on one radial line (which reads outward, so it uses ring
// depth, not angular width) with the lifespan beneath. Reading direction mirrors
// about the vertical, so every label on a side reads the same way. The font
// shrinks by generation so names are never truncated, and inner rings can carry a
// small photo rotated to the ring, sitting before the name. Input is the ancestor
// `TreeNode` from `buildPersonTree(..., "ancestors")`. The descendant direction
// is laid out by `descendantFan.ts`, which reuses the geometry, label and ring
// constants exported from here.

import { PAD } from "./treeLayout";
import { countTreePeople, type TreeNode } from "./personTree";
import { ALL_DISPLAY, formatMarriage, lifespanLine, marriageApprox, nodeDisplay, nodeTooltip, onePlaceLine, type NodeDisplay, type NodeDisplayOptions } from "./nodeDisplay";
import type { YearsApprox } from "../gedcom/lifespan";

export type FanShape = "fan" | "circle";

export const TAU = Math.PI * 2;
export const HALF = Math.PI / 2;
export const FAN_DEG = 230;

// Centre disk + ring thickness. Inner rings (those that may carry a photo) are
// drawn thicker than the text-only outer rings; the outermost ring gets extra
// depth so its (radial) full name + lifespan have room.
export const ROOT_R = 64;
export const PHOTO_RING_W = 96;
export const RING_W = 86;
export const LAST_RING_EXTRA = 22;

// Label font size per generation (px); shrinks outward so names always fit. The
// last entry is reused for any deeper rings.
export const FONT_BY_GEN = [13, 13, 12.5, 12, 11, 9.5, 8.5, 7.5, 6.8, 6.2, 5.8];

// Eight rings of ancestors — as deep as the label rules above still have an
// answer for: the seventh drops the place, the eighth keeps the name alone in a
// lighter weight, and the ninth would be 6.2px with nothing left to drop.
// Anything above the cap is counted onto the last ring's "+N" marker (see
// cutByRings) rather than drawn too small to make out, and one click there
// re-roots the chart and carries on up the line.
export const DEFAULT_MAX_GEN = 8;
// Half the widest "+N" pill (the compact NodeBadge sizes it ~7 + 4.2 per
// character), used to keep the outer marker inside its wedge.
export const BADGE_HALF_W = 10;
export const DEFAULT_PHOTO_RINGS = 3;
// A dedicated thin "collar" ring reserved between generations for the marriage
// label (only when a marriage field is shown). The couple's collar sits at the
// inner edge of their (the parents') ring, centred under husband + wife.
export const COLLAR_W = 26;
// From this couple-generation the collar's narrow arc can't hold "year, place" on
// one line, so the year and place stack on two concentric lines instead.
const MARRIAGE_TWO_LINE_FROM = 6;
// The deep, narrow rings can't fit every line: from this generation the place is
// dropped (capping the label at two lines — the name plus the lifespan)…
export const TWO_LINE_FROM = 7;
// …and from this one only the name remains, in a lighter weight.
export const NAME_ONLY_FROM = 8;
// From this generation the label uses the lighter weight (also applied to the
// outermost two rings of any chart).
export const LIGHT_FROM = 8;

/** One label line: a name part or the lifespan/place. */
export interface FanLine {
  text: string;
  kind: "name" | "years";
  /** On the lifespan line: which of its years are approximate (italics). */
  approx?: YearsApprox;
  /** Curved baseline (`<textPath>`); absent on straight radial / centre segments. */
  arc?: string;
  /** Straight-segment y offset within the rotated label group. */
  dy?: number;
  /** Straight-segment text anchor, when the lines align at one end rather
   *  than centre on the label's anchor point. */
  anchor?: "start" | "end";
}

export interface FanSegment {
  /** Unique by *position* (`gen:slot`) — pedigree collapse repeats a person in
   *  two slots, and each occurrence is its own segment. */
  key: string;
  /** The ancestor at this slot — name/years/sex/status/main/incoming. */
  node: TreeNode;
  gen: number;
  slot: number;
  /** Annular-sector path (or the centre circle for the root). */
  d: string;
  /** Segment centroid in canvas px (PAD-relative), for selection + the minimap. */
  x: number;
  y: number;
  /** Lines, outermost first (curved) or top-to-bottom (straight). */
  lines: FanLine[];
  /** Label font size (px); lifespan lines render a touch smaller. */
  fontPx: number;
  /** Lighter-weight label (the two outermost rings). */
  light?: boolean;
  /** Hover text: the full name and lifespan (a redacted living person shows
   *  only their placeholder), whatever the wedge itself had room for. */
  title: string;
  /** True when the lines ride curved arcs; false for straight radial / centre. */
  curved: boolean;
  /** `translate(anchor) rotate(deg)` for straight (radial / centre) labels. */
  labelTransform?: string;
  /** Photo placed before the name (PAD-relative centre + rotation to the ring). */
  photo?: { size: number; cx: number; cy: number; rot: number };
  /** Anchor for a small status badge dot (PAD-relative), near the inner edge. */
  badge: { x: number; y: number };
  /** Anchor for the marker saying why the rings stop here — a repeat's arrow or
   *  the generation limit's "+N" (PAD-relative). In the segment's outer corner,
   *  past the end of the label rather than across it, pointing the way those
   *  ancestors would have gone, and clear of the status badge on the inner edge,
   *  since a wedge can carry both. Absent on the root disk. */
  outerBadge?: { x: number; y: number };
  /** People this chart's own ring cap dropped above this segment — the outermost
   *  ring's share of what {@link TreeNode.hidden} says for the generation limit.
   *  Absent unless the rings ran out with ancestors still to draw. */
  hidden?: number;
  /** Descendant charts: a spouse's thin band on the outside of their partner's
   *  wedge (one per marriage), rather than a person's own generation ring. */
  band?: boolean;
  /** Fill strength (percent of the state colour mixed into the panel); the
   *  descendant chart pales each generation outward. Default 16. */
  tint?: number;
  /** A half-sibling of the root (the bowtie's notches): the parent they
   *  share. Drawn with a broken outline, so they read apart from the root's
   *  full brothers and sisters. */
  half?: "father" | "mother";
  /** The ring cap of the half this segment belongs to, when the chart joins
   *  two halves with caps of their own (the radial bowtie); else the chart's
   *  {@link FanChart.maxGen} applies. */
  cap?: number;
}

/** A marriage "collar": a curved label riding the ring boundary between a child's
 *  wedge and its two parents' segments (so it sits centred under the couple). */
export interface FanMarriage {
  /** Unique by the child's position (`m:gen:slot`). */
  key: string;
  /** Thin collar band (annular sector) spanning the couple, filled behind the text. */
  d: string;
  /** One or two curved label lines (deep rings stack the year over the place), each
   *  a `<textPath>` baseline + its text. */
  lines: { text: string; arc: string; approx?: YearsApprox }[];
  fontPx: number;
}

export interface FanChart {
  segments: FanSegment[];
  /** Marriage collars, one per couple whose marriage is recorded (when enabled). */
  marriages: FanMarriage[];
  cx: number;
  cy: number;
  r0: number;
  rootKey: string;
  /** How many rings the chart drew at most — the cap behind {@link FanSegment.hidden},
   *  named in that marker's tooltip. */
  maxGen: number;
  /** How many rings the chart actually drew. */
  rings: number;
  width: number;
  height: number;
}

interface Placed {
  node: TreeNode;
  gen: number;
  slot: number;
}

/** Father/mother for the next ring: slot bit 0 = father, 1 = mother. Assign by
 *  sex first (so a lone parent stays in their half), then by order for any
 *  ambiguous remainder. */
export function splitParents(kids: TreeNode[]): [TreeNode | undefined, TreeNode | undefined] {
  let father: TreeNode | undefined;
  let mother: TreeNode | undefined;
  for (const k of kids) {
    if (k.sex === "M" && !father) father = k;
    else if (k.sex === "F" && !mother) mother = k;
  }
  for (const k of kids) {
    if (k === father || k === mother) continue;
    if (!father) father = k;
    else if (!mother) mother = k;
  }
  return [father, mother];
}

/** Split a display name into a given-name line and a surname line. The last
 *  whitespace token is the surname; everything before it is the given name. */
function nameLines(name: string): string[] {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return [name.trim() || name];
  return [parts.slice(0, -1).join(" "), parts[parts.length - 1]];
}

export interface FanChartOptions {
  maxGen?: number;
  photoRings?: number;
  /** Draw on this arc (radians, clockwise from 3 o'clock) instead of the
   *  shape's own sweep — the radial bowtie gives each half its own share of
   *  one circle. Pass the "circle" shape with it so the lower half's labels
   *  flip upright. */
  arc?: { start: number; sweep: number };
  /** Centre the chart as if its outer radius were at least this — so two
   *  halves of different depth share one centre. */
  radius?: number;
  /** Size and weight the labels as if the chart had this many rings — so
   *  two halves of different depth read alike ring for ring. Defaults to the
   *  rings actually drawn. */
  fontRings?: number;
  /** Second partner of a couple at the centre: splits the centre disk into left
   *  (`root`) and right (`partner`) halves, and gives each half of the ancestor
   *  rings to their own parents, grandparents, etc. */
  partner?: TreeNode;
  hasPhoto?: (node: TreeNode) => boolean;
  /** Which fields to show (and whether to redact living people). */
  display?: NodeDisplayOptions;
  /** Localized "Living" placeholder for a redacted living person, resolved
   *  per node so it can follow the person's sex. */
  livingLabelOf?: (node: TreeNode) => string;
  /** Fully-localized standalone age phrase ("age 40" / "star 40 let"),
   *  resolved per node so it can follow the person's sex and age. */
  ageTextOf?: (node: TreeNode) => string | undefined;
  /** Relationship of a node to the chart root ("Father", "Grandmother", …),
   *  shown in place of a redacted living person's name. */
  kinshipOf?: (node: TreeNode) => string | undefined;
  /** The name a redacted living person keeps under the privacy setting's name
   *  choice (see `NodeDisplayInput.livingName`). */
  livingNameOf?: (node: TreeNode) => string | undefined;
}

/** The per-node display resolvers both radial layouts share: which fields a
 *  node shows under the current settings, and whether its photo slot is used. */
export function fanResolvers(opts: FanChartOptions): {
  display: NodeDisplayOptions;
  hasPhoto: (node: TreeNode) => boolean;
  dispOf: (node: TreeNode) => NodeDisplay;
  fitDates: (disp: NodeDisplay, node: TreeNode, room: number, fontPx: number) => NodeDisplay;
  titleOf: (node: TreeNode) => string;
} {
  const display = opts.display ?? ALL_DISPLAY;
  const livingLabelOf = opts.livingLabelOf ?? (() => "Living");
  const ageTextOf = opts.ageTextOf ?? (() => undefined);
  // Only reserve photo space for people who actually have one — and only when the
  // photo field is shown (privacy hides it). Otherwise the text uses the full ring.
  const hasPhoto = (node: TreeNode) =>
    (opts.hasPhoto?.(node) ?? false) &&
    nodeDisplay(display, { name: node.name, living: node.living, livingLabel: livingLabelOf(node) }).showPhoto;
  /** The fields a node actually shows under the current settings. A redacted living
   *  person shows their relationship to the root (the only time kinship is needed,
   *  so it's resolved lazily). */
  const dispOf = (node: TreeNode): NodeDisplay => {
    // Kinship is only used to label a redacted living person (the fan has no
    // kinship line of its own), so resolve it only then.
    const redacted = display.privacyLiving && node.living;
    const livingName = redacted ? opts.livingNameOf?.(node) : undefined;
    const kinship = redacted && !livingName ? opts.kinshipOf?.(node) : undefined;
    return onePlaceLine(nodeDisplay(display, {
      name: node.name,
      years: node.years,
      yearsApprox: node.yearsApprox,
      dates: node.dates,
      age: node.age,
      ageText: ageTextOf(node),
      place: node.place,
      address: node.address,
      kinship,
      living: node.living,
      livingLabel: livingLabelOf(node),
      livingName,
    }));
  };
  /** A lifespan of whole dates that is longer than the `room` (px) its line
   *  has at `fontPx` goes back to the bare years: a wedge cannot grow, and a
   *  date cut short says less than its year. */
  const fitDates = (disp: NodeDisplay, node: TreeNode, room: number, fontPx: number): NodeDisplay => {
    if (!display.fullDates || !node.dates || !disp.years || disp.years.length * fontPx * YEAR_CHAR <= room) return disp;
    return {
      ...disp,
      years: lifespanLine({ ...display, fullDates: false }, { years: node.years, age: node.age, ageText: ageTextOf(node) }),
      yearsApprox: display.showLifespan ? node.yearsApprox : undefined,
    };
  };
  /** The hover text: the full name and lifespan regardless of what the wedge
   *  could fit, then the fields the settings show (see nodeTooltip) — the
   *  kinship among them, which the wedge itself never draws. */
  const titleOf = (node: TreeNode): string =>
    nodeTooltip(display, {
      name: node.name,
      years: node.years,
      age: node.age,
      ageText: ageTextOf(node),
      place: node.place,
      address: node.address,
      kinship: opts.kinshipOf?.(node),
      living: node.living,
      livingLabel: livingLabelOf(node),
      livingName: display.privacyLiving && node.living ? opts.livingNameOf?.(node) : undefined,
    });
  return { display, hasPhoto, dispOf, fitDates, titleOf };
}

export function buildFanChart(
  root: TreeNode,
  shape: FanShape,
  opts: FanChartOptions = {},
): FanChart {
  const maxGen = opts.maxGen ?? DEFAULT_MAX_GEN;
  const photoRings = opts.photoRings ?? DEFAULT_PHOTO_RINGS;
  const { display, hasPhoto, dispOf, fitDates, titleOf } = fanResolvers(opts);

  // 1. Walk ancestors into positioned slots (positions are unique, so pedigree
  //    collapse repeats a person rather than being deduped).
  const placed: Placed[] = [];
  // Where the rings themselves run out: the chart can only draw so many, and an
  // ancestry deeper than that was being dropped in silence. Counted here the
  // same way the generation limit counts its own cut (TreeNode.hidden), so the
  // outermost ring carries the same "+N" marker either way.
  const couple = !!opts.partner;
  const cutByRings = new Map<string, number>();
  (function walk(node: TreeNode, gen: number, slot: number) {
    placed.push({ node, gen, slot });
    if (gen >= maxGen) {
      const cut = countTreePeople(node);
      if (cut > 0) cutByRings.set(`${gen}:${slot}`, cut);
      return;
    }
    const [father, mother] = splitParents(node.children);
    if (father) walk(father, gen + 1, slot * 2);
    if (mother) walk(mother, gen + 1, slot * 2 + 1);
  })(root, 0, 0);
  if (opts.partner) {
    (function walkPartner(node: TreeNode, gen: number, slot: number) {
      placed.push({ node, gen, slot });
      if (gen >= maxGen) {
        const cut = countTreePeople(node);
        if (cut > 0) cutByRings.set(`${gen}:${slot}`, cut);
        return;
      }
      const [father, mother] = splitParents(node.children);
      if (father) walkPartner(father, gen + 1, slot * 2);
      if (mother) walkPartner(mother, gen + 1, slot * 2 + 1);
    })(opts.partner, 0, 1);
  }
  const usedMaxGen = placed.reduce((m, p) => Math.max(m, p.gen), 0);
  const fontRings = opts.fontRings ?? usedMaxGen;

  // 2. Inner radius per generation (root disk + cumulative ring widths; the
  //    outermost ring is deepened for its radial labels). Text-only rings taper
  //    with depth so deep charts stay compact without crowding the short names.
  const ringW = (g: number) => {
    const base = g <= photoRings ? PHOTO_RING_W : Math.max(58, RING_W - (g - photoRings - 1) * 6);
    // The outermost two rings (e.g. gen 9 & 10) both get the extra depth so the
    // second-to-last ring is as deep as the last — they carry the longest labels.
    const deepened = g > photoRings && g >= usedMaxGen - 1;
    return base + (deepened ? LAST_RING_EXTRA : 0);
  };
  // Reserve a collar lane before every ancestor ring when a marriage field is on,
  // so each couple's label has its own band between them and their child.
  const showMarriage = display.showMarriageDate || display.showMarriagePlace;
  const collarW = showMarriage ? COLLAR_W : 0;
  const rInnerOf: number[] = [0];
  let acc = ROOT_R;
  for (let g = 1; g <= maxGen; g++) {
    acc += collarW;
    rInnerOf[g] = acc;
    acc += ringW(g);
  }
  const rMax = Math.max(usedMaxGen === 0 ? ROOT_R : rInnerOf[usedMaxGen] + ringW(usedMaxGen), opts.radius ?? 0);
  const cx = rMax;
  const cy = rMax;

  // 3. Sweep geometry, centred on the upward vertical (notch at the bottom) —
  //    or the arc the caller asked for.
  const sweep = opts.arc?.sweep ?? (shape === "circle" ? TAU : (FAN_DEG / 360) * TAU);
  const start = opts.arc?.start ?? -HALF - sweep / 2;

  const segments: FanSegment[] = placed.map(({ node, gen, slot }) => {
    // Deep rings get a smaller, lighter-weight label so the cramped deep rings stay
    // legible without dominating: from LIGHT_FROM outward, plus the outermost two
    // rings of any chart; the very last ring is smaller still.
    const light = gen > 0 && (gen >= LIGHT_FROM || gen >= fontRings - 1);
    const fontScale = gen > 0 && gen === fontRings ? 0.7 : light ? 0.82 : 1;
    const fontPx = (FONT_BY_GEN[Math.min(gen, FONT_BY_GEN.length - 1)] ?? 6.5) * fontScale;
    const lineGap = round(fontPx * 1.22);

    if (gen === 0) {
      if (couple) {
        const side = slot === 0 ? "left" : "right";
        const label = rootLabel(fitDates(dispOf(node), node, ROOT_DATES_ROOM * 0.55, fontPx), fontPx, false, true);
        const lx = round(cx + (side === "left" ? -1 : 1) * (ROOT_R * 0.45));
        return {
          key: `0:${slot}`,
          node,
          gen,
          slot,
          title: titleOf(node),
          d: halfCirclePath(cx, cy, ROOT_R, side),
          x: lx,
          y: cy,
          lines: label.lines,
          fontPx: label.fontPx,
          curved: false,
          labelTransform: `translate(${lx},${round(cy)})`,
          badge: { x: lx, y: round(cy - ROOT_R * 0.65) },
        };
      }
      // With a photo it sits in the upper half of the centre disk and the name
      // goes beneath; without one the name is centred in the disk.
      const showPhoto = hasPhoto(node);
      const label = rootLabel(fitDates(dispOf(node), node, ROOT_DATES_ROOM, fontPx), fontPx, showPhoto);
      return {
        key: "0:0",
        node,
        gen,
        slot,
        title: titleOf(node),
        d: circlePath(cx, cy, ROOT_R),
        x: cx,
        y: cy,
        lines: label.lines,
        fontPx: label.fontPx,
        curved: false,
        labelTransform: `translate(${round(cx)},${round(showPhoto ? cy + 4 : cy)})`,
        photo: showPhoto ? { size: 42, cx, cy: round(cy - 32), rot: 0 } : undefined,
        badge: { x: cx, y: round(cy + (showPhoto ? ROOT_R - 13 : -ROOT_R + 13)) },
      };
    }

    // Drop the place on deep rings, then the lifespan deeper still, so level 7+
    // never exceeds two lines.
    const disp = dispOf(node);
    const genDisp: NodeDisplay =
      gen >= NAME_ONLY_FROM
        ? { ...disp, years: undefined, place: undefined }
        : gen >= TWO_LINE_FROM
          ? { ...disp, place: undefined }
          : disp;

    const count = 2 ** (couple ? gen + 1 : gen);
    const delta = sweep / count;
    const a0 = start + slot * delta;
    const a1 = a0 + delta;
    const mid = (a0 + a1) / 2;
    const w = ringW(gen);
    const rIn = rInnerOf[gen];
    const rOut = rIn + w;
    const rMid = (rIn + rOut) / 2;

    // Curve the lines along the arc while the wedge is wider (along the arc) than
    // it is deep; switch to straight radial text once the rings get narrow.
    const curved = rMid * delta >= w * 0.95;
    // Curved (tangential) labels: a fan never flips (its labels stay continuous
    // across the slight dip below the horizontal); a full circle flips its bottom
    // half so those labels aren't upside-down. Radial labels flip on the left half
    // so their outward-reading text stays upright.
    // The circle's bottom half reads "upside down": labels flip, the line stack
    // reverses (so the name stays visually on top), and photos rotate 180°.
    const lowerHalf = shape === "circle" && Math.sin(mid) > 0;
    const flip = curved ? lowerHalf : Math.cos(mid) < 0;
    const photo = gen <= photoRings && hasPhoto(node) ? photoBox(cx, cy, rIn, w, delta, mid, lowerHalf) : undefined;

    // The "+N" / "→" marker rides the outer corner the label ends at — the
    // labels are centred on the mid-angle, where the marker used to sit right
    // across the name. `flip` says which angular side the last line is on: the
    // rotated label frame's +y runs with increasing angle, and flipping it turns
    // that around. The pill's half-width is held inside the wedge; a wedge too
    // narrow to hold it keeps it centred, which is where it always was.
    const rBadge = rOut - 8;
    const off = Math.max(0, delta / 2 - BADGE_HALF_W / rBadge);
    const badgeMid = mid + (flip ? -off : off);

    const base: Pick<FanSegment, "key" | "node" | "gen" | "slot" | "title" | "d" | "x" | "y" | "photo" | "badge" | "outerBadge" | "hidden" | "fontPx" | "light"> = {
      key: `${gen}:${slot}`,
      node,
      gen,
      slot,
      title: titleOf(node),
      d: sectorPath(cx, cy, rIn, rOut, a0, a1),
      x: cx + rMid * Math.cos(mid),
      y: cy + rMid * Math.sin(mid),
      photo,
      fontPx,
      light,
      badge: { x: round(cx + (rIn + 12) * Math.cos(mid)), y: round(cy + (rIn + 12) * Math.sin(mid)) },
      outerBadge: { x: round(cx + rBadge * Math.cos(badgeMid)), y: round(cy + rBadge * Math.sin(badgeMid)) },
      hidden: cutByRings.get(`${gen}:${slot}`),
    };

    if (curved) {
      // Curved rings split the name into given / surname lines, wrapping a long
      // given name onto extra lines so it never overflows the arc. The line gap
      // tightens if needed so every line stays inside the ring.
      const { lo: bandLo, hi: bandHi, mid: centre } = labelBand(rIn, rOut, photo);
      // On the wide inner rings (gen 1–3), keep the name on a single line when both
      // the lifespan and place are shown — otherwise the given/surname split would
      // push the label to four lines and crowd the ring.
      const splitName = !(gen <= 3 && !!genDisp.years && !!genDisp.place);
      const texts = curvedTexts(fitDates(genDisp, node, centre * delta - 4, fontPx), centre * delta, fontPx, splitName);
      const n = texts.length;
      const gap = Math.min(lineGap, (bandHi - bandLo - 2) / Math.max(n, 1));
      return {
        ...base,
        curved: true,
        lines: texts.map((l, i) => ({
          ...l,
          // Outermost line first; in the circle's bottom half the stack reverses so
          // the name still ends up visually on top.
          arc: arcPath(cx, cy, centre + (flip ? -1 : 1) * ((n - 1) / 2 - i) * gap, a0, a1, flip),
        })),
      };
    }

    // Straight radial text: the name reads outward (using ring depth, not arc
    // width), with the lifespan beneath. A full name too long for the ring depth
    // is split onto given / surname lines so it wraps instead of overflowing.
    // Rotate to point outward, flipped to read upright on the left half. Deep rings
    // drop the place, then the lifespan, via `genDisp` (so ring 8+ is name-only).
    // The band starts outside the photo, so the outward-reading name begins
    // where the face ends instead of running over it.
    const band = labelBand(rIn, rOut, photo);
    const tooLong = genDisp.name.length * fontPx * 0.5 > band.depth;
    const texts = labelTexts(fitDates(genDisp, node, band.depth, fontPx), tooLong);
    const n = texts.length;
    // Lines stack tangentially within the rotated frame — tighten the gap so they
    // fit the wedge's angular width.
    const gap = Math.min(lineGap, Math.max(1, (band.mid * delta - 2) / n));
    let deg = (mid * 180) / Math.PI;
    if (flip) deg += 180;
    const ax = cx + band.mid * Math.cos(mid);
    const ay = cy + band.mid * Math.sin(mid);
    return {
      ...base,
      curved: false,
      labelTransform: `translate(${round(ax)},${round(ay)}) rotate(${round(deg)})`,
      lines: texts.map((l, i) => ({ ...l, dy: round((i - (n - 1) / 2) * gap) })),
    };
  });

  // Marriage collars: a thin band in the reserved lane just inside each couple's
  // (the parents') ring, centred under husband + wife. Drawn only when a marriage
  // field is shown and the child's parents occupy the next ring. The place drops
  // when it won't fit, and the whole label is skipped if even the year overflows.
  const marriages: FanMarriage[] = [];
  if (showMarriage) {
    for (const { node, gen, slot } of placed) {
      // A band is drawn under every couple that has a parent ring above them, even
      // with no recorded marriage (a gray placeholder); the year / place is added
      // on top only when recorded, not redacted, and it fits the arc.
      if (node.children.length === 0 || gen >= maxGen || gen + 1 > usedMaxGen) continue;
      const delta = sweep / 2 ** (couple ? gen + 1 : gen);
      const a0 = start + slot * delta;
      const a1 = a0 + delta;
      const mid = (a0 + a1) / 2;
      // The collar lane sits at the inner edge of the parents' ring.
      const rOut = rInnerOf[gen + 1];
      const rIn = rOut - collarW;
      const rMid = (rIn + rOut) / 2;
      const parentGen = gen + 1;
      const baseFont = FONT_BY_GEN[Math.min(parentGen, FONT_BY_GEN.length - 1)] ?? 6.5;
      const fields = { date: display.showMarriageDate, place: display.showMarriagePlace, full: display.fullDates };
      // A full circle flips its bottom half so the label isn't upside-down.
      const flip = shape === "circle" && Math.sin(mid) > 0;
      // The root's-parents collar in a circle spans the whole 360°, where a0 ≡ a1
      // and a normal sector/arc degenerates — draw a full ring + full-circle baseline.
      const full = a1 - a0 >= TAU - 1e-6;
      const overflows = (s: string, font: number, r: number) => s.length * font * 0.5 > r * delta;
      const lineAt = (text: string, r: number) => ({
        text,
        arc: full ? circleBaseline(cx, cy, r) : arcPath(cx, cy, r, a0, a1, flip),
        approx: marriageApprox(node.marriage, text),
      });

      let lines: { text: string; arc: string; approx?: YearsApprox }[] = [];
      let fontPx = round(Math.min(baseFont * 0.82, collarW * 0.55));

      // Redacting the living hides a couple's own label when one of them is
      // living — see MarriageInfo.living — and only then: the collar is the
      // parents' wedding, and a living child is no reason to hide it. The band
      // still draws, blank, so the ring spacing doesn't shift between a
      // private couple and a known one.
      const redactMarriage = display.privacyLiving && !!node.marriage?.living;
      if (node.marriage && !redactMarriage) {
        const { year, place } = node.marriage;
        // Deep rings stack the year over the place on two concentric lines (the arc
        // is too short for one line) when both are selected and recorded.
        if (parentGen >= MARRIAGE_TWO_LINE_FROM && fields.date && fields.place && year && place) {
          const twoFont = round(Math.min(baseFont * 0.82, collarW * 0.4));
          const gap = twoFont * 1.08;
          const dateText = formatMarriage(node.marriage, { ...fields, place: false }, display.privacyLiving)!;
          if (!overflows(dateText, twoFont, rMid + gap / 2) && !overflows(place, twoFont, rMid - gap / 2)) {
            fontPx = twoFont;
            // Date outer, place inner — reversed in the circle's bottom half so the
            // date stays visually on top.
            const ord = flip ? -1 : 1;
            lines = [lineAt(dateText, rMid + (ord * gap) / 2), lineAt(place, rMid - (ord * gap) / 2)];
          }
        }
        // Otherwise one line; if "year, place" won't fit, fall back to the date
        // alone (when shown), else leave the band as a bare placeholder.
        if (!lines.length) {
          let text = formatMarriage(node.marriage, fields, display.privacyLiving);
          if (text && overflows(text, fontPx, rMid) && fields.date && fields.place) {
            text = formatMarriage(node.marriage, { ...fields, place: false }, display.privacyLiving);
          }
          // A whole date too long for the arc gives way to its year.
          if (text && overflows(text, fontPx, rMid) && fields.date && fields.full) {
            text = formatMarriage(node.marriage, { date: true, place: false }, display.privacyLiving);
          }
          if (text && !overflows(text, fontPx, rMid)) lines = [lineAt(text, rMid)];
        }
      }

      const d = full ? donutPath(cx, cy, rIn, rOut) : sectorPath(cx, cy, rIn, rOut, a0, a1);
      marriages.push({ key: `m:${gen}:${slot}`, d, lines, fontPx });
    }
  }

  return {
    segments,
    marriages,
    cx,
    cy,
    r0: ROOT_R,
    rootKey: "0:0",
    maxGen,
    rings: usedMaxGen,
    width: 2 * rMax + PAD * 2,
    height: 2 * rMax + PAD * 2,
  };
}

/** The label lines for a person: given/surname split when there's arc room
 *  (`split`), else the full name on one line — with the lifespan, then any place,
 *  beneath. `disp` already reflects which fields the settings show. */
export function labelTexts(disp: NodeDisplay, split: boolean): FanText[] {
  const names = split ? nameLines(disp.name) : [disp.name];
  return [
    ...names.map((text) => ({ text, kind: "name" as const })),
    ...(disp.years ? [{ text: disp.years, kind: "years" as const, approx: disp.yearsApprox }] : []),
    ...(disp.place ? [{ text: disp.place, kind: "years" as const }] : []),
  ];
}

/** Width of a lifespan glyph as a share of the ring's font: the monospace
 *  face, set at 0.85 of the name size (see FanChartBody). */
const YEAR_CHAR = 0.6 * 0.85;
/** The room a lifespan line has in the centre disk, where it sits below the
 *  middle and the disk is already narrowing. */
export const ROOT_DATES_ROOM = (ROOT_R - 5) * 1.7;

/** Smallest share of its ring font the centre disk's label may shrink to. */
const ROOT_MIN_SCALE = 0.7;

/**
 * The centre disk's label, fitted inside the circle: the given names
 * word-wrapped above the surname, then lifespan and place — every line checked
 * against the disk's width at the height it sits (a line near the rim has less
 * room than one through the middle). Wraps tighter first, and only shrinks the
 * type when wrapping alone can't make it fit. With a photo the lines run
 * downward from just below the centre; without, they are centred on it.
 */
export function rootLabel(
  disp: NodeDisplay,
  fontPx: number,
  photo: boolean,
  half = false,
): { lines: (FanText & { dy: number })[]; fontPx: number } {
  const parts = disp.name.trim().split(/\s+/).filter(Boolean);
  const surname = parts.length > 1 ? parts[parts.length - 1] : undefined;
  const given = surname ? parts.slice(0, -1) : parts;
  const rText = ROOT_R - 5; // keep clear of the disk's outline
  // Width estimates: the bold name, and the monospace lifespan/place set at
  // 0.85 of the name size.
  const nameChar = 0.56;
  const yearChar = YEAR_CHAR;

  const place = (f: number, wrapW: number) => {
    const gap = round(f * 1.22);
    const texts: FanText[] = [
      ...[...wrapWords(given, wrapW, f * nameChar), ...(surname ? [surname] : [])].map((text) => ({
        text,
        kind: "name" as const,
      })),
      ...(disp.years ? [{ text: disp.years, kind: "years" as const, approx: disp.yearsApprox }] : []),
      ...(disp.place ? [{ text: disp.place, kind: "years" as const }] : []),
    ];
    const m = texts.length;
    const lines = texts.map((l, i) => ({
      ...l,
      dy: photo ? round(i * gap) : round((i - (m - 1) / 2) * gap),
    }));
    // The label's own offset from the centre (see labelTransform: +4 with a photo).
    const base = photo ? 4 : 0;
    const fits = lines.every((l) => {
      // Baseline at dy; the glyphs reach ~0.75 f above it and ~0.25 f below.
      const y = base + l.dy;
      const far = Math.max(Math.abs(y - f * 0.75), Math.abs(y + f * 0.25));
      if (far >= rText) return false;
      const chord = Math.sqrt(rText * rText - far * far);
      const room = half ? Math.max(0, chord - 8) : 2 * chord;
      return l.text.length * f * (l.kind === "name" ? nameChar : yearChar) <= room;
    });
    return { lines, fits };
  };

  const shares = half ? [0.85, 0.7, 0.55] : [1.6, 1.3, 1.0];
  for (let s = 1; s > ROOT_MIN_SCALE + 1e-9; s -= 0.05) {
    for (const share of shares) {
      const tried = place(fontPx * s, rText * share);
      if (tried.fits) return { lines: tried.lines, fontPx: round(fontPx * s) };
    }
  }
  // Nothing fits (a very long single word): the smallest, tightest try.
  return { lines: place(fontPx * ROOT_MIN_SCALE, rText * (half ? 0.55 : 1)).lines, fontPx: round(fontPx * ROOT_MIN_SCALE) };
}

/** Curved-ring label lines: by default the surname on its own line with the given
 *  name(s) word-wrapped to the arc width above it; with `splitName` false the whole
 *  name wraps as one block (so it stays on one line when the ring is wide). The
 *  lifespan and any place follow beneath. */
export function curvedTexts(
  disp: NodeDisplay,
  availWidth: number,
  fontPx: number,
  splitName = true,
): FanText[] {
  const parts = disp.name.trim().split(/\s+/).filter(Boolean);
  const surname = splitName && parts.length > 1 ? parts[parts.length - 1] : undefined;
  const given = surname ? parts.slice(0, -1) : parts;
  const names = [...wrapWords(given, availWidth, fontPx * 0.52), ...(surname ? [surname] : [])];
  return [
    ...names.map((text) => ({ text, kind: "name" as const })),
    ...(disp.years ? [{ text: disp.years, kind: "years" as const, approx: disp.yearsApprox }] : []),
    ...(disp.place ? [{ text: disp.place, kind: "years" as const }] : []),
  ];
}

/** A label line before it is placed on the ring. */
export type FanText = Pick<FanLine, "text" | "kind" | "approx">;

/** Greedily pack words into lines no wider than `availWidth` (estimated). */
function wrapWords(words: string[], availWidth: number, charPx: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && next.length * charPx > availWidth) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

/** A photo box for an inner wedge, rotated so it aligns with the ring (bottom
 *  edge along the arc), sitting before the name. Undefined when too narrow. */
export function photoBox(
  cx: number,
  cy: number,
  rIn: number,
  width: number,
  delta: number,
  mid: number,
  lowerHalf: boolean,
): { size: number; cx: number; cy: number; rot: number } | undefined {
  const rGuess = rIn + width * 0.26;
  const arc = rGuess * delta;
  const size = Math.min(width * 0.38, arc * 0.7, 46);
  if (size < 24) return undefined;
  const rPhoto = rIn + size / 2 + 8;
  // Bottom edge along the arc tangent → top points outward. In the circle's bottom
  // half that would land upside-down, so rotate a further 180° to keep it upright.
  const rot = (((((mid * 180) / Math.PI + 90 + (lowerHalf ? 180 : 0)) % 360) + 360) % 360);
  return {
    size: round(size),
    cx: round(cx + rPhoto * Math.cos(mid)),
    cy: round(cy + rPhoto * Math.sin(mid)),
    rot: round(rot),
  };
}

/** The radial band a wedge's label may use: the ring, less the photo sitting at
 *  its inner edge. Both label shapes read it, so a name never lands across a
 *  face — the curved lines stack inside the band, the radial ones read outward
 *  from its inner edge. */
export function labelBand(
  rIn: number,
  rOut: number,
  photo?: { size: number },
): { lo: number; hi: number; mid: number; depth: number } {
  const lo = photo ? rIn + photo.size + 14 : rIn + 8;
  const hi = rOut - 8;
  return { lo, hi, mid: (lo + hi) / 2, depth: hi - lo };
}

/** A curved text baseline spanning a wedge at radius `r`, mirrored about the
 *  vertical: left→right on the right half, reversed on the left half. */
export function arcPath(cx: number, cy: number, r: number, a0: number, a1: number, flip: boolean): string {
  const pt = (a: number) => `${round(cx + r * Math.cos(a))},${round(cy + r * Math.sin(a))}`;
  // Large-arc flag must follow the span: the root's-parents collar wraps the whole
  // sweep (>180°), where a hardcoded 0 would draw the minor arc through the notch.
  const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
  return flip
    ? `M${pt(a1)} A${round(r)},${round(r)} 0 ${large} 0 ${pt(a0)}`
    : `M${pt(a0)} A${round(r)},${round(r)} 0 ${large} 1 ${pt(a1)}`;
}

/** Annular sector between two radii and two angles (PAD-relative coords). */
export function sectorPath(cx: number, cy: number, rIn: number, rOut: number, a0: number, a1: number): string {
  const large = a1 - a0 >= Math.PI ? 1 : 0;
  const p = (r: number, a: number) => `${round(cx + r * Math.cos(a))},${round(cy + r * Math.sin(a))}`;
  return (
    `M${p(rOut, a0)} A${round(rOut)},${round(rOut)} 0 ${large} 1 ${p(rOut, a1)} ` +
    `L${p(rIn, a1)} A${round(rIn)},${round(rIn)} 0 ${large} 0 ${p(rIn, a0)} Z`
  );
}

/** Full circle (the root disk), drawn as two semicircle arcs. */
export function circlePath(cx: number, cy: number, r: number): string {
  return (
    `M${round(cx - r)},${round(cy)} ` +
    `A${round(r)},${round(r)} 0 1 1 ${round(cx + r)},${round(cy)} ` +
    `A${round(r)},${round(r)} 0 1 1 ${round(cx - r)},${round(cy)} Z`
  );
}

/** Left or right semicircle of the centre disk, for a couple at the root. */
export function halfCirclePath(cx: number, cy: number, r: number, side: "left" | "right"): string {
  const sweep = side === "right" ? 1 : 0;
  return `M${round(cx)},${round(cy - r)} A${round(r)},${round(r)} 0 0 ${sweep} ${round(cx)},${round(cy + r)} Z`;
}

/** A full-circle text baseline starting at the bottom and running clockwise, so a
 *  `<textPath>` at 50% lands centred at the top (the circle chart's root collar). */
export function circleBaseline(cx: number, cy: number, r: number): string {
  return (
    `M${round(cx)},${round(cy + r)} ` +
    `A${round(r)},${round(r)} 0 1 1 ${round(cx)},${round(cy - r)} ` +
    `A${round(r)},${round(r)} 0 1 1 ${round(cx)},${round(cy + r)}`
  );
}

/** A full annular ring (donut) between two radii — the circle chart's root collar
 *  band. Outer circle clockwise, inner counter-clockwise, so the hole is cut out. */
export function donutPath(cx: number, cy: number, rIn: number, rOut: number): string {
  const ring = (r: number, sweep: 0 | 1) =>
    `M${round(cx - r)},${round(cy)} ` +
    `A${round(r)},${round(r)} 0 1 ${sweep} ${round(cx + r)},${round(cy)} ` +
    `A${round(r)},${round(r)} 0 1 ${sweep} ${round(cx - r)},${round(cy)} Z`;
  return `${ring(rOut, 1)} ${ring(rIn, 0)}`;
}

export function round(n: number): number {
  return Math.round(n * 100) / 100;
}
