import { createServer } from "node:http";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import {
  ByteSize,
  Config,
  Console,
  Effect,
  Path,
  Schema as S,
  Stdio,
  Stream,
} from "effect";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServer,
  HttpServerRequest as Request,
  HttpServerResponse as Response,
} from "effect/http";
import {
  BookQuery,
  BayQuery,
  BookId,
  TableEdit,
  type Edit,
  EditionEdit,
  HttpRead,
  HttpSearch,
} from "../shared/library.ts";
import { RoomCatalog } from "../shared/room-catalog.ts";
import { Catalog, catalogLayer } from "./catalog.ts";
import { section } from "./reader.ts";
import { pdfThumbnail } from "./extract.ts";
import { hash } from "./files.ts";
import { accessPolicy, allowed, type AccessPolicy } from "./access.ts";

const failure = (status: number, error: string) =>
  Response.jsonUnsafe({ error }, { status });
const missing = failure(404, "Not found");
const unsupported = failure(405, "Method not allowed");

const routes = (router: HttpRouter.HttpRouter, policy: AccessPolicy) =>
  Effect.gen(function* () {
    const c = yield* Catalog;
    const path = yield* Path.Path;
    yield* router.add(
      "GET",
      "/api/activity",
      c.activity().pipe(Effect.flatMap((data) => Response.json(data))),
    );
    yield* router.add(
      "GET",
      "/api/books",
      Effect.gen(function* () {
        const params = yield* Request.schemaSearchParams(HttpSearch);
        const books = yield* c.search(params);
        return yield* Response.json({
          ...(yield* c.browse()),
          demo: c.demo,
          readOnly: policy.readOnly,
          remote: !!policy.tailnet,
          books,
        });
      }),
    );
    yield* router.add(
      "GET",
      "/api/health",
      c.health().pipe(Effect.flatMap((data) => Response.json(data))),
    );
    yield* router.add(
      "GET",
      "/api/details",
      Effect.gen(function* () {
        const { id } = yield* Request.schemaSearchParams(BookQuery);
        return yield* Response.json(yield* c.details(id));
      }),
    );
    yield* router.add(
      "GET",
      "/api/library-layout",
      c.roomCatalog().pipe(Effect.flatMap(Response.schemaJson(RoomCatalog))),
    );
    yield* router.add(
      "GET",
      "/api/room",
      Effect.gen(function* () {
        const { bay } = yield* Request.schemaSearchParams(BayQuery);
        return yield* Response.json(yield* c.room(bay));
      }),
    );
    yield* router.add(
      "GET",
      "/api/read",
      Effect.gen(function* () {
        const { id, part, offset } =
          yield* Request.schemaSearchParams(HttpRead);
        return yield* Response.json(yield* c.read(id, part, offset));
      }),
    );
    yield* router.add(
      "GET",
      "/api/layout",
      Effect.gen(function* () {
        const { id, part } = yield* Request.schemaSearchParams(HttpRead);
        const { format, expected } = yield* c.read(id, part);
        const file =
          expected === null ? yield* c.source(id) : yield* c.recovered(id);
        if (!file) return missing;
        if (expected === null && (yield* hash(file)) !== id)
          return failure(409, "File changed. Reindex first.");
        if (format === "PDF")
          return Response.uint8Array(yield* pdfThumbnail(file, part, 2200), {
            contentType: "image/png",
          });
        return yield* Response.json(yield* section(file, part));
      }),
    );
    const update = (kind: "table" | "editions") =>
      router.add("POST", `/api/${kind}` as const, (req) =>
        Effect.gen(function* () {
          if (req.headers["content-type"]?.split(";")[0] !== "application/json")
            return unsupported;
          const schema: S.ConstraintDecoder<typeof Edit.Type> =
            kind === "table" ? TableEdit : EditionEdit;
          const edit = yield* Request.schemaBodyJson(schema).pipe(
            Effect.provideService(
              HttpIncomingMessage.MaxBodySize,
              ByteSize.bytes(8192),
            ),
          );
          if (edit.action === "group") yield* c.group(edit.id, edit.other);
          else if (edit.action === "separate") yield* c.separate(edit.id);
          else if (edit.action === "create") yield* c.table(edit.table);
          else if (edit.action === "remove")
            yield* c.remove(edit.table, edit.id);
          else yield* c.pull(edit, "Reader");
          return yield* Response.json({ ok: true });
        }),
      );
    yield* update("table");
    yield* update("editions");
    yield* router.add(
      "GET",
      "/original/:id/recovered",
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!S.is(BookId)(id)) return missing;
        const file = yield* c.recovered(id);
        if (!file) return missing;
        const { title } = yield* c.read(id, 1);
        return yield* Response.file(file, {
          contentType: "application/pdf",
          headers: {
            "content-disposition":
              "attachment; filename*=UTF-8''" +
              encodeURIComponent(
                title.replace(/[\\/]/g, "-").slice(0, 140) +
                  " (partial recovery).pdf",
              ),
          },
        });
      }),
    );
    yield* router.add(
      "GET",
      "/original/:id",
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        if (!S.is(BookId)(id)) return missing;
        const file = yield* c.source(id);
        if ((yield* hash(file)) !== id)
          return failure(409, "File changed. Reindex first.");
        return yield* Response.file(file, {
          contentType: "application/octet-stream",
          headers: {
            "content-disposition":
              "attachment; filename*=UTF-8''" +
              encodeURIComponent(path.basename(file)),
          },
        });
      }),
    );
    yield* router.add("*", "/*", (req) =>
      Effect.gen(function* () {
        if (req.method !== "GET") return unsupported;
        const pathname = req.url.split("?")[0];
        const asset = pathname === "/" ? "/index.html" : pathname;
        const file = /^\/covers\/[a-f0-9]{64}\.jpg$/.test(asset)
          ? path.join(c.dir, asset)
          : asset === "/THIRD_PARTY_NOTICES.txt" ||
              /^\/(assets\/)?[a-zA-Z0-9._-]+\.(html|js|css|jpg|svg|woff2)$/.test(
                asset,
              )
            ? path.join(c.project, "dist", asset)
            : undefined;
        if (!file) return missing;
        return yield* Response.file(file, {
          headers: {
            "cache-control":
              asset.startsWith("/assets/") || /\.(jpg|svg)$/.test(asset)
                ? "private, max-age=3600"
                : "no-store",
          },
        }).pipe(Effect.orElseSucceed(() => missing));
      }),
    );
  });

