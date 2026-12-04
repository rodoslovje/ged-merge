import { createContext, useContext } from "react";
import type { GedNode } from "../../gedcom/types";

// A photo of an event — the wedding, the obituary beside a burial — is added
// from the event's own row. Picking the file and writing the link belong to
// the Edit view, and this carries them there without drilling props through
// the event-list components, as ResearchContext does.

export interface EventMediaApi {
  /** Whether the file's format has a media link under `node` (an event). */
  canAddTo: (node: GedNode) => boolean;
  /** Open the media picker to add photos to `node`. */
  addTo: (node: GedNode) => void;
}

const EventMediaContext = createContext<EventMediaApi | null>(null);

export const EventMediaProvider = EventMediaContext.Provider;

/** null outside the Edit view: the merge's read-only rows add nothing. */
export function useEventMedia(): EventMediaApi | null {
  return useContext(EventMediaContext);
}
