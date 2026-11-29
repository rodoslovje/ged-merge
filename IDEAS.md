# Project Ideas & TODO

A running list of ideas, features, and todos for ged-merge. Done items are removed
on each cleanup (last: 2026-10-04) — history lives in the changelog and git log.

## Priority queue

The items most worth doing next, in rough order of payoff for real usage
(index-scale files, everyday editing).

1. **Living persons privacy (global setting)** — one Settings toggle that hides
   data of living persons throughout the app and in matching. *(The building
   blocks exist: a Tools-tab privacy action that strips living persons
   (`tools/privacy.ts`) and a per-chart/report "hide living people" display
   toggle; this folds them into one global setting that also reaches matching.)*
2. **Merge mode: media/photo field** — the deferred Phase C of the media
   feature: compare and merge each person's media links (OBJE) like other
   fields. `review/fields.ts` currently produces no media rows at all, so
   compare-file photos can only arrive via whole-person import.

## Bugs

### "One sheet" prints cut off on Android (reported 2026-07-31)

On Android (reported in Brave), choosing the **One sheet** print size does not
shrink the chart onto the page — it crops it. The system print *preview* shows
the whole diagram on one page correctly; the PDF that gets saved is cut.

Suspected cause: `printSheetSet` in `src/ui/exportSvg.ts` lays each sheet out at
an exact pixel size and pins the paper with `@page { size: <w>px <h>px;
margin: 0 }`, with `.gm-sheet { overflow: hidden }` and no shrink-to-fit. Chromium
on Android takes its page size from the Android print framework's paper picker
and does not honour a custom `@page size`, so the sheet div is laid out for a
page of one size and rasterized onto a page of another — and because the excess
is clipped rather than scaled, the difference shows up as a crop. That the
preview looks right while the saved PDF does not suggests the preview and the
final rasterization resolve the page box differently.

Worth checking before fixing: whether the same happens in Chrome for Android
(i.e. whether it is Chromium-wide or Brave-specific), and on iOS Safari.

Possible fixes: express the sheet in physical units (`mm`/`in`) instead of `px`
so it scales with whatever page the platform hands us; or drop `@page size`
entirely on mobile and let the sheet fill `100%` of the page box; or build the
PDF ourselves rather than going through the browser print pipeline.

## Features

### Shared-notes sharing UX (Phase C)

Pointer identity of shared notes now survives edits (2026-07-16); what's
missing is the UI that makes *sharing itself* visible and creatable:

- **"×N shared" badge** on a note chip whose record has more than one
  referrer, with a tooltip listing who else uses it and an "edits apply to
  all" hint on the first edit.
- **Detach action** — replace this person's pointer with an independent copy,
  for "change just my copy".
- **"Attach existing note" picker** in the + Add note flow (same pattern as
  Add Source / Add Media) — without it sharing can be preserved but never
  created in-app.
- Related small gaps: only the first NOTE on an event is surfaced/editable;
  merge's `copyNotes` with "incoming" replaces NOTE children wholesale and can
  orphan a main-side shared record.

### FamilySearch API integration (major feature)

FamilySearch is the one enrichment site that can never work through the public
relays: it sits behind a login and its pages are client-rendered. The official
platform API with OAuth2 solves both, and unlocks person-level linking.

- **Prerequisite (process, not code):** register GED Merge as a FamilySearch
  developer app (developer account + approval; the registered redirect URL is
  the hosted app origin) to obtain a client key.
- **Sign in with FamilySearch** in Settings — OAuth2 authorization-code + PKCE
  entirely in the browser; the token stays on the device and calls go directly
  browser → `api.familysearch.org` (CORS-enabled), no relay involved, so the
  no-backend / nothing-leaves-your-device model holds.
- **Source enrichment** — resolve ark record links (source descriptions,
  collection titles, citations) and catalog/film metadata through the API,
  feeding the same `ReshapeMeta` pipeline as Matricula/dLib (Organize sources
  "Fetch details" + Add Source).
- **FSID person linking** — individuals already carry FS Tree ids (`_FID`
  MacFamilyTree, `_FSFTID` RootsMagic), used today as an identity pre-match.
  With the API: resolve each FSID to the live Tree person, show a FamilySearch
  chip in Edit view (open on FS; current Tree name/vitals), detect stale ids
  (FS persons get merged/deleted), optionally pull the Tree person into the
  compare slot for a field-by-field merge like a compare file, and write the
  FSID back onto matched persons that lack one.

### Index hints: search indeks.rodoslovje.si per person (analysed 2026-11-16)

The one record-hint source no other program can offer. Today the index reaches
GED Merge only as a CSV the user exports by hand (`src/csv/giMatches.ts`); the
index API can be called straight from the browser instead.