const serve = Effect.gen(function* () {
  const { demo } = yield* Catalog;
  const port = yield* Config.Int("PORT").pipe(
    Config.withDefault(demo ? 7385 : 7384),
  );
  const stdio = yield* Stdio.Stdio;
  const args = yield* stdio.args;
  const policy = yield* accessPolicy(demo, args);
  const handle = yield* HttpRouter.toHttpEffect(
    HttpRouter.use((router) => routes(router, policy)),
  );
  const app = Effect.gen(function* () {
    const req = yield* Request.HttpServerRequest;
    if (!allowed(policy, req.method, req.headers)) {
      return Response.empty({ status: 403 });
    }
    const res = yield* handle.pipe(
      Effect.catchTag("SchemaError", () =>
        Effect.succeed(failure(400, "Invalid request")),
      ),
      Effect.catch(() =>
        Effect.succeed(
          failure(400, "Unavailable. Check the book, location or drive."),
        ),
      ),
    );
    return Response.setHeaders(res, {
      "content-security-policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "cross-origin-resource-policy": "same-origin",
      "cache-control":
        policy.tailnet || policy.readOnly
          ? "private, no-store"
          : (res.headers["cache-control"] ?? "no-store"),
    });
  });
  const server = yield* NodeHttpServer.make(createServer, {
    port,
    host: "127.0.0.1",
  });
  yield* server.serve(app);
  // The native host reads exactly one URL on stdout, then owns stdin for the
  // lifetime of its window. Closing that pipe releases the server and database.
  yield* Console.log(HttpServer.formatAddress(server.address));
  if (args.includes("--native")) yield* Stream.runDrain(stdio.stdin);
  else yield* Effect.never;
});
serve.pipe(
  Effect.scoped,
  Effect.provide(catalogLayer()),
  Effect.provide(NodeHttpServer.layerHttpServices),
  NodeRuntime.runMain,
);
