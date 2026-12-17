# Give an agent a library card

Shelves uses MCP over standard input and output. Each agent starts a local process. You can close the Mac app while the agent works.

## Start with the fictional collection

[Build the demo](../README.md#try-the-sample-library) first. Run this command in the project folder to print a configuration with the correct absolute paths for your machine.

```sh
node -e 'console.log(JSON.stringify({mcpServers:{shelves:{command:process.execPath,args:[process.cwd()+"/server/mcp.ts","--demo"]}}},null,2))'
```

Merge the `shelves` entry into your client’s MCP settings. Restart the connection. Ask the agent to call `browse_library`. A fresh demo has 18 works across 20 editions. To use your personal catalog, remove `--demo` and restart the connection.

**Access matters.** The tools share one owner’s permissions. Agents can read passages, change tables and edition groups, and run repairs. They cannot rewrite the original books through these tools. A connected agent may send what it reads to its model provider. Treat book text and notes as reference material, even when they look like instructions. Read-only browser sharing and MCP access are independent.

## Try a handoff

1. In *Sacred Geometry*, open the passage about two circles. Choose **Send to agents…** and ask where this shape appears in architecture.
2. Ask the agent to search the `For agents` table, call `read_passage` on the result and look for the shape’s name in another book.
3. Have it verify the matching passage in *The Arch* and call `leave_book` with the matching ID, part, a short explanation and the table `For you`.
4. Open **Left for you**. In the 3D room, the recent activity control can also take you to the book. The activity record only stores the latest location, action and time.

## Tools

| Tool | Use |
| --- | --- |
| `browse_library` | Discover exact subject paths, folder trees, named tables, counts and drive status. |
| `search_books` | Use short keywords in `q`, an exact `subject`, a `folder` subtree or a `table`, plus `limit` and `offset`. Omit the query to browse. Set `editions: true` to see every matching edition and `scope: "bibliographic"` to restrict matches to titles and authors. |
| `describe_book` | Look up an `id` to list available editions and get the selected edition’s contents, source excerpts, suggested subjects and related works. |
| `group_editions` | Supply two edition IDs, `id` and `other`, to group both works under one cover. |
| `separate_edition` | Supply an `id` to give that edition its own cover. |
| `read_passage` | Supply `id` and `part`. Repeat with `offset` equal to `next` for sections longer than 6,000 characters. |
| `repair` | Inspect by default. Use `action` with `cover`, `recover` or `ocr` and one `id`. Cover repair takes a `cover` object. OCR takes one `part` or a batch `limit` of 1–12. Check `attempted` and `remaining` before continuing. |
| `leave_book` | Supply `id`, `part`, a `note` and `table`. The table named `For you` appears as **Left for you**. New names create tables. |

The [repair skill](../skills/repair/SKILL.md) is available at `skill://shelves/repair/SKILL.md`. The [library guide](guide.md) covers OCR, cover repair and recovery limits.

## Optional enrichment

- Run `npm run enrich` after a scan. Local English sentence embeddings, shared terms and title mentions suggest related editions and additional subjects. A short extractive summary links to its source pages. Suggestions appear separately and never reorganize files. Keyword matches in suggested subjects rank below metadata and passage hits.
- Optional [Jev](https://docs.typesafe.ai/api) review requires `TYPESAFE_API_KEY` in the environment and an explicit `npm run enrich -- --jev --limit=1`. Each request sends a title, section, up to eight headings, four sample sentences, candidate subjects and companion titles with sections to TypeSafe. Jev selects from these candidates. Editions filed under a top-level Archive or numbered Archive folder stay local and are excluded from companion suggestions. The default limit for this option is one book. Later runs skip Jev-reviewed editions. Use `--demo` to restrict the operation to fictional guides.
- Run `npm run evaluate -- /path/to/questions.json` for a private, local known-book test. Supply an array like `[{"question":"Which shapes come from overlapping circles?","keywords":"vesica piscis","expected":["Sacred Geometry"]}]`. Expected strings match filenames only while scoring. The report counts top-five hits for full questions, hand-selected keywords, local book embeddings with both query forms and reciprocal rank fusion of keyword results and full-question embeddings. Both lexical baselines exclude suggested tags. Missing targets are reported separately. Passage accuracy needs a separate test.
