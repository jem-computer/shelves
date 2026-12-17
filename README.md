# Shelves

A Mac library for your PDFs and EPUBs. Walk the shelves, search the text, and leave a book open for an agent. It can leave one open for you, too.

[![Shelves. A sunlit reading room overlooking a forest.](docs/demo.jpg)](https://github.com/jem-computer/shelves/releases/download/v0.1.0/Shelves.mp4)

[**Watch the 30-second demo**](https://github.com/jem-computer/shelves/releases/download/v0.1.0/Shelves.mp4) · [Try the sample library](#try-the-sample-library) · [Connect an agent](#connect-an-agent) · [Library guide](docs/guide.md)

Shelves indexes a folder in place. Your folders become subjects, multiple formats share one cover, and each edition keeps its own page references. Search for a phrase from any shelf or table. Clear the search to get back to where you were.

The Mac app, local search, OCR, edition tools, reading room and [MCP server](docs/agents.md) are free and open source. The sample library works without an account or an API key.

## Try the sample library

This is a **source preview for macOS 14 or later**. Use Node.js 24.14 or newer with npm, Poppler and the macOS Command Line Tools. We test on Apple silicon with Node 26. If needed, run `xcode-select --install` first. With Homebrew, `brew install node poppler` supplies the other dependencies.

```sh
git clone https://github.com/jem-computer/shelves.git
cd shelves
npm ci
npm run mac
npm run demo
npm run enrich -- --demo
open Shelves.app
```

Keep the app in the project folder. It uses the Node executable found at build time, the installed packages, and the built interface. To open the fictional collection in a browser at any time, run `npm run preview` and visit [localhost on port 7385](http://127.0.0.1:7385).

![Eighteen illustrated guides in the sample library](docs/shelves.jpg)

1. **Find a passage.** Search for `two circles`. Open *Sacred Geometry* and switch between PDF and EPUB. Try the contents menu or the text view.
2. **Pull a book.** Choose **Save to Reading table**. Use **+** by Tables to create a stack for a project. A book can sit on several tables, each with a different note and location.
3. **Walk over to it.** Choose **Find in library** in the reader or **Enter library** from the shelf. Use W A S D to walk, drag to look around, and Q or E to tilt. The subject menu and **Books here** work without walking. Search takes you to the matching shelf in one continuous room.

## Connect an agent

In your MCP client, start `node` with the absolute path to `server/mcp.ts` and `--demo`. See the [configuration and tool reference](docs/agents.md). In the reader, choose **Send to agents…** and include a question with the passage. Then ask your agent to check the table.

> Read the note on “For agents”. Where else do those two circles meet? Find a passage about architecture, check the wording and leave the book open for me on “For you”.

Look under **Left for you**. The agent’s note opens alongside the cited page or section. The demo includes an example from *The Arch* so you can try this even without a connected agent.

## Bring your own books

Choose **Library → Index Folder…** and select the folder that holds your books. Select the same folder to refresh it. Shelves leaves the originals in place. Keep the source drive available when reading original pages or downloading files.

The index, extracted text, thumbnails and notes live under `.shelves/library` by default. The demo has its own catalog in `.shelves/demo`. Back up your catalog and books separately. Keep both private. The app is designed for one owner. Only connect agents you trust with your books and notes.

- [Scanning, grouping, cover fixes and OCR](docs/guide.md)
- [Agent access, privacy and optional enrichment](docs/agents.md)
- [Browse from another Mac over SSH or Tailscale](docs/remote.md)
- [Contributing, architecture and tests](CONTRIBUTING.md)

## Credits and license

Swift and AppKit host [Effect UI](https://github.com/Effect-TS/ui) in WKWebView. [Effect](https://effect.website/) powers the catalog and MCP tools. [Effect Cassowary](https://github.com/Manzanita-Research/effect-cassowary) lays out the room, and [Three.js](https://threejs.org/) renders it. The shelves take inspiration from Delicious Library and [Gregory Wieber’s Mill Valley Library film](https://x.com/dreamwieber/status/2131785301999976796).

[MIT](LICENSE) · [Third-party assets and software](THIRD_PARTY.md)