- **Facts checked 2026-11-16** (index code in `../genealogical-index`):
  `https://indeks-api.rodoslovje.si/api/search/advanced/persons` is public (no
  login), answers `Access-Control-Allow-Origin: https://gedmerge.com`, takes
  `name`, `surname`, `date_of_birth`/`date_of_birth_to` (year range works),
  `place_of_birth`, death/burial equivalents, `contributor`, `source`
  (`all|tree|matricula|geneanet|military`), `limit`, `exact`; matching is fuzzy
  (trigram — "Novak" also finds "Novšak"). One call ≈ 2 s. Each hit carries
  `ext_id`, `contributor`, vitals, `parents_list` / `partners_list` (with the
  relatives' ext_ids) and `links` — the same fields as the CSV search export.
  Tree walking and pair-by-pair match detail are JWT-gated and not available.
- **REST, not MCP.** The same data is behind `/mcp` (stateless JSON-RPC,
  `MCP_MAX_CONCURRENT=4`), but a deterministic hint needs no model; plain GET
  is simpler and cacheable. MCP is for path 2 below.
- **Phase 1 — "Search the index" for one person.** A lookup action on the
  person card; a popover lists the hits ranked by the ordinary match score
  against this person, each with "Open in index" and "Compare" (loads the hits
  into the compare slot and opens that pair in Merge). Behind the existing
  "Look up details online" switch; sends only name + years (+ place if used),
  never the file.
- **Phase 2 — batch over branch ends.** People without parents (or a chosen
  branch / N generations from the start person), queried sequentially (≤ 2 in
  flight), cancelable, cached in IndexedDB by query; all hits become one
  incoming dataset → the normal match list. A server-side batch endpoint on the
  index would make this kinder to the API — the index is ours, so that is an
  option.
- **Phase 3 — hint badges** from the cache in Edit and on chart nodes.
- **Open points:** skip people the privacy rule treats as living (a name query
  still reveals interest); exclude the user's own contributor tree (a setting,
  or auto-detected when hits carry the person's own xref as `ext_id`); list
  `indeks-api.rodoslovje.si` in the Settings hint and the Privacy page.

### AI assistant with a local model + the index MCP (analysed 2026-11-16)

The index's `/mcp` endpoint (public, stateless, CORS open) lets an AI work the
index. Three ways to bring that together with the user's file:

1. **No AI** — the index hints above. Do first.
2. **AI inside GED Merge** — GED Merge as the host: an MCP client (JS SDK,
   `StreamableHTTPClientTransport`) to the index, its own read-only tools over
   the loaded file (person, parents, partners, children), and a local model
   through an OpenAI-compatible endpoint (Ollama needs
   `OLLAMA_ORIGINS=https://gedmerge.com`; LM Studio has a CORS switch). Output
   is a *proposal* reviewed in the normal merge view, never a direct write.
   Pitfalls: Chrome's Local Network Access prompt for a public page reaching
   localhost; Safari blocks it; 7–14B models are unreliable at multi-step tool
   calls (~14–32B Qwen-class needed). Opt-in like the online lookups.
3. **AI outside GED Merge** — Claude Desktop / LM Studio / Jan with the index
   MCP plus a small local stdio MCP bridge that reads the `.ged` from disk
   (could live in `ged-tools`); the AI writes its finds as a CSV in the
   index search-export format, which GED Merge already imports. Works with no
   GED Merge change. WebMCP (`navigator.modelContext`) would let the page
   expose tools itself, but is still experimental.

### Desktop app for Windows, macOS and Linux — Electron (analysed 2026-11-29)

GED Merge is a static `dist/` with no backend, so a desktop shell only has to
wrap it. The reason to do it is **CORS**, not "being an app": the PWA already
installs as its own window from Chrome/Edge on all three systems.

- **What a desktop build unlocks.** Requests no longer depend on the remote
  site sending CORS headers:
  - URL metadata (`src/normalize/urlMetadata.ts`) reads Matricula, sistory.si
    etc. directly instead of through the public relays (corsproxy.io …) —
    faster, more reliable, and the URL no longer passes a third party.
  - Geo sources that are unusable today because they send no CORS headers
    (see the notes in `src/geo/sources.ts`).
  - Direct reading of sites that are only outbound links now (Geneanet,
    Find a Grave, dLib).
  - Not solved by it: the sites' terms of use, logins (FamilySearch still
    needs OAuth) and rate limits. The web version keeps its limits, so each
    such feature needs a fallback or a "desktop only" label.
