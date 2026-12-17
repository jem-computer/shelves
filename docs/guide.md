# Working with a library

## Scan a folder

Choose **Library → Index Folder…** on your Mac or run these commands from the [built project](../README.md#try-the-sample-library). Replace the example folder with your own.

```sh
npm run index -- "$HOME/Documents/Books"
npm run enrich
npm start
```

Open [the local library](http://127.0.0.1:7384) in a browser. The desktop app starts its own server on a random loopback port and stops it on quit. Agents can use the same catalog while the app is closed.

The first scan requires a folder. Run `npm run index` to refresh the same folder. If you prefer a private copy, make it before the first scan and point Shelves at that copy. To keep a separate catalog for another folder, set `SHELVES_DATA` to a different directory for all the corresponding command-line processes.

- The indexer visits one file at a time. It skips hidden paths and symlinks. SHA-256 identifies a specific edition's bytes across moves and duplicate copies. Unchanged paths are skipped by file metadata. Pass `--verify` to rehash them.
- Original files stay where they are. The project-local `.shelves/library` directory contains the SQLite database with extracted text, notes and locations, plus cached jackets. Treat these as private. Back up the whole directory with the servers closed. They are separate from the books.
- A catalog remembers its source root. A missing drive, empty walk or traversal error leaves prior references intact. Clean scans deactivate missing paths. Cached editions and notes remain available on their tables. A revised file has its own ID. Scans are incremental and manual.
- PDF locations count physical pages from 1, including front matter. EPUB locations follow the spine from 1. The text view omits original layout. **Get original** retrieves a verified copy while the source is mounted. Image-only pages need OCR for text search. Encrypted, damaged or oversized books may be skipped. The command line reports failures.
- This is a single-owner development build. Local processes with access to the HTTP port or catalog can read the library and edit tables. Keep the personal server private. There is no multiuser authorization, automatic sync or entitlement system.

## Group editions

Shelves, list views and the 3D room show one representative per work. Each matching edition remains available in the reader. Searches open the edition with the best hit. Tables keep the exact edition you chose.

Shelves groups matching titles and authors after normalizing case, spacing and punctuation. When metadata differs between formats, it also checks the numbered filing system’s `Title - Author` names. Matching bylines can resolve subtitles, acronyms, changes in author order and early-access versions. The shelf prefers the published book over a MEAP draft. A search for a passage unique to the draft still opens that draft.

When filenames suggest a match but the byline is missing or inconsistent, Shelves compares samples of the indexed text locally. The [matcher](../server/editions.ts) requires at least 24 shared seven-word phrases and 65% overlap in each sample. Similar covers alone never trigger grouping. Existing catalogs regroup once when opened and again on scans. No originals need to move.

To fix a missed match, open **Group editions…**, search by title or author and choose **Group**. Joining two groups includes every edition in both. To undo a match, open **Manage editions** and choose **Separate** beside the edition that needs its own cover. Manual choices survive rescans.

## Repair a cover

The shelf, reader and 3D room preserve each jacket’s proportions. For a scan that opens on a blank leaf, choose the page containing the front. For a wraparound jacket, select the front rectangle after checking where the spine and flaps end. Genuine landscape artwork stays wide.

```sh
npm run repair -- cover ID '{"source":"page","page":2}'
npm run repair -- cover ID '{"source":"page","crop":[0.52,0,1,1]}'
npm run repair -- cover ID '{"source":"edition","donor":"OTHER_ID"}'
npm run repair -- cover ID '{"source":"title"}'
npm run repair -- cover ID '{"source":"reset"}'
```

Use the full edition IDs. Crop edges are fractions of the upright source in left, top, right, bottom order. The [repair skill](../skills/repair/SKILL.md) explains rotation and MCP calls. A title binding carries the Shelves name. Each change stores a local thumbnail and its recipe independently of the imported jacket. Refresh the catalog after a change. Rescanning leaves your choices intact.

## Find a section or a companion book

The [shelf map](../server/stacks.ts) gives each numbered section its own case and assigns overflow cases as needed. Nested extras stay in their parent section. Unnumbered folders keep their own bays. A missing edition keeps its reservation. Moving it to another subject gives it a new position there, and moving it back restores its original spot. In numbered folders, a title and author in the filename can fill missing or unusable metadata. The original metadata stays in SQLite.

The Mac build compiles a small PDFKit and Natural Language helper. Run `npm run research` to build just that helper. New imports read PDF bookmarks and EPUB navigation or NCX links. EPUBs without usable links fall back to spine headings. **Contents** shows inclusive ranges to the next distinct start or the last page. Several headings can share a page or a spine section. PDFs without bookmarks may have no contents. Run `npm run index -- --contents` once to backfill earlier catalogs. This rehashes the originals.

## Repair scans locally

Use **Library health** for page, file and edition counts. Open a subject to include its whole subtree, or expand the arrow to see individual folders. Each folder counts a grouped book once, even when formats are in different subfolders.

The [repair skill](../skills/repair/SKILL.md) is available through MCP Skills at `skill://shelves/repair/SKILL.md`. The same file is an MCP resource. Clients without skill discovery can call the `repair` tool directly. Restart an existing MCP server after updating. A useful request is “Inspect the failed imports, recover this edition if possible, then check the first recognized passage against its page.”

| Command on the Mac | Scope |
| --- | --- |
| `npm run repair -- inspect` | Show the queue, including supported failed PDF candidates and checked books without text. |
| `npm run repair -- inspect ID` | Inspect one edition, including its next unreviewed page. |
| `npm run repair -- recover ID` | Recover complete consecutive JPEG pages from a truncated linearized scan. |
| `npm run repair -- ocr ID` | Process the next six unreviewed parts. Append a page number to target a single blank part. |
| `npm run repair -- ocr --all` | Resume local OCR for textless books and unfinished scans, one book at a time. |

Run `npm run mac` or `npm run research` first. The Swift helper renders PDF pages and reads raster images embedded in EPUB spine sections. Apple Vision runs locally with English recognition. Each reviewed page has a checkpoint, including pages with no readable words. Shelves inserts OCR only into empty catalog passages. Search updates immediately. Run `npm run enrich` to refresh local recommendations after a batch.

**Recovery has limits.** Shelves can rebuild a separate partial PDF for a narrow class of damaged scans up to 192 MiB with a single full-page JPEG per page. It stops at the first missing or incomplete image. The recovered copy lives under the catalog’s `recovered` directory. The original bytes, SHA-256 ID, filing path and shelf position stay intact. The reader offers separate downloads. On search results and passages, a non-null `expected` indicates recovery and gives the declared page count. `parts` counts available pages. Compare quotations with the page image, particularly for tables, diagrams, unusual type or low confidence. OCR adds searchable text to Shelves only.
