import type { NormalizedBox } from './visionEngine';

type Pixels = { data: Uint8Array; width: number; height: number };

// TFT's standalone client anchors the shop to the bottom centre. The Windows
// title bar is outside that game viewport and must not participate in scaling.
export function standaloneShopLayout(image: Pixels) {
  const { width, height, data } = image;
  const chromeSamples = [0.15, 0.3, 0.45, 0.6, 0.75, 0.85].map((fraction) => Math.round(width * fraction));
  const isBlackRow = (y: number) => chromeSamples.every((x) => {
    const p = (y * width + x) * 4;
    return Math.max(data[p], data[p + 1], data[p + 2]) < 12;
  });
  let padding = 0;
  while (padding < height * 0.025 && isBlackRow(padding)) padding++;
  const chromeLimit = Math.min(64, Math.round(height * 0.07));
  const isWhiteRow = (y: number) => chromeSamples.filter((x) => {
    const p = (y * width + x) * 4;
    return Math.min(data[p], data[p + 1], data[p + 2]) >= 225;
  }).length >= 5;
  let titleStart = padding;
  // Resampling a black-padded window can add a gray row before the title bar.
  while (titleStart < height * 0.025 && !isWhiteRow(titleStart)) titleStart++;
  if (!isWhiteRow(titleStart)) titleStart = padding;
  let titleHeight = titleStart;
  const background = (titleStart * width + chromeSamples[1]) * 4;
  for (let y = titleStart; y < chromeLimit; y++) {
    let matching = 0;
    for (const x of chromeSamples) {
      const p = (y * width + x) * 4;
      if ([0, 1, 2].every((channel) => Math.abs(data[p + channel] - data[background + channel]) < 18)) matching++;
    }
    if (matching < 5) break;
    titleHeight = y + 1;
  }
  // A flat game background alone is not sufficient evidence of window chrome.
  if (titleHeight - titleStart < height * 0.015 || titleHeight >= chromeLimit - 1) titleHeight = 0;
  let bottom = height;
  let scale = (bottom - titleHeight) / 802;
  const viewportY = (y: number) => (titleHeight + y * scale) / height;
  const leftBox = (x: number, y: number, w: number, h: number): NormalizedBox => ({
    x: x * scale / width, y: viewportY(y), w: w * scale / width, h: h * scale / height,
  });
  const rect = (x: number, y: number, w: number, h: number): NormalizedBox => ({
    x: (width / 2 + x * scale) / width,
    y: (bottom + y * scale) / height,
    w: w * scale / width,
    h: h * scale / height,
  });
  const goldenPixels = (box: NormalizedBox, centered = false) => {
    let score = 0;
    const cx = (box.x + box.w / 2) * width;
    const cy = (box.y + box.h / 2) * height;
    for (let y = Math.max(0, Math.round(box.y * height)); y < Math.min(height, Math.round((box.y + box.h) * height)); y++) {
      for (let x = Math.max(0, Math.round(box.x * width)); x < Math.min(width, Math.round((box.x + box.w) * width)); x++) {
        const p = (y * width + x) * 4;
        const [b, g, r] = [data[p], data[p + 1], data[p + 2]];
        if (r > 135 && g > 105 && b < 135 && r > b + 25) {
          score += centered ? Math.max(0, 1 - Math.hypot((x - cx) / (6 * scale), (y - cy) / (5 * scale))) : 1;
        }
      }
    }
    return score;
  };
  // Require both XP and reroll cost icons. Item selections and darkened planner
  // overlays must not produce shop champions, or false purchases in the ledger.
  const minimum = Math.max(2, Math.round(4 * scale * scale));
  let visible = goldenPixels(rect(-448, -86, 22, 17)) >= minimum &&
    goldenPixels(rect(-448, -30, 22, 17)) >= minimum;
  if (!visible && (titleHeight > 0 || padding > 0)) {
    // Monitor captures can include the taskbar. Window thumbnails may include
    // a black border. Locate the two shop controls before anchoring the cards.
    let best = { score: 0, bottom: height };
    for (bottom = Math.round(height * 0.92); bottom <= height; bottom++) {
      scale = (bottom - titleHeight) / 802;
      const xp = goldenPixels(rect(-447, -84, 14, 12), true);
      const reroll = goldenPixels(rect(-447, -28, 14, 12), true);
      const score = Math.min(xp, reroll);
      if (score > best.score) best = { score, bottom };
    }
    visible = best.score >= Math.max(1.1, 2.4 * ((best.bottom - titleHeight) / 802) ** 2);
    bottom = visible ? best.bottom : height;
    scale = (bottom - titleHeight) / 802;
  }
  const right = (x: number) => Math.round(width - x * scale);
  const gold = (x: number, y: number) => {
    const p = (y * width + right(x)) * 4;
    const [b, g, r] = [data[p], data[p + 1], data[p + 2]];
    return r >= 85 && r - g >= 9 && g - b >= 16;
  };
  const hpBoxes: Array<{ score: number; y: number; box: NormalizedBox }> = [];
  // The owner's large health plate has a gold point at its left edge and
  // a gold lower rim. Opponent rows have smaller numbers closer to the edge.
  for (const inset of [0, 4]) {
    for (let y = Math.round(titleHeight + 104 * scale); y < bottom - 168 * scale; y++) {
      const at = (offset: number) => y + Math.round(offset * scale);
      const point = [102, 100, 98, 96, 94, 92].reduce((count, x) =>
        count + [-3, 0, 3].filter((dy) => gold(x + inset, at(dy))).length, 0);
      if (point < 3) continue;
      const rim = Math.max(...[13, 15, 17, 19].map((dy) =>
        [94, 90, 86, 82, 78, 74, 70, 66].filter((x) => gold(x + inset, at(dy))).length));
      if (rim < 3) continue;
      const dark = [-10, 10].reduce((count, dy) => count + [90, 85, 80, 75, 70, 65].filter((x) => {
        const p = (at(dy) * width + right(x + inset)) * 4;
        return Math.max(data[p], data[p + 1], data[p + 2]) < 75;
      }).length, 0);
      if (dark < 10) continue;
      hpBoxes.push({ score: Math.min(9, point) + rim + dark, y, box: {
        x: (width - (92 + inset) * scale) / width, y: at(-10) / height,
        w: 31 * scale / width, h: 21 * scale / height,
      } });
    }
    if (hpBoxes.length) break;
  }
  hpBoxes.sort((a, b) => b.score - a.score);
  const health = hpBoxes.filter((p, i) => !hpBoxes.slice(0, i).some((other) => Math.abs(p.y - other.y) < 12 * scale));
  return {
    visible,
    titleHeight,
    hasBottomInset: bottom < height * 0.98,
    stage: { ...rect(-139, 0, 11, 14), y: viewportY(5) },
    round: { ...rect(-125, 0, 14, 16), y: viewportY(4) },
    roundInset: { ...rect(-122, 0, 15, 16), y: viewportY(3) },
    roundLabel: { ...rect(-139, 0, 29, 16), y: viewportY(4) },
    level: rect(-420, -148, 20, 21),
    gold: rect(41, -147, 35, 23),
    health,
    items: Array.from({ length: 10 }, (_, slot) => leftBox(7, 194 + slot * 40, 34, 34)),
    traits: Array.from({ length: 10 }, (_, slot) => {
      const centerY = 210 + slot * 39.3;
      // Filled badges show a separate count tile. Inactive rows put their
      // numerator below the name, next to the slash and next breakpoint.
      const filled = [51, 54, 68, 71].filter((x) => {
        const p = (Math.round(viewportY(centerY) * height) * width + Math.round(x * scale)) * 4;
        return data[p] + data[p + 1] + data[p + 2] >= 165;
      }).length >= 2;
      return {
        filled,
        iconBoxes: [7, 9].flatMap((radius) => [-1, 0, 1].map((dy) =>
          leftBox(61 - radius, centerY + dy - radius, radius * 2, radius * 2))),
        countBoxes: filled ? [leftBox(84, centerY - 9, 13, 18), leftBox(82, centerY - 10, 16, 21)]
          : [leftBox(84, centerY + 3, 7, 12)],
      };
    }),
    mapViewportBox: (box: NormalizedBox): NormalizedBox => ({
      x: box.x, y: viewportY(box.y * 802), w: box.w, h: box.h * 802 * scale / height,
    }),
    cards: Array.from({ length: 5 }, (_, slot) => rect(-303 + slot * 151, -114, 143, 88)),
  };
}