- **Electron, not Tauri.** The app is built and tested on Chromium (WebKit
  runs only the `@smoke` specs). Electron ships Chromium everywhere; Tauri
  means three engines (WebView2, WKWebView, WebKitGTK):
  - The File System Access API (`FileSystemFileHandle` for save-in-place, the
    media folder) does not exist in WebKit — under Tauri, saving and the
    media folder would be rewritten on native APIs.
  - Under Electron the main process adds the CORS headers for an allowlist of
    hosts, so `fetch` stays as it is, including inside `geo.worker`. Tauri's
    HTTP plugin is not directly reachable from workers.
  - WebKitGTK is noticeably weaker on 500k-person files.
  - The price is download size: about 100 MB against about 10 MB.
- **Shared code.** One codebase: the shell is a few hundred lines in
  `desktop/`, plus a small `src/platform/` layer answering "may I fetch past
  CORS?". React, the workers and IndexedDB run unchanged.
- **Steps.**
  1. Prototype (1–2 days): an Electron shell loading `dist/`. Check open/save
     of a GEDCOM, session restore from IndexedDB, the media folder (stored
     handles and their permissions are the part to verify) and a big file.
  2. CORS layer: host allowlist in the main process; `urlMetadata.ts` skips
     the relays on desktop.
  3. Service worker off in the desktop build; updates through
     `electron-updater`.
  4. CI: a GitHub Actions matrix (Windows, macOS, Linux) with
     `electron-builder`, producing NSIS / DMG / AppImage into GitHub Releases
     on a version tag.
  5. Code signing — without it Windows and macOS warn users away. Apple
     Developer is 99 USD/year (with notarization); Windows needs a
     certificate (Azure Trusted Signing, about 10 USD/month). Linux needs
     nothing.
  6. Guide and a download page in en/sl/hr.
- **Standing cost.** Not the code but the upkeep: signing, updates, an
  Electron security bump every few months, and install support for users.

### Research finds from register browsing (candidate persons)

Agreed direction 2026-07-31, replacing the user's external Excel table. The
workflow: while sequentially browsing matične knjige on Matricula, capture a
person who *might* be a relative — with a link — for later resolution, then
review the finds as a filterable/sortable table and eventually connect or
discard them.

- **Storage: unlinked `INDI` + `_CAND` marker.** Investigated 2026-07-31:
  standard GEDCOM (5.5.1 and 7.0) has *no* research-log or provisional-record
  provision, and the GEDCOM 7 extension registry has nothing in that space;
  the only vendor precedent is Legacy's `_TODO` task records, which no other
  program reads. Unlinked persons, however, are fully legal — so each find is
  a real `INDI` connected to nobody, flagged `1 _CAND` (with a capture
  `DATE`). Every Excel column maps to a standard structure: ime/priimek →
  `NAME`; vrsta dogodka (RMK/PMK/MMK) → `BIRT`/`MARR`/`DEAT` with `DATE`;
  knjiga + št. zapisa na strani → citation `PAGE`; Matricula link → the
  source's URL; opomba → `NOTE`. Finds travel with the file and round-trip
  losslessly; other software just sees ordinary unconnected persons.
- **Quick capture**: paste the Matricula link and prefill register title/page
  the way Organize sources' "Fetch details" already does; small form for
  name, date, note. Creation path reuses "Add person, unattached".
- **Finds table**: a dedicated view over `_CAND` records — name, event type,
  date, register/page, link, note — sortable and filterable by date/type;
  per-row open-link.
- **Connect to the tree**: candidates live in the main file, so the
  within-file duplicate finder / matching engine proposes candidate ↔
  existing-person pairs for free. Confirm = drop the marker and attach via
  existing family editing; reject = delete the record.
- **Open points**: health check must exempt `_CAND` records from
  unconnected-person-style warnings; SaveDialog option to strip candidates on
  export; add `_CAND` to the vendor-tag registry.

### Face tagging in photos (analysed 2026-08-10)

Detect faces in a photo and offer each one as a rectangle you can name, so
identifying people in group photographs stops being a manual drag per person.
Most of the machinery already exists: `CropRegion` on the `OBJE` *link* is
GEDCOM 7 `CROP` in **source-image pixels** — exactly what every detector
outputs, so detections map onto it with no coordinate conversion; the lightbox
already has a drag-to-draw crop editor, dashed boxes with name labels, and
`cropFit.ts` renders a person from their region in thumbnails and chart nodes.

- **Missing half A — tag *another* person.** Today the crop editor only edits
  the region of the record the photo was opened from; naming a box for someone
  else needs a person picker plus `attachMediaPointer` + write crop. Useful on
  its own, shippable without any detector, and it de-risks everything the
  detector plugs into — do it first.
