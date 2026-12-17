import { Schema as S } from "effect";

// A closed vocabulary. No publisher HTML, style, URLs or attributes enter the DOM.
export const ElementName = S.Literals([
  "div",
  "p",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "code",
  "em",
  "strong",
  "b",
  "i",
  "small",
  "sup",
  "sub",
  "u",
  "s",
  "q",
  "cite",
  "ruby",
  "rt",
  "rp",
  "ol",
  "ul",
  "li",
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "table",
  "caption",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
]);
export const Token = S.Union([
  S.String,
  S.Struct({ open: ElementName }),
  S.Struct({ close: S.Literal(true) }),
  S.Struct({ image: S.Int, alt: S.String }),
]);
export const Section = S.Struct({
  tokens: S.Array(Token),
  images: S.Array(
    S.NullOr(
      S.String.check(
        S.isPattern(
          /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/,
        ),
      ),
    ),
  ),
});
