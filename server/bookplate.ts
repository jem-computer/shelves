import sharp from "sharp";

// A typeset library binding for manuscripts, worksheets and other works
// without publisher artwork. Keep it visibly distinct from a facsimile.
const colors = [
  ["#192e46", "#f4d8a1", "#ef7856"],
  ["#712833", "#ffe7b9", "#ecaa71"],
  ["#14493e", "#f9e9cc", "#d2ac67"],
  ["#2b2857", "#f3dcb0", "#dba1bb"],
  ["#eedfb9", "#242722", "#ad351e"],
  ["#133e59", "#eaf3d7", "#7ac7be"],
  ["#302e2a", "#efdbbb", "#ec9c46"],
  ["#952f19", "#fff1c9", "#ffb771"],
];
const escape = (s: string) =>
  s
    .replace(/[\x00-\x1f]/gu, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export async function bookplate(id: string, title: string, author: string) {
  const seed = parseInt(id.slice(0, 8), 16);
  const [paper, ink, foil] = colors[seed % colors.length];
  const rays = 10 + (seed % 12);
  const ornament = Array.from(
    { length: rays },
    (_, i) =>
      '<ellipse rx="85" ry="' +
      (15 + (seed % 29)) +
      '" transform="rotate(' +
      (i * 180) / rays +
      ')" />',
  ).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900">
    <rect width="600" height="900" fill="${paper}"/>
    <g stroke="${foil}" fill="none">
      <rect x="34" y="30" width="538" height="840" stroke-width="2"/>
      <rect x="42" y="38" width="522" height="824"/>
      <path d="M75 124H531M75 769H531"/>
      <g transform="translate(303 603)" stroke-width="2">${ornament}<circle r="99"/><circle r="94"/></g>
    </g>
    <g text-anchor="middle" font-family="Georgia" fill="${ink}">
      <text x="306" y="96" font-size="19" letter-spacing="6">SHELVES</text>
    </g>
  </svg>`;
  const layers: sharp.OverlayOptions[] = [];
  for (const [label, font, y, height] of [
    [title, "Georgia 68", 310, 292],
    [author, "Georgia Italic 30", 814, 64],
  ] as const) {
    if (!label.trim()) continue;
    const { data, info } = await sharp({
      text: {
        text: '<span foreground="' + ink + '">' + escape(label) + "</span>",
        font,
        width: 460,
        align: "centre",
        wrap: "word-char",
        rgba: true,
      },
    })
      .resize({ width: 460, height, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });
    layers.push({
      input: data,
      left: Math.round(303 - info.width / 2),
      top: Math.round(y - info.height / 2),
    });
  }
  return sharp(Buffer.from(svg)).composite(layers).png().toBuffer();
}