- **Missing half B — the detector.** Browser-only, so client-side. The Shape
  Detection API `FaceDetector` costs zero bytes but is Chrome/Android-only
  (no Firefox, no Safari) — opportunistic path at best. Realistic choices are
  MediaPipe BlazeFace short-range (~2–3 MB WASM + ~230 KB model, all current
  browsers, best accuracy) or pico.js (~200 lines + ~230 KB cascade, no
  dependency at all, frontal-only and noisier). The app has four runtime
  dependencies today, and `vite-plugin-pwa` precaches assets, so a model must
  *not* be bundled: follow the gazetteer pattern — on-demand download into
  IndexedDB, decoding in its own `face.worker.ts` alongside the existing
  workers. Images already come from the local media folder, so nothing leaves
  the device.
- **Design wrinkles.** An inline `OBJE` can only be cropped by its owning
  record, so multi-person tagging really needs `shared` mode — an inline-style
  file has to convert the photo to a shared record before a second person can
  be tagged. Old scans (faded, three-quarter-profile studio portraits) are the
  genealogist's normal case and the detector's worst case, so manual drawing
  stays first-class rather than a fallback. Detector boxes are face-tight while
  the thumbnails want head-and-shoulders, so a padding factor is needed.
- **Not this idea:** recognising *who* a face is (embeddings matched against
  already-tagged faces) is a much bigger project with a much heavier model —
  only worth weighing once detection has shipped.
- Related: the corpus already carries vendor face regions to read — Family
  Historian `_ASID`/`_AREA`, MyHeritage `_CUTOUT` (see the custom-tag plan).

### Market comparison (reviewed 2026-11-15)

Against online platforms (Ancestry, MyHeritage, FamilySearch, Findmypast,
Geneanet), shared trees (FamilySearch Tree, Geni, WikiTree), desktop programs
(RootsMagic, Legacy, Family Tree Maker, Family Historian, Gramps,
MacFamilyTree, Heredis, Ancestris, Ahnenblatt) and self-hosted sites
(webtrees, Gramps Web). From general market knowledge, not a fresh web survey.

**Where GED Merge already leads:** field-by-field merge with normalization to
the main file's conventions; no account / no upload / offline; lossless
GEDCOM with strict 5.5.1 / 7.0 output; whole-file maintenance tools; the
Slovenian context (parish-register index, GURS, indeks.rodoslovje.si, full
Slovenian UI) — no local competitor.

**Gaps, in proposed order** (effort / payoff):

