import { Config, Effect, Schema as S } from "effect";

const Host = S.String.check(
  S.isPattern(/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::[1-9]\d{0,4})?$/),
);
const Login = S.String.check(S.isPattern(/^[^,\s]+$/));

export const accessPolicy = Effect.fn("Http.accessPolicy")(function* (
  demo: boolean,
  args: readonly string[],
) {
  // A dedicated listener must fail closed if its proxy settings are missing.
  // The local Mac app and demo never implicitly opt into Serve.
  const tailnet = args.includes("--tailnet")
    ? {
        host: yield* Config.schema(Host, "SHELVES_TAILNET_HOST"),
        login: yield* Config.schema(Login, "SHELVES_TAILNET_LOGIN"),
      }
    : undefined;
  const readOnly =
    args.includes("--read-only") ||
    (!!tailnet && !args.includes("--allow-edits"));
  return { demo, tailnet, readOnly };
});

export type AccessPolicy = Effect.Success<ReturnType<typeof accessPolicy>>;

export function allowed(
  { demo, tailnet, readOnly }: AccessPolicy,
  method: string,
  headers: Readonly<Record<string, string | undefined>>,
) {
  const host = headers.host ?? "";
  const origin = headers.origin;
  const read = method === "GET" || method === "HEAD";
  if (readOnly && !read) return false;
  if (tailnet) {
    // Serve removes client-supplied identity headers. Never bind this backend
    // to a LAN or tailnet interface, where direct callers could supply them.
    if (
      host !== tailnet.host ||
      headers["tailscale-user-login"] !== tailnet.login
    )
      return false;
    if (
      headers["sec-fetch-site"] === "cross-site" &&
      headers["sec-fetch-mode"] !== "navigate"
    )
      return false;
    return (
      origin === "https://" + tailnet.host || (read && origin === undefined)
    );
  }
  if (!demo && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return false;
  return (
    origin === undefined ||
    origin === "http://" + host ||
    (demo && /^https:\/\/[\w.-]+\.getbb\.app$/.test(origin))
  );
}
