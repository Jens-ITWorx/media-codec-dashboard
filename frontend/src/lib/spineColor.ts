export const NEUTRAL_SPINE = { background: "#675f53", text: "#ffffff" } as const;

export type SpineColor = { background: string; text: "#ffffff" | "#151715" };

const DARK_TEXT = "#151715";
const LIGHT_TEXT = "#ffffff";
const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb {
  let digits = hex.trim().replace(/^#/, "");
  if (digits.length === 3) digits = digits.split("").map((c) => c + c).join("");
  const value = Number.parseInt(digits, 16);
  if (digits.length !== 6 || Number.isNaN(value)) return [103, 95, 83];
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

function luminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrastOf(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// Picks white or ink text; a colour where neither reaches 4.5:1 is darkened
// in 8% steps until white does.
export function readableSpine(hex: string): SpineColor {
  let rgb = parseHex(hex);
  const white = parseHex(LIGHT_TEXT);
  const ink = parseHex(DARK_TEXT);
  for (let step = 0; step < 200; step += 1) {
    const withWhite = contrastOf(rgb, white);
    const withInk = contrastOf(rgb, ink);
    const best = withInk > withWhite ? { text: DARK_TEXT, ratio: withInk } : { text: LIGHT_TEXT, ratio: withWhite };
    if (best.ratio >= MIN_CONTRAST) return { background: toHex(rgb), text: best.text as SpineColor["text"] };
    rgb = rgb.map((channel) => channel * 0.92) as Rgb;
  }
  return { background: toHex(rgb), text: LIGHT_TEXT };
}

/**
 * Spines without a poster colour (no poster, still loading or failed): a small set of muted tints instead of one
 * brown-grey for the whole shelf. The title picks the tint, so a spine keeps it on every render and poll. All are
 * darker than the light wall and carry white text at 4.5:1 or more; the first one is the former neutral.
 */
export const NEUTRAL_TINTS = ["#675f53", "#4f5b66", "#5c5f45", "#7a5547", "#46604f", "#62505f"] as const;

export function neutralSpine(seed = ""): SpineColor {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return readableSpine(NEUTRAL_TINTS[hash % NEUTRAL_TINTS.length]!);
}

/** The lightest a spine may be (relative luminance): a near-white poster colour would vanish against the light wall. */
const MAX_SPINE_LUMINANCE = 0.4;

function capLight(rgb: Rgb): Rgb {
  let out = rgb;
  for (let step = 0; step < 40 && luminance(out) > MAX_SPINE_LUMINANCE; step += 1) out = out.map((channel) => channel * 0.92) as Rgb;
  return out;
}

/** A poster colour as a spine: never near-white, the title readable on it. */
export function shelfSpine(hex: string): SpineColor {
  return readableSpine(toHex(capLight(parseHex(hex))));
}

/**
 * A title that is done already steps back: its own colour with most of the saturation taken out (toward the grey of
 * the same lightness), so the shelf stays varied and calm and nothing turns into a pale block. It is always dark
 * enough for white text at 4.5:1, so the one light done cap (--ds-done) stands out on every quiet spine.
 */
export function quietSpine(color: SpineColor): SpineColor {
  const rgb = parseHex(color.background);
  const grey = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  let quiet = capLight(rgb.map((channel) => grey + (channel - grey) * 0.22) as Rgb);
  const white = parseHex(LIGHT_TEXT);
  quiet = parseHex(toHex(quiet));
  // Measured on the rounded colour that is drawn, so a borderline grey never ends a hair under 4.5:1.
  for (let step = 0; step < 200 && contrastOf(quiet, white) < MIN_CONTRAST; step += 1) quiet = parseHex(toHex(quiet.map((channel) => channel * 0.92) as Rgb));
  return { background: toHex(quiet), text: LIGHT_TEXT };
}

type Bucket = { weight: number; count: number; r: number; g: number; b: number };

function add(buckets: Map<number, Bucket>, key: number, weight: number, r: number, g: number, b: number) {
  const bucket = buckets.get(key) ?? { weight: 0, count: 0, r: 0, g: 0, b: 0 };
  bucket.weight += weight;
  bucket.count += 1;
  bucket.r += r;
  bucket.g += g;
  bucket.b += b;
  buckets.set(key, bucket);
}

function winner(buckets: Map<number, Bucket>): Bucket | null {
  let best: Bucket | null = null;
  for (const bucket of buckets.values()) if (!best || bucket.weight > best.weight) best = bucket;
  return best;
}

// Dominant colour of an RGBA pixel buffer: 16 steps per channel, weighted by
// saturation. Black and white only count when nothing else is there.
export function pickSpineColor(pixels: Uint8ClampedArray): SpineColor | null {
  const colour = new Map<number, Bucket>();
  const plain = new Map<number, Bucket>();
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const r = pixels[index]!;
    const g = pixels[index + 1]!;
    const b = pixels[index + 2]!;
    if (pixels[index + 3]! < 128) continue;
    const top = Math.max(r, g, b);
    const bottom = Math.min(r, g, b);
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    if (top < 40 || bottom > 215) {
      add(plain, key, 1, r, g, b);
    } else {
      add(colour, key, 0.05 + (top - bottom) / top, r, g, b);
    }
  }
  const chosen = winner(colour) ?? winner(plain);
  if (!chosen) return null;
  return readableSpine(toHex([chosen.r / chosen.count, chosen.g / chosen.count, chosen.b / chosen.count]));
}
