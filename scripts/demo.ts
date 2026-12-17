import { NodeRuntime, NodeServices, NodeStream } from "@effect/platform-node";
import { Console, Effect, FileSystem, Path, Schema as S, Stream } from "effect";
import { Zip } from "effect/encoding";
import PDFDocument from "pdfkit";
import { Catalog, catalogLayer } from "../server/catalog.ts";
import { Search } from "../shared/library.ts";
import { scan } from "../server/scan.ts";
import { jacket } from "./jackets.ts";

const guides = [
  [
    "Sacred Geometry",
    "Ada Vale",
    "Lay two circles side by side, each centered on the rim of the other. The narrow lens they share is the vesica piscis. Draw a line from the centers to either crossing and you have an equilateral triangle.",
    "Find the same pair of arcs in a pointed window. What changes when the two centers move closer together?",
  ],
  [
    "Form + Field",
    "Leo Braun",
    "A circle beside a square feels different from the same circle cut out of the square. The eye assigns ownership to the edge.",
    "Cut one shape from two sheets. Trade the cutouts and compare the empty fields.",
  ],
  [
    "The Art of the Spiral",
    "Iris Reed",
    "A logarithmic spiral keeps the same angle between its tangent and each ray from the center. Moving out by a turn is like looking through a magnifier.",
    "Trace three turns. Compare the ratios between radii, then the differences. Which stays fixed?",
  ],
  [
    "Celestial Atlas",
    "Otis Hale",
    "On a clear night use the two stars on the outer edge of the Big Dipper’s bowl to find Polaris. Extend the line away from the bottom of the bowl.",
    "Mark north on a sheet. Trace the dipper again two hours later, keeping the page still.",
  ],
  [
    "Ferns",
    "Vera Linn",
    "Follow the curve of a young frond. Each leaflet is folded into a scroll until its turn comes to open.",
    "Look under a mature frond. Draw the arrangement of the small clusters of spore cases.",
  ],
  [
    "Redwood",
    "Em Park",
    "Beneath the redwoods a second rain begins long after the air clears. Drops of fog collect on needles and fall to the duff below.",
    "Compare the sound of water at the edge of a clearing and under the deepest canopy.",
  ],
  [
    "Tidal Rhythms",
    "August Cove",
    "A tide pool keeps a small record of the sea at the moment the water withdrew. Through the afternoon the pool warms and grows saltier.",
    "Sketch the line of wet stone from a fixed viewpoint. Return in an hour and mark the difference.",
  ],
  [
    "The Arch",
    "Una Marx",
    "An arch gives weight a path around a void. Its stones bear on their neighbors, passing the load toward the abutments.",
    "Compare the pointed arch with the vesica piscis construction in Sacred Geometry. Mark the centers of both arcs.",
  ],
  [
    "Windows",
    "Sami Bell",
    "A deep window turns a wall into a room. A small ledge is enough to hold a cup and change where a person chooses to sit.",
    "Draw a plan of the brightest corner of a familiar room. Where would you put a book?",
  ],
  [
    "Colour Studies",
    "Yuki Moss",
    "Cut two squares from the same gray paper. Set one on blue and the other on orange. Leave enough background to surround each square.",
    "Bring the two squares together until their edges touch. Watch the perceived difference disappear.",
  ],
  [
    "Sun Prints",
    "Ida Ray",
    "The shadow of a fern on blue paper is a drawing of time. A shifting breeze gives every leaflet a second edge.",
    "Make a sketch of the spaces between the leaves. See if the outline still reads as a plant.",
  ],
  [
    "Type in the City",
    "Pia North",
    "From across the street a word has a shape before it has letters. Shop signs can be read by their rhythm of dark and light.",
    "Draw the gaps between the letters on a sign. Which pair has the widest gap?",
  ],
  [
    "The Quiet Room",
    "Ari Klein",
    "There is a brief interval after a reader turns a page when the quiet of the room seems particularly full.",
    "Listen for the most distant sound. Then find the closest one.",
  ],
  [
    "Still Water",
    "Noa Field",
    "A reflection feels solid until the wind traces its surface. A line of trees becomes a series of short horizontal strokes.",
    "Draw the trees using only horizontal lines.",
  ],
  [
    "Attention",
    "Bea Hart",
    "Choose a single detail in the room. Hold it in view and let the surrounding space come into focus without moving your eyes.",
    "Write down the last three things you noticed.",
  ],
  [
    "Signal",
    "Max Day",
    "A regular pattern makes a small interruption easy to hear. A silent beat can carry more information than the loudest note.",
    "Tap an even rhythm and omit one beat in eight.",
  ],
  [
    "Echoes",
    "Mae Westin",
    "In a narrow stairwell sound returns from many surfaces in quick succession. A short clap becomes a cloud of reflections.",
    "Listen to the same sound in an open courtyard. Draw the difference as a line.",
  ],
  [
    "Rhythm",
    "Rui Shaw",
    "Two repeating patterns of three and four beats meet every twelve beats. In between, the accents take turns.",
    "Mark each accent on a circle with twelve divisions. Rotate one pattern by one step.",
  ],
];
Effect.gen(function* () {
  const c = yield* Catalog;
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const root = join(c.dir, "Resources");
  const sections = [
    "510 Geometry",
    "520 Astronomy",
    "580 Natural history",
    "720 Architecture",
    "740 Design",
    "1000 Philosophy",
    "1100 Music",
  ];
  for (const [i, [title, author, paragraph, exercise]] of guides.entries()) {
    const section =
      sections[[0, 0, 0, 1, 2, 2, 2, 3, 3, 4, 4, 4, 5, 5, 5, 6, 6, 6][i]];
    const folder = join(root, section);
    yield* fs.makeDirectory(folder, { recursive: true });
    const name = join(folder, String(i + 1).padStart(2, "0") + " " + title);
    const pdf = i % 3 !== 1 && !(yield* fs.exists(name + ".pdf"));
    const epub =
      (i % 3 === 1 || i === 0 || i === 2) &&
      !(yield* fs.exists(name + ".epub"));
    if (!pdf && !epub) continue;
    const cover = yield* Effect.tryPromise(() => jacket(i, author));
    if (pdf) {
      const doc = new PDFDocument({
        size: [450, 650],
        info: { Title: title, Author: author, CreationDate: new Date(0) },
      });
      doc.image(cover, 0, 0, { width: 450, height: 650 });
      for (const [label, body] of [
        [title, paragraph],
        ["An exercise", exercise],
      ]) {
        doc
          .addPage()
          .fontSize(10)
          .text("Shelves field notes, no. " + (i + 1))
          .moveDown(3)
          .font("Times-Roman")
          .fontSize(30)
          .text(label)
          .moveDown()
          .fontSize(18)
          .text(body, { lineGap: 5 });
      }
      doc.end();
      yield* NodeStream.fromReadable({ evaluate: () => doc }).pipe(
        Stream.run(fs.sink(name + ".pdf")),
      );
    }
    if (epub) {
      const titleXml = title.replaceAll("&", "&amp;");
      const page = (heading: string, p: string) =>
        `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${heading}</title></head><body><h1>${heading}</h1><p>${p}</p></body></html>`;
      yield* Stream.make(
        Zip.file("mimetype", "application/epub+zip", { method: "Store" }),
        Zip.file(
          "META-INF/container.xml",
          '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        ),
        Zip.file(
          "book.opf",
          `<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">shelves-${i}</dc:identifier><dc:language>en</dc:language><dc:title>${titleXml}</dc:title><dc:creator>${author}</dc:creator><meta name="cover" content="cover"/></metadata><manifest><item id="cover" href="cover.jpg" media-type="image/jpeg"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
        ),
        Zip.file("cover.jpg", cover, { method: "Store" }),
        Zip.file("a.xhtml", page(titleXml, paragraph)),
        Zip.file("b.xhtml", page("An exercise", exercise)),
      ).pipe(
        Stream.pipeThroughChannel(Zip.encode()),
        Stream.run(fs.sink(name + ".epub")),
      );
    }
  }
  const fresh = !(yield* c.root());
  const result = yield* scan(root);
  yield* Console.log(result);
  if (fresh) {
    for (const [q, table, part, note] of [
      [
        "Sacred Geometry",
        "For you",
        2,
        "Start with the two circles. Then compare them with the pointed window in The Arch.",
      ],
      [
        "The Arch",
        "For you",
        2,
        "The same shape appears here at architectural scale.",
      ],
      [
        "Ferns",
        "Reading table",
        2,
        "Look for the spiral in the opening frond.",
      ],
      [
        "Art of the Spiral",
        "Reading table",
        2,
        "Compare the radius after each turn.",
      ],
    ] as const) {
      const query = yield* S.decodeUnknownEffect(Search)({ q });
      const [book] = yield* c.search(query);
      if (!book)
        return yield* Effect.fail(new Error("Missing demo guide " + q));
      yield* c.pull(
        { id: book.id, table, part, note },
        table === "For you" ? "Agent" : "Reader",
      );
    }
  }
}).pipe(
  Effect.provide(catalogLayer({ demo: true })),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
