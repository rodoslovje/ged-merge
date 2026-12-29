/**
 * In-place mutation helpers for the Edit mode.
 *
 * Each helper mutates an individual's raw `GedNode` tree directly — the same
 * tree `serializeGedcom` walks — so edits round-trip with minimal diffs. After
 * mutating, call `rebuildIndividual` to re-derive the typed `Individual` (and
 * update `dataset.individuals`) without rebuilding the whole dataset.
 *
 * Split by concern: `shared` (canonical child orders + generic node/record
 * plumbing), `events`, `names`, `family` (structure/links), `records`
 * (record-level notes & links), `media`, `sources`, `cache` (lazy
 * media/source indexes + typed-model rebuilds). This barrel is the module's
 * public API — import from `../gedcom/edit`, not the individual files.
 */

export {
  EVENT_CHILD_ORDER, FAM_CHILD_ORDER, INDI_CHILD_ORDER, NAME_CHILD_ORDER,
  EDITABLE_LINK_TAGS, EVENT_LINK_TAG, clearEventAuditStamps, insertGrouped, insertOrdered, insertRecord, insertRecordAt, insertRecordsAt, insertRecords, markEventTouched, nextXref, noteInsertedXref, forgetXrefCache, recordPosition, removeRecordsByXref,
} from "./shared";

export {
  applyEventNodeUpdate, setEventField, setEventFieldAtIndex, changeEventTagAtIndex,
  removeEventAtIndex, restoreEvent, addEventField, addEventNode,
  setFamilyEventField, changeFamilyEventTag, addFamilyEventNode, removeFamilyEvent,
  copyEventToIndividual, copyEventToFamily, individualCopyBlock, familyCopyBlock,
} from "./events";
export type { EventFieldUpdate, CopyEventBlock } from "./events";

export {
  setName, setNickname, setMarriedName, setAdditionalName, ensurePrimaryName,
  foldAdditionalNameToMarnm, addAdditionalName, removeAdditionalName, setSex, setSexFromGivenName,
  writeNameValue,
} from "./names";
export type { NameVariantUpdate } from "./names";

export {
  addIndividual, addFamily, addParent, addPartner, addChild,
  connectExistingParent, connectExistingPartner, connectExistingChild, impossibleRelatives,
  pruneDegenerateFamily, detachSpouseRole, detachChildFromFamily,
  removeIndividual, removeFamily, foldFamily, familyPointerHolders, familiesNaming, familyMembers, RECORD_OWN_TAGS,
  pruneRecordsLeftBehind, recordsLeftBehind, pointersHeld, addFamilyLink, setFamilySpouse, addFamilyChild,
} from "./family";
export { familiesScope, individualsScope, pointerScope, reindexRecord, withPointerIndex } from "./pointerIndex";

export { setNotes, setFamilyNotes, setIndividualLinks, setFamilyLinks, recordLinkTag, setFsIds, retagFsIds, removeExid, preferredFsIdTag, type FsIdTag } from "./records";

export {
  addAssociation,
  removeAssociation,
  moveAssociation,
  writeAssociation,
  canWriteNameOnly,
  canWriteEventAssociation,
  canWriteFamilyAssociation,
  setAssociationNotes,
} from "./assoc";
export type { AssociationSpec } from "./assoc";

export {
  noteCtx, applyNoteRefs, setSharedNoteText, setSharedNotePrivate,
  removeNoteRecordIfOrphaned, countNoteRefs, rebuildNoteReferrers,
} from "./notes";
export type { SharedNoteChange, SharedNoteCtx } from "./notes";

export {
  createMediaRecord, mediaTitleLine, writeMediaTitle, findSharedMediaByFile, attachInlineMedia, attachMediaPointer,
  removeMediaAt, removeMediaLinkByUrl, setMediaLinkUrl, reorderMedia, setMediaInfo, mediaInfoOffered, setCropRegion, pruneUnreferencedMedia,
} from "./media";
export type { MediaInfoFields } from "./media";

export {
  createSourceRecord, sourceFieldTag, keepsSourceTag, keepsFlatCoverage, sourceCoverageShape, statesCoverage, writesIdAsCallNumber, settleSourceFields, sourceWriteVersion, titleWithPeriodical, createRepoRecord, addObjeToSource, attachSourceCitation, linkPageMedia,
  updateSourceCitation, removeSourceCitationAtIndex, pruneUnreferencedSource,
  setSourceRecordFields, sourceRecordEditFields, setRepoRecordFields, repoRecordEditFields,
  SOUR_TRAILING_TAGS, SOUR_FIELD_TRAILING, sourceCitationNodes, setCitationQuay, hangAgencyUnderData,
} from "./sources";
export type { EditSourceFields, EditRepoFields, NewSourceFields, NewCitation } from "./sources";

export { bumpContentVersion, bumpSourceCacheVersion, contentStamp, getMediaAndSourceCtx, getSourceLookup, memoOnContent, rebuildIndividual, rebuildFamily, rebuildReferrers } from "./cache";

export { clearPlaceGov, formatCoordValue, setPlaceCoord } from "./geo";

export {
  researchRecords, researchIndex, researchNotesOn, researchNotesUnder,
  fileResearchNote, unfileResearchNote, createResearchNote, writeResearchNote,
} from "./research";
export type { FiledNote, ResearchFields } from "./research";