export function shopPortraitBox(card: NormalizedBox): NormalizedBox {
  // Apply the same crop used by S19/build_fingerprints.py to the real card art.
  return { x: card.x + card.w * 0.06, y: card.y + card.h * 0.08, w: card.w * 0.88, h: card.h * 0.74 };
}

export function maskShopTraitLabels(vec: ArrayLike<number>, width: number, height: number): number[] {
  const start = Math.floor(width * 5 / 12);
  const result: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = start; x < width; x++) {
      for (let channel = 0; channel < 3; channel++) result.push(vec[(y * width + x) * 3 + channel]);
    }
  }
  return result;
}

// Match a handful of points inside the captured window against a tiny image of
// the monitor. The monitor and game captures use different coordinate systems.
export function findShopViewport(game: Pixels, screen: Pixels, previous?: NormalizedBox | null): NormalizedBox | null {
  const samples = [[.19,.24],[.36,.23],[.57,.24],[.76,.27],[.24,.39],[.46,.38],
    [.69,.43],[.31,.52],[.57,.57],[.79,.56],[.21,.67],[.63,.69]].map(([x, y]) => {
    const p = (Math.round(x * game.width) + Math.round(y * game.height) * game.width) * 4;
    return { x, y, color: [game.data[p], game.data[p + 1], game.data[p + 2]] };
  });
  const distinct = new Set(samples.map(({ color }) => color.map((value) => value >> 5).join(',')));
  if (distinct.size < 6) return null;
  const aspect = game.width / game.height;
  if (previous) {
    const width = previous.w * screen.width;
    const height = previous.h * screen.height;
    if (Math.abs(height - width / aspect) < 1.5) {
      const error = samples.reduce((sum, { x, y, color }) => {
        const px = Math.round(previous.x * screen.width) + Math.round(x * width);
        const py = Math.round(previous.y * screen.height) + Math.round(y * height);
        const p = (py * screen.width + px) * 4;
        return sum + color.reduce((diff, channel, i) => diff + Math.abs(screen.data[p + i] - channel), 0);
      }, 0);
      if (error <= samples.length * 3 * 19) return previous;
    }
  }
  let best: { x: number; y: number; w: number; h: number; error: number } | undefined;
  const candidates: NonNullable<typeof best>[] = [];
  for (let w = Math.round(screen.width * .42); w <= screen.width; w++) {
    const h = Math.round(w / aspect);
    if (h > screen.height + 2) continue;
    const points = samples.map((s) => ({
      dx: Math.round(s.x * w), dy: Math.round(s.y * h), color: s.color,
    }));
    for (let y = -2; y <= screen.height - h + 2; y++) {
      for (let x = -2; x <= screen.width - w + 2; x++) {
        let error = 0;
        for (const { dx, dy, color } of points) {
          const p = ((y + dy) * screen.width + x + dx) * 4;
          error += Math.abs(screen.data[p] - color[0]) + Math.abs(screen.data[p + 1] - color[1]) +
            Math.abs(screen.data[p + 2] - color[2]);
          if (error > 12 * 3 * 34) break;
        }
        if (error > 12 * 3 * 34) continue;
        const candidate = { x, y, w, h, error };
        candidates.push(candidate);
        if (!best || error < best.error) best = candidate;
      }
    }
  }
  if (!best || best.error > 12 * 3 * 23) return null;
  const match = best;
  if (candidates.some((p) => (Math.abs(p.x - match.x) > 3 || Math.abs(p.y - match.y) > 3 ||
      Math.abs(p.w - match.w) > 4) && p.error < match.error + 12 * 3 * 5)) return null;
  return { x: match.x / screen.width, y: match.y / screen.height,
    w: match.w / screen.width, h: match.h / screen.height };
}