1. Record hints from existing sources — "Search on …" links prefilled with
   name/year/place (Matricula, Geneanet, FamilySearch, Findmypast) and
   [index hints](#index-hints-search-indeksrodoslovjesi-per-person-analysed-2026-11-16)
   (small–medium / very high).
2. Research management — [candidate persons](#research-finds-from-register-browsing-candidate-persons),
   to-do and research log per person, source coverage, evidence analysis for
   conflicting facts as in Family Historian (medium / high).
3. List reports + CSV, hourglass chart, anniversary calendar — see the
   MacFamilyTree gaps below (medium / high).
4. Sharing with family without a server — one self-contained HTML file or a
   static site of the living-filtered tree (medium / very high).
5. Family book as PDF — narrative, charts, photos, person and place index
   (large / high).
6. [FamilySearch API](#familysearch-api-integration-major-feature) (large +
   approval / high).
7. AI, opt-in with the user's own key or a local model — reading parish
   registers (Kurrent, Latin) into candidate persons, a Latin/German register
   glossary, biographies from events
   ([local AI + index MCP](#ai-assistant-with-a-local-model--the-index-mcp-analysed-2026-11-16))
   (large / very high).
8. Historical maps — Franziscean cadastre and Josephinian survey layers
   (mapire.eu, Arhiv RS), GOV jurisdictions (medium / medium).
9. Light DNA — shared-cM relationship predictor, DNA-match CSV import linked
   to persons (small–medium / medium).
10. Direct import of RootsMagic `.rmtree` (SQLite) and Gramps XML; GEDZIP;
    sync through the user's own file (File System Access autosave) or their
    own Drive/Dropbox.

**Deliberately out of scope:** hosting record collections, a social world
tree, accounts, DNA testing.

### Gaps against MacFamilyTree (reviewed 2026-08-31)

Items from a feature comparison with MacFamilyTree 11, ranked by payoff
for this app's own premise. The rest of MFT's lead — FamilySearch record search,
CloudTree sync, website/book publishing, AI photo restoration — sits outside a
browser-only, file-in/file-out tool and is not pursued here.

1. **List reports + CSV export** — the report side is deep but narrow (Ahnentafel,
   NGSQ register, narrative). MFT's catalogue of flat lists — persons, marriages,
   events, places, anniversaries, sources, uncited facts — answers the questions
   users actually ask of a file ("all marriages 1780–1820", "every event in
   Stražišče") and builds on the existing pure `report/model.ts` layer. Pair each
   list with a CSV download, which also settles the **CSV / JSON export** item
   under Import / export and overlaps the **Source coverage report** under
   Tools tab.
2. **Hourglass chart** — the one missing pedigree layout is the hourglass (one
   person's ancestors and descendants in a single chart), which `personTree` +
   `treeLayout` already have the pieces for. *(The statistics page this item also
   asked for is Tools → Statistics, 2026-10-31; its follow-ups are under
   [Statistics](#statistics).)*

### Sources
- **Show source images in the Add/edit source dialog** — some sources carry a
  photo/image (OBJE); display it (at least a thumbnail) when adding/editing a
  source so the record page is visible while filling in the fields.

### Statistics
Follow-ups to Tools → Statistics (2026-10-31), which has ten pages, a scope bar,
click-through lists, the father's/mother's side on Generations and Research, and
CSV, SVG and PNG export of every card and of the whole page.
- **Two scopes side by side** — any two scopes (Slovenia vs Croatia, the 18th vs
  the 19th century, one surname vs another) as paired bars on every page; the
  `PairBarList` built for the two sides is the chart for it.
- **A century click sets the birth-year filter** — clicking "19. st." narrows
  every page to 1800–1899.
- **Density map** — births or deaths per place on the existing map.
- **Names over time** — given names that appear or fade out century by century.
- **Life expectancy by age reached** — how many more years those who reached
  20, 40, 60 lived, per century (the classic life table).
- **Conception season** — births dated back nine months, which shows the
  farming year.
- **"Your file in numbers"** — the overview as a printable PDF report.
- **Tools layout** — the seven tool cards take two rows above every tool; a
  compact picker would give the statistics the room.

### Tools tab
- **Source coverage report** — which facts / persons have no citation at all
  (extends the existing health check). *(Tools → Statistics → Research now
  counts sourced events by type and lists the unsourced ones per type.)*
- **Place gazetteer standardization** — validate & fix place spelling and
  hierarchy against GeoNames / GOV, beyond the current reshape.

### Reports & charts
- **Chart boxes and print: what is left of a user's review (2026-11-25)** — an
  experienced genealogist, who prints from an Excel program of his own, tried
  the printing of large diagrams. Packing cut branches onto shared sheets, the
  scale in percent, roll paper and the cut bowtie shipped in #318 and #319;
  still open, in rough order of payoff:
  - **Which place a box shows.** Today the place row is the birth place
    (`PLAC`). He wants to choose the event it comes from — birth, or the last
    residence — and to have the address (`ADDR`) shown with it, since a house
    number is what tells two families of one village apart. His own rule:
    the residence when there is one, the birth place otherwise. A chart
    setting, next to the place row's toggle.
  - **More rows in a box.** Counts of siblings and of children (so a cut or
    generation-limited chart still says how large the family was), and a free
    extra row. Each row is a toggle like place, photo and kinship, and each
    shrinks the print, so they stay off by default.
  - **A cut point chosen by hand.** The planner cuts where the page forces it;
    he would mark a person and say "this branch on its own part", to keep a
    family line together on paper. Fits the numbered marker that exists — the
    planner would take marked people as cuts before it looks for its own.
  - **A roll filled across its width.** Branches are cut by generation, so on
    a roll the parts can leave a third of the width unused (seen on a 914 mm
    roll at 70 %). Cutting by the height that fits the roll, then packing,
    would shorten the print.
  - **Order of the parts of one family.** A family split over several pieces
    can print `2/2` ahead of `2` on a sheet (the Complete Tree does the same):
    the packer places by size, not by number.
  - **The empty kinship row, on his file.** #318 drops the row when nobody
    drawn is related to the start person — the likeliest cause, read from the
    code, not confirmed on the file he printed.
- **Research to-do / log** — per-person open questions, flags, research notes.
  *(The register-browsing capture half of this is now specced — see
  [Research finds from register browsing](#research-finds-from-register-browsing-candidate-persons).)*
- **GOV place lookup** — the one deferred part of the map view (user decision
  2026-07-18); feasibility and the `PLAC._GOV` tag choice are in
  [MAPVIEW.md](MAPVIEW.md), phase 4.

### Settings
- **Local media photos in SVG** — choose how to save people's local media photos
  when exporting SVG: embedded in the SVG (current behavior), or as links to a
  configurable URL prefix.

### Import / export
- **GEDZIP** — import/export GEDZIP media bundles. *(GEDCOM 7 itself is read
  and written, with a 5.5.1⇄7.0 migration.)*
- **CSV / JSON export** — export the main file (or a filtered subset) as CSV or
  JSON for spreadsheets and external tools.

## Custom-tag support plan (2026-07-13 corpus analysis)

Prioritized plan for premium support of the major genealogy programs' GEDCOM output, derived from scanning all 271 files (586 MB, ~2.46 M individuals) in `~/Work/srd/srd-indeks/input`.

### Corpus facts that shape the plan
- **Producers by share of individuals:** Brother's Keeper 211 files / 1.96 M INDI (**80%**); Family Historian 13 / 180k; MyHeritage FTB 17 / 135k; Gramps 3 / 43k; GeneWeb 6 / 38k; Family Tree Maker 5 / 36k; Legacy 5 / 23k; the rest (RootsMagic, PAF, MacFamilyTree, webtrees, Ancestry, Geni, …) ≤ 10k each.
- **The 175 BK 5.2 files contain no custom tags at all.** Their needs are encoding (ANSI→windows-1250 — already handled in `decode.ts`) and *standard* tags the app ignores, above all **`REFN` (163,662 instances in 107 files)**, `INDI.DSCR` (3.8k), `INDI.TITL` (1.3k), `FAM.RESI` (1k).
- Custom-tag volume is concentrated in **BK 6/7, Family Historian, MyHeritage** (~95% of instances).
- Already covered: lossless round-trip of any unknown tag; charset sniffing (ANSI→1250/1252, ANSEL); name variants `_MARNM`/`_AKA`/`_AKAN`/`_BIRN` (72k `_MARNM` + 25k `_AKAN`); `_URL`/`_LINK`/`_WEBTAG`; `_DSCR`; GEDCOM 7 `CROP`; health-check custom-tag inventory; SaveDialog drop-custom-tags option.

### Gap themes (with corpus counts)
- **Identity:** `_UID` — 625,382 instances in 42 files (MyHeritage, FH, Legacy, Gramps, RootsMagic, PAF; GEDCOM 7 `UID`). Same UID ⇒ same person: a free near-perfect match signal, currently only privacy-scrubbed.
- **Family status / pedigree:** `_FREL`/`_MREL` (28k each; FTM, Ancestry, BK — per-parent adopted/foster ≈ standard `PEDI`); BK's `_NMR` + `_MSTAT Partners` + `_MARRIED N` trio (~4k FAMs = unmarried partners, GEDCOM 7 `NO MARR`); `_SEPR`→`SEPA`; MyHeritage `EVEN TYPE MYHERITAGE:REL_PARTNERS`.
- **Events/attributes with real data:** BK `_INTE` (interment), `_FNRL` (funeral), `_MILT`/`_MILI` (military), `_MEDC` (medical) — all with DATE/PLAC children; ignored standard attributes `REFN`, `DSCR`, `TITL`, `RELI` (817), `NATI`, `GRAD` (3.5k FH), `FAM.NCHI`/`FAM.RESI`, Gramps `FACT`+`TYPE` (8k); `EVEN`'s `TYPE` mislabeled in review rows.
- **Media metadata:** MyHeritage `_PRIM` (primary photo, 6.5k), `_POSITION`/`_CUTOUT` (3.4k — crop rect, mappable onto existing `CROP` support), `_PHOTO_RIN`/`_FILESIZE` (23k of diff noise), `ALBUM` records; FH `_SEQ` (order), `_KEYS` (keywords), `_ASID`/`_AREA` (face regions); Legacy/RootsMagic `_TYPE`/`_PRIM`/`_SCBK`; Ancestry `_CROP`/`_WDTH`/`_HGHT`.
- **Name-variant long tail:** `_FORMERNAME` (619), `_OTHN`, `_FARN` (farm/vulgo name — BK, meaningful in Slovenian genealogy), `_SHON`, `_MARN`, `_CURN`, `_RNAME`, `_INDG`, `_ADPN`, `_RUFNAME`/`_CALL` — one-line additions to `nameVariants`.
- **Software-internal noise:** `_UPD` (160k last-updated stamps ≈ `CHAN`), `_PROJECT_GUID`, `_RINS`, `_RTLSAVE`, `_COLOR*`, `_FLGS`/`__FLAG_n`, `_WT_USER`, MacFamilyTree template machinery (`_STE`/`_PTE`/`_FOM`/…). **Privacy leaks the scrubber misses:** MyHeritage `_PUBLISH._USERNAME` (e-mail addresses), Ancestry `_USER`/`_ENCR` (auth tokens).
- **Preserve-only (don't build):** RootsMagic/MacFamilyTree source templates, PAF `_EVENT_DEFN`, FH root `_PLAC` place dictionaries (46.5k), `_SHAN`/`_SHAR` witnesses — already round-trip losslessly; ~1–2 files each.

### Phases (priority order)
1. ~~**Vendor-tag dictionary + health-check classification**~~ *Done 2026-07-13: `src/gedcom/vendorTags.ts` (~140 tags, en+sl meanings, prefix families); health check shows classified labels for `_` and bare vendor tags (MacFamilyTree RACE/SECG/…); privacy scrub drops `_PUBLISH` records and `_USERNAME`/`_USER`/`_ENCR`/`_WT_USER`; external-id strip covers `_FSFTID`/`_APID`/`_AMTID`/`_FGRAVE`.*
2. ~~**Standard-attribute lift + BK events**~~ *Done 2026-07-13: REFN/TITL/DSCR/RELI/NATI/RACE/GRAD/NCHI/FACT/NOBI/LATR + `_INTE`/`_FNRL`/`_MILT`/`_MEDC` are first-class events (display/edit/merge, zone-ordered, en+sl); EVEN/FACT headers show their TYPE; vendor-tag-synonym normalization (`_MILI`/`MISE`→`_MILT`); MacFamilyTree SECG folded into the given name when extra.*
3. ~~**Family status & pedigree normalization**~~ *Done 2026-07-13: `normalize/familyStatus.ts` consolidates MyHeritage REL_* events, FTM `_STAT`, lone BK `_NMR` into canonical `_MSTAT` (drops the redundant BK trio companions); `_SEPR`→`SEPA`; agreeing `_FREL`/`_MREL`→FAMC `PEDI` (default birth pairs dropped as noise, mismatches preserved); `_MSTAT` is an editable/mergeable family "Status" event.*
4. ~~**`_UID` identity matching**~~ *Done 2026-07-13: identity pre-match stage (score 100, 🔑, bypasses gates, never displaced) for `_UID`/GEDCOM 7 `UID` **and FamilySearch ids** (`_FID` MacFamilyTree / `_FSFTID` RootsMagic, cross-program); merge carries incoming ids onto the merged record; verified per MATCHING.md (Renko↔Renko-Rakar 5,161 identity pre-matches, strong 8,905→8,932, canary quiet).*
5. ~~**Media metadata + noise suppression**~~ *Done 2026-07-13: `_PRIM`/`_THUM` primary photo leads the tray and picks the person thumbnail; `_SEQ` orders media; `_KEYS` keywords join the description; `_POSITION` reads as a GEDCOM 7-style crop (CROP stays authoritative); `_UPD`→`CHAN` in the vendor-tags pass; opt-in "remove internal software tags" pass in bulk normalize (`normalize/vendorInternal.ts`, never at load time); SaveDialog explains each custom tag and pre-deselects `internal`-category ones.*

*(Also open, noted during the 2026-07-13 MacFamilyTree audit: citation-quality display (`QUAY`/`_QUAL`) on citation chips; place coordinates (`MAP`/`LATI`/`LONG`, `_GEO`) feed the Map-view idea; `_FARN`/`TYPE family` vulgo names as a first-class name-variant kind; `_MARN` full married names left verbatim.)*

*(Scan tooling: `scan_gedcom.py` / `aggregate.py` / `per_software.py` from the 2026-07-13 session scratchpad; rerun against the index input dir for updated counts.)*

## Suggested (from the 2026-07-13 review)

Not yet committed — cull as needed.

- **Configurable link-fetch relay** — `urlMetadata.ts` hardcodes the public
  `api.allorigins.win` CORS relay; a single third-party point of failure for the
  opt-in link-fetch feature. Allow a user-supplied relay URL (or document
  self-hosting one).
- **File statistics panel** — a cheap Tools panel over data already computed:
  person/family/source counts, date coverage, surname frequency, lifespan
  distribution. (The matcher's name-frequency pass, `src/match/nameFrequency.ts`,
  could feed it.)
- **Edit diff gap: INDI-level `MARR`** — the Edit view shows an INDI-level MARR
  (`INDI_EVENT_TAGS` includes it) but `editReport.ts` doesn't diff it, so such
  an edit saves without appearing in the report. Small pre-existing
  inconsistency, noted during the 2026-07-12 dedup pass.

## Performance backlog (as large-file usage grows)

- ~~**Stop cloning the dataset across the worker boundary**~~ *(done
  2026-09-09 — `src/state/localLoad.ts`: the main thread builds its own
  `Dataset` from the same bytes in parallel with the worker, normalizes an
  incoming GEDCOM against the posted profile and replays the announced
  consolidation; only a table-built compare travels. The clone had cost ~18 s
  under node on Hawlina — the typed model's shared `.raw` back-references;
  `records` alone cloned in 6.5 s, a JSON round trip 9 s — and less in
  Chromium: measured in the production build with Playwright, Hawlina's
  click-to-first-person went from 26–29 s to 16–20 s. Note the node
  `structuredClone` overstates the browser's cost; measure load changes in the
  browser, three runs each, the numbers swing by ±3 s.)* **Still open on the
  load path:** a chunked, yielding main-thread parse so the spinner keeps moving
  during the ~5 s local build. *(The work between the dataset landing in
  state and the first person rendering was cut the same day: the save-report
  fingerprint baseline is taken lazily — on idle, or from the first edit path
  — the Add Source dialog, the Settings modal's home-country detection, the
  Tools header counts and the merge overlay's page-media scan wait until
  they are on screen or have an incoming file, and the worker posts its
  place-export format so the first place field does not walk the file.
  Hawlina click-to-first-person: 16–20 s → 11–13 s. What still runs at load:
  `buildPlaceSuggestions` (~0.8 s, the Edit fields' datalist — lazy on
  focus would be the next step), `detectPrivacyStyle` in EditView (~0.3 s,
  though the worker's `detectedFormats.privacy` already knows), and the
  place-style depth pass (~0.3 s).)*
- **Within `buildDataset`** (4 s on Hawlina): `parseDate` is 0.7 s of it over
  a million dates of which 10% are distinct — a memo would share `GedDate`
  objects between events, so first confirm nothing mutates a parsed date in
  place. `detectFormatDefaults` and `inferMainProfile` each count the same
  DATE/PLAC values (0.25 s a pass); sharing one `collectLayoutValues` between
  them saves ~0.5 s. The eight or so single-purpose tree walks in format
  detection cost ~0.2 s each on Hawlina and could be one walk.
- ~~**Memoize EditView subsections** (event rows, family grids) so a `tick` bump
  doesn't rebuild the whole subtree.~~ *(done 2026-07-13 — the in-place-mutation
  model is untouched; memo keys off the object identity `rebuildIndividual`/
  `rebuildFamily` already provide. `EventList` is memoized and the parent/family
  bands are extracted into memoized `ParentFamilyGroup`/`FamilySection`
  (`src/ui/edit/FamilySections.tsx`); EditView's handlers are identity-stable via
  `useStableHandler`; a `relationsGen` counter refreshes kinship badges on
  structural edits; media trays remount per owner rebuild + `mediaGen` instead of
  every tick. Verified with render counters: a person-field commit no longer
  re-renders family grids, and vice versa.)*
- ~~**O(N²) patterns in `gedcom/edit/`**~~ *(done 2026-07-13 — `nextXref` keeps a
  per-prefix max in a WeakMap (updated by `insertRecord` for bypassing
  allocators; removals just leave gaps); the prune cascade collects references
  in one pass via `referencedObjeXrefs` — which also fixed a latent bug where a
  source's page image still attached to a person could be deleted, leaving a
  dangling pointer. Full ref-counting was evaluated and rejected: undo restores
  records from snapshots wholesale, so a count cache can silently go stale, and
  a stale count risks deleting a still-referenced record.)*
- **Virtualize the place/source trees** — the Tools tree panels render every
  visible node; virtualizing them means flattening the recursive `tools-tree`
  markup first. Worth it only if index-scale files make those panels hurt. (The
  flat lists — match results, health check, duplicates — are already virtualized
  via `useVirtualList`.)
- **Explicitly not worth it**: SharedArrayBuffer for the dataset (needs a
  columnar rewrite + COOP/COEP headers that break subpath hosting); wholesale
  EditView immutability rewrite; touching `src/chart/` (cleanest layer in the
  app).

## Test / CI hardening

- **e2e tests the dev server, not the build** — point Playwright's `webServer`
  at `npm run preview` in CI and add a PWA/service-worker smoke spec (currently
  zero automated coverage of the offline/update flow).
- **Parser fuzzing** — property-based round-trip fuzzing of the parser
  (fast-check).
- **Perf floor** — a `vitest bench` benchmark for `matchDatasets` so scoring
  changes can't silently regress large-file match time.
- **Direct unit tests for `match/scoreIndividual.ts`** — currently exercised
  only through the engine-level `match.test.ts` / `similarity.test.ts`.
  *(The rest of the original "untested modules" list is covered now:
  `tools/validate.ts` via `tools.test.ts`, `merge/applyRelations.ts` via the
  merge golden tests, `normalize/date.ts`/`place.ts` via `normalize.test.ts`.)*
