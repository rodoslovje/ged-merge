import { createContext, useContext } from "react";
import type { Family, GedNode } from "../../gedcom/types";
import type { MediaAddress, MediaRef } from "../../gedcom/media";
import type { MediaRefContext } from "../MediaViewer";

// A photo of an event — the wedding, the obituary beside a burial — is added
// from the event's own row. Picking the file and writing the link belong to
// the Edit view, and this carries them there without drilling props through
// the event-list components, as ResearchContext does.

export interface EventMediaApi {
  /** Whether the file's format has a media link under `node` (an event). */
  canAddTo: (node: GedNode) => boolean;
  /** Open the media picker to add photos to `node`. */
  addTo: (node: GedNode) => void;
  /** Show the photos of `node` (an event) in the viewer, opened on the one
   *  at `start` when given. */
  openOn: (node: GedNode, start?: MediaAddress) => void;
  /** The local media files linked on `node` (an event), in viewer order. */
  refsOn: (node: GedNode) => MediaRef[];
  /** Take the photo `ref` (one of `refsOn(node)`) off the event `node`, after
   *  asking. A link to the same photo on the record itself stays. */
  removeFrom: (node: GedNode, ref: MediaRef) => void;
  /** Open the media picker to add photos to a family itself. */
  addToFamily: (fam: Family) => void;
  /** What a family's own strip of photos needs: the viewer's edit context,
   *  and removing and reordering them. */
  familyStrip: (fam: Family) => {
    refCtx: MediaRefContext;
    onDelete: (addr: MediaAddress & Pick<MediaRef, "alsoAt">) => void;
    onReorder: (from: number, to: number) => void;
  };
}

const EventMediaContext = createContext<EventMediaApi | null>(null);

export const EventMediaProvider = EventMediaContext.Provider;

/** null outside the Edit view: the merge's read-only rows add nothing. */
export function useEventMedia(): EventMediaApi | null {
  return useContext(EventMediaContext);
}
