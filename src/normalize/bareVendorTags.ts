import type { GedNode } from "../gedcom/types";
import { extensionFormOf, vendorTagInfo } from "../gedcom/vendorTags";
import { allowsChild } from "../tools/conformance/allows";
import { standardHomeOf, vendorTagToStandard } from "../tools/vendorToStandard";
import type { NormChange } from "./types";

/**
 * Restate the bare vendor tags of an incoming file (MacFamilyTree's `NOBI`,
 * `LATR`, `DEED`, `PRIV`…) that the main's dialect does not write, so a merge
 * never brings the main a kind of non-compliance it does not have — and a
 * strict target (`keep` empty) none at all. A tag with a standard home where
 * it stands is moved there (`PRIV` → `RESN`, `SECG` into the `GIVN`; see
 * `vendorTagToStandard`); any other line takes its extension form
 * (`extensionFormOf`: `ILL` → `_MEDC`, `NOBI` → `_NOBI`). A line the version
 * itself allows where it stands is not a vendor tag there and stays, as do
 * the tags in `keep`. Mutates `records`; returns one change per line.
 */
export function settleBareVendorTags(
  records: GedNode[],
  version: "5.5.1" | "7.0",
  keep: ReadonlySet<string>,
): NormChange[] {
  const changes: NormChange[] = [];
  for (const rec of records) {
    if (rec.tag === "HEAD" || rec.tag === "TRLR") continue;
    const found = new Map<string, GedNode[]>();
    const path: string[] = [];
    const visit = (node: GedNode) => {
      path.push(node.tag);
      for (const c of node.children) {
        if (!c.tag.startsWith("_") && !keep.has(c.tag) && vendorTagInfo(c.tag) && !allowsChild(version, path, c.tag)) {
          const lines = found.get(c.tag);
          if (lines) lines.push(c);
          else found.set(c.tag, [c]);
        }
        visit(c);
      }
      path.pop();
    };
    visit(rec);
    for (const [tag, lines] of found) {
      const home = standardHomeOf(tag);
      if (home === "privacy" || home === "given") {
        const n = vendorTagToStandard(rec, tag, version, undefined);
        for (let i = 0; i < n; i++) changes.push({ before: `${rec.tag}.${tag}`, after: `${rec.tag}.${home === "privacy" ? "RESN" : "NAME.GIVN"}` });
      }
      // What has no standard home here — or was not settled there — keeps its
      // meaning as an extension.
      const to = extensionFormOf(tag);
      for (const line of lines) {
        if (!stillHolds(rec, line)) continue;
        line.tag = to;
        changes.push({ before: `${rec.tag}.${tag}`, after: `${rec.tag}.${to}` });
      }
    }
  }
  return changes;
}

/** Whether `line` is still somewhere below `node` with its own tag. */
function stillHolds(node: GedNode, line: GedNode): boolean {
  return node.children.some((c) => c === line || stillHolds(c, line));
}
