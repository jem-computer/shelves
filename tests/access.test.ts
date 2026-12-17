import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigProvider, Effect } from "effect";
import { accessPolicy, allowed } from "../server/access.ts";

const host = "library.example.ts.net:7384";
const login = "owner@example.test";
const owner = { host, "tailscale-user-login": login };
const origin = "https://" + host;
const proxy = { demo: false, tailnet: { host, login }, readOnly: true };

test("a personal server requires an exact proxy host and Serve identity on every route", () => {
  assert.equal(allowed(proxy, "GET", owner), true);
  assert.equal(allowed(proxy, "GET", { ...owner, origin }), true);
  for (const headers of [
    { host },
    { ...owner, host: "127.0.0.1:7384" },
    { ...owner, host: "other.example.ts.net:7384" },
    { ...owner, "tailscale-user-login": "guest@example.test" },
    { ...owner, origin: "https://unrelated.example" },
    { ...owner, "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" },
  ])
    assert.equal(allowed(proxy, "GET", headers), false);
  assert.equal(allowed(proxy, "POST", { ...owner, origin }), false);
  const editing = { ...proxy, readOnly: false };
  assert.equal(allowed(editing, "POST", owner), false);
  assert.equal(
    allowed(editing, "POST", { ...owner, origin: "https://unrelated.example" }),
    false,
  );
  assert.equal(allowed(editing, "POST", { ...owner, origin }), true);
});

test("missing proxy settings fail closed and plain SSH stays on loopback", async () => {
  const policy = (args: string[]) =>
    accessPolicy(false, args).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({}),
      ),
    );
  assert.equal(
    await Effect.runPromise(Effect.isFailure(policy(["--tailnet"]))),
    true,
  );
  const local = await Effect.runPromise(policy(["--read-only"]));
  assert.equal(allowed(local, "GET", owner), false);
  assert.equal(allowed(local, "GET", { host: "127.0.0.1:7384" }), true);
  assert.equal(
    allowed(local, "POST", {
      host: "127.0.0.1:7384",
      origin: "http://127.0.0.1:7384",
    }),
    false,
  );
});

test("Serve defaults to reading and requires an explicit opt-in for edits", async () => {
  const configured = (flags: string[]) =>
    Effect.runPromise(
      accessPolicy(false, ["--tailnet", ...flags]).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            SHELVES_TAILNET_HOST: host,
            SHELVES_TAILNET_LOGIN: login,
          }),
        ),
      ),
    );
  assert.deepEqual(await configured([]), proxy);
  assert.equal((await configured(["--allow-edits"])).readOnly, false);
  assert.equal(
    (await configured(["--allow-edits", "--read-only"])).readOnly,
    true,
  );
});
