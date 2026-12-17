// Original book jackets for the small, reproducible demonstration collection.
import sharp from "sharp";

const cream = "#f4ead1",
  black = "#181c1b",
  red = "#e44223",
  gold = "#e8bf79",
  blue = "#123799";
const repeat = (n: number, f: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => f(i)).join("");
const text = (
  s: string,
  y: number,
  size: number,
  color = black,
  font = "Georgia",
  x = 225,
  extra = "",
) =>
  `<text x="${x}" y="${y}" text-anchor="middle" font-family="${font}" font-size="${size}" fill="${color}" ${extra}>${s}</text>`;
const bold = 'font-weight="bold"';
const sans = (s: string, y: number, size: number, color = black, x = 225) =>
  text(s, y, size, color, "Arial", x, bold);
const small = (s: string, y: number, color = black) =>
  text(s.toUpperCase(), y, 14, color, "Arial", 225, 'letter-spacing="3"');
const circle = (x: number, y: number, r: number, c: string, w = 0) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${w ? "none" : c}" stroke="${c}" stroke-width="${w}"/>`;
const rect = (x: number, y: number, w: number, h: number, c: string) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`;
const draw = (path: string, color: string, w = 1) =>
  `<path d="${path}" fill="none" stroke="${color}" stroke-width="${w}"/>`;
const spin = (n: number, s: string, x = 225, y = 355) =>
  repeat(
    n,
    (i) => `<g transform="rotate(${(i * 360) / n} ${x} ${y})">${s}</g>`,
  );
const flower = (color: string) =>
  spin(
    12,
    circle(225, 269, 86, color, 1.5) + draw("M225 180L375 442H75Z", color, 1.1),
  ) +
  circle(225, 355, 176, color, 2) +
  circle(225, 355, 185, color, 1);
const orbit = (color: string) =>
  repeat(
    36,
    (i) =>
      `<ellipse cx="225" cy="360" rx="173" ry="${44 + i * 2}" fill="none" stroke="${color}" stroke-width="1.4" transform="rotate(${i * 5} 225 360)"/>`,
  );
const stars = (color: string) =>
  repeat(145, (i) =>
    circle(
      (i * 193.76) % 450,
      (Math.sin(27 * i) + 1) * 323,
      (i % 4) * 0.53 + 0.5,
      color,
    ),
  );
const leaf = (color: string) =>
  draw("M207 616Q245 389 209 173", color, 4) +
  repeat(26, (i) => {
    const yy = 570 - i * 15,
      len = 145 * Math.sin(((i + 6) / 32) * Math.PI);
    return [-1, 1]
      .map(
        (
          sign,
        ) => `<g transform="translate(${219 + 4 * Math.sin(i / 7)} ${yy}) scale(${(sign * len) / 145} 1) rotate(-${i * 1.9})">
  <path d="M0 0Q50 -24 147 -45 Q70 -7 0 0" fill="${color}"/>
  ${repeat(38, (j) => draw(`M${j * 3.6} ${-j * 0.99}l4 -9`, color, 1.5))}</g>`,
      )
      .join("");
  });
const waves = (color: string) =>
  repeat(49, (i) =>
    draw(
      `M-40 ${280 + i * 8}q105 ${-213 + i * 5} 245 ${-25 + i}T490 ${231 + i * 7}`,
      color,
      3,
    ),
  );
const border = (color: string) =>
  '<rect x="20" y="19" width="410" height="610" fill="none" stroke="' +
  color +
  '" stroke-width="2"/>';
export async function jacket(i: number, author: string) {
  const designs = [
    [
      "#102e29",
      border(gold) +
        text("SACRED", 82, 53, gold) +
        text("GEOMETRY", 138, 53, gold) +
        flower(gold) +
        small(author, 597, gold),
    ],
    [
      "#f34520",
      sans("Form", 102, 100) +
        sans("+ Field", 187, 100) +
        circle(120, 361, 103, black) +
        circle(331, 361, 103, cream) +
        rect(17, 368, 205, 210, cream) +
        circle(329, 477, 104, black) +
        small(author, 622),
    ],
    [
      "#e8debc",
      text("The Art", 94, 71) +
        text(
          "of the Spiral",
          159,
          61,
          black,
          "Georgia",
          225,
          'font-style="italic"',
        ) +
        repeat(137, (j) => {
          const t = j * 0.128,
            r = 13 * Math.exp(t * 0.129);
          return circle(
            237 + Math.cos(t) * r,
            377 + Math.sin(t) * r,
            0.78 * r,
            black,
            1.55,
          );
        }) +
        small(author, 607),
    ],
    [
      "#162b69",
      stars(cream) +
        text("Celestial", 107, 78, cream) +
        text("Atlas", 179, 80, cream) +
        '<g transform="translate(0 46)">' +
        orbit(gold) +
        circle(225, 360, 57, gold) +
        circle(241, 352, 58, "#162b69") +
        "</g>" +
        small(author, 614, cream),
    ],
    [
      "#e2e3c6",
      small(author, 51) +
        text("FERNS", 135, 92, "#1c4634") +
        small("A field companion", 171) +
        leaf("#214d32"),
    ],
    [
      "#eec36a",
      circle(225, 310, 125, red) +
        repeat(13, (j) =>
          draw(
            `M${j * 41} 680 l-48 -700`,
            j % 3 === 0 ? "#203f33" : "#95542b",
            j % 3 === 0 ? 22 : 7,
          ),
        ) +
        rect(34, 48, 382, 152, cream) +
        sans("Redwood", 122, 70) +
        small("Under the canopy", 167) +
        rect(60, 556, 330, 50, cream) +
        small(author, 588),
    ],
    [
      "#1b1d1a",
      text("Tidal", 122, 107, cream) +
        text("Rhythms", 204, 82, cream) +
        waves("#9fd4c9") +
        small(author, 614, cream),
    ],
    [
      "#ead9b4",
      rect(0, 330, 450, 325, "#99351f") +
        circle(225, 325, 172, "#ce5d32") +
        repeat(9, (j) =>
          draw(
            `M${37 + j * 22} 526V347a${188 - j * 22} ${188 - j * 22} 0 0 1 ${376 - j * 44} 0V526`,
            black,
            14,
          ),
        ) +
        sans("THE ARCH", 95, 73) +
        small(author, 604, cream),
    ],
    [
      "#8c2521",
      border("#efd7a8") +
        text("Windows", 123, 74, cream) +
        small("Notes on light", 172, cream) +
        rect(109, 221, 232, 274, black) +
        repeat(12, (j) =>
          rect(
            118 + (j % 3) * 74,
            230 + Math.floor(j / 3) * 66,
            67,
            59,
            j % 4 === 1 ? "#92c1d1" : "#f5cd72",
          ),
        ) +
        small(author, 588, cream),
    ],
    [
      "#f0e9dc",
      repeat(8, (j) =>
        rect(
          40 + 43 * j,
          58 + 43 * j,
          405 - 43 * j,
          43,
          [red, "#124094", "#e6ad17", black][j % 4],
        ),
      ) +
        sans("Colour", 491, 104) +
        sans("Studies", 571, 104) +
        small(author, 617),
    ],
    [
      "#182658",
      rect(33, 36, 380, 438, "#e3ae42") +
        spin(16, rect(215, 54, 20, 194, "#ae3020"), 225, 255) +
        circle(225, 255, 82, "#192855") +
        text("Sun Prints", 550, 71, cream) +
        small(author, 603, cream),
    ],
    [
      "#edb6a5",
      sans("TYPE", 151, 149) +
        text("Aa", 427, 305, red) +
        text("IN THE CITY", 510, 51) +
        small(author, 608),
    ],
    [
      "#403340",
      text("The Quiet", 113, 69, cream) +
        text("Room", 182, 78, cream) +
        rect(88, 233, 274, 298, gold) +
        rect(173, 233, 189, 298, black) +
        small(author, 593, cream),
    ],
    [
      "#f5eac7",
      circle(225, 415, 160, red) +
        waves(black) +
        text("Still Water", 103, 76) +
        small(author, 151),
    ],
    [
      "#597860",
      border(cream) +
        orbit(cream) +
        text("Attention", 119, 74, cream) +
        small(author, 591, cream),
    ],
    ["#f1b814", sans("SIGNAL", 116, 96) + waves(black) + small(author, 172)],
    [
      "#273938",
      text("Echoes", 119, 96, cream) +
        spin(23, circle(225, 310, 117, "#ef905c", 3)) +
        small(author, 594, cream),
    ],
    [
      "#f2dbb9",
      sans("RHYTHM", 92, 86) +
        repeat(10, (j) =>
          circle(228, 334, 189 - j * 19, j % 2 ? black : blue, 18),
        ) +
        small(author, 599),
    ],
  ];
  const [background, art] = designs[i];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 450 650" width="720" height="1040">
    ${rect(0, 0, 450, 650, background)}${art}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 94 }).toBuffer();
}
