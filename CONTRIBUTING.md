# Contributing to Shelves

Follow the [Mac setup](README.md#try-the-sample-library) to install the prerequisites. Use the sample library or a temporary fixture when reproducing a problem. Include the macOS and Node versions, the shortest steps that reproduce the issue, and what you expected to happen. For visible changes, include matching before and after screenshots with fictional data.

## Check a change

```sh
npm ci
npm run check
npm test
npm run mac
npm run demo
npm run enrich -- --demo
Shelves.app/Contents/MacOS/Shelves --smoke
```

`npm test` builds the web interface first. The integration tests exercise real HTTP and MCP processes with temporary catalogs. The last command verifies that WKWebView can display all 18 demo works. Rebuild the Mac app if the path to Node changes.

Never include personal libraries, file listings, notes, credentials or extracted text from your own books in bug reports or fixtures. Keep demo content original or explicitly licensed for redistribution. The sample books and their jacket art live in [scripts/demo.ts](scripts/demo.ts) and [scripts/jackets.ts](scripts/jackets.ts).

## Architecture

Use Effect v4 as the standard library throughout Shelves. Check the pinned package sources before adding another dependency. Keep platform-specific calls in small adapters and provide their services at the entry point.

- [Shared schemas](shared/library.ts) define catalog rows, table edits, search inputs and passages. The UI, HTTP routes and MCP tools use the same contracts. HTTP query parameters arrive as strings and MCP arguments arrive as JSON.
- [Catalog](server/catalog.ts) is a scoped service backed by `@effect/sql-sqlite-node`. The [indexer](server/scan.ts), [HTTP server](server/http.ts) and [MCP server](server/mcp.ts) use the same SQLite schema. Each process opens its own connection. Existing catalogs need no conversion.
- [Effect McpServer](https://effect.website/docs/v4/api/effect/ai/McpServer) publishes a typed toolkit over stdio. Keep stdout reserved for protocol traffic. The [integration tests](tests/library.test.ts) launch the HTTP and MCP processes against an isolated catalog and use Effect clients to exercise both.
- [EPUB extraction](server/extract.ts) reads [Effect Zip](https://effect.website/docs/v4/api/effect/encoding/Zip) entries sequentially and parses container and package metadata with Effect XML. Each pass caps entries at 32 MiB, retained content at 160 MiB and total decompression at four times the archive size clamped to 160–640 MiB. A second pass can retrieve an unusually named cover. Encrypted entries and stored entries with no up-front size are unsupported. Cheerio handles loose HTML in chapters. Poppler extracts PDF content, Sharp makes cover thumbnails, and the pdfkit package generates demo PDFs and rebuilds supported scans.
- [File adapters](server/files.ts) use Node for incremental SHA-256 and nanosecond modification times to keep memory bounded and preserve existing file stamps. The browser uses Effect HTTP over Fetch.
- Three.js renders the [room](ui/room.ts) in WebGL 2. The [lighting passes](ui/cinema.ts) use a floating-point buffer for bright lamps and windows, sample the sun's shadow map for shafts of light, and apply bloom and a 3D color lookup table. On devices without floating-point render targets, the room uses Three.js ACES filmic tone mapping instead.
- [Room catalog](shared/room-catalog.ts) associates each representative with all of its editions. [Layout](shared/library-layout.ts) builds ordered bookcases, and [navigation](ui/navigation.ts) resolves an edition to a case and face.
- [Native host](native/Shelves.swift) owns the Mac window, menus, folder picker, downloads and the lifetime of its loopback server.
