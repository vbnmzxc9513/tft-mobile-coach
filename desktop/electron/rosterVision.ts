import type { DetectedBenchSlot, NormalizedBox } from './visionEngine';

type Pixels = { data: Uint8Array; width: number; height: number };
const rectangle = (image: Pixels, box: NormalizedBox) => ({
  left: Math.max(0, Math.round(box.x * image.width)),
  top: Math.max(0, Math.round(box.y * image.height)),
  right: Math.min(image.width, Math.round((box.x + box.w) * image.width)),
  bottom: Math.min(image.height, Math.round((box.y + box.h) * image.height)),
});

export function scanBenchSlot(image: Pixels, box: NormalizedBox, slot: number): DetectedBenchSlot {
  const { data, width, height } = image;
  const { left, right, top, bottom } = rectangle(image, box);
  const minRun = Math.max(8, Math.round((right - left) * 0.42));
  let best = 0, bestX = 0, bestY = 0;
  let lastLeft = 0, lastRight = 0, lastY = -2;
  const green = (p: number) => data[p + 1] > 135 && data[p + 1] - data[p + 2] > 55 && data[p + 1] - data[p] > 50;
  for (let y = top; y < bottom; y++) {
    let rowLeft = 0, rowRight = 0;
    for (let x = left; x < right;) {
      if (!green((y * width + x) * 4)) { x++; continue; }
      const start = x++;
      while (x < right && green((y * width + x) * 4)) x++;
      if (x - start > rowRight - rowLeft) { rowLeft = start; rowRight = x; }
    }
    const overlap = Math.min(rowRight, lastRight) - Math.max(rowLeft, lastLeft);
    if (lastY === y - 1 && overlap >= minRun && overlap > best) {
      best = overlap;
      bestX = Math.min(rowLeft, lastLeft);
      bestY = lastY;
    }
    if (rowRight - rowLeft >= minRun) { lastLeft = rowLeft; lastRight = rowRight; lastY = y; }
  }
  if (best < minRun) return { slot, occupied: false, starLevel: null, confidence: 0 };
  const scale = width / 960;
  const colors = [0, 0, 0, 0];
  for (let y = Math.max(0, bestY - Math.max(1, Math.round(2 * scale))); y < Math.min(height, bestY + Math.max(3, Math.round(8 * scale))); y++) {
    for (let x = Math.max(0, bestX - Math.max(5, Math.round(15 * scale))); x < bestX; x++) {
      const p = (y * width + x) * 4;
      const [b, g, r] = [data[p], data[p + 1], data[p + 2]];
      if (r > 190 && g > 155 && b < 100) colors[3]++;
      else if (r > 160 && g > 175 && b > 185 && Math.abs(r - b) < 45) colors[2]++;
      else if (r > 130 && r > g && g > b && r - b > 35) colors[1]++;
    }
  }
  const stars = ([1, 2, 3] as const).find((star) => colors[star] >= Math.max(3, Math.round(5 * scale * scale))
    && colors.every((count, index) => index === star || colors[star] >= count * 1.2));
  return { slot, occupied: true, starLevel: stars ?? null, confidence: Math.min(1, best / (right - left) + 0.3) };
}

export function shopGlow(image: Pixels, box: NormalizedBox) {
  const { data, width } = image;
  const { left, right, top, bottom } = rectangle(image, box);
  const w = right - left;
  const h = bottom - top;
  if (w < 10 || h < 10) return { gold: 0, cyan: 0 };
  let gold = 0, cyan = 0, count = 0;
  for (let y = top; y < top + Math.floor(h * 0.65); y++) {
    for (let x = left; x < right; x++) {
      if (y - top >= h * 0.05 && x - left >= w * 0.04 && right - x > w * 0.04) continue;
      const p = (y * width + x) * 4;
      const [b, g, r] = [data[p], data[p + 1], data[p + 2]];
      if (r > 205 && g > 172 && g - b > 62 && r - g < 75) gold++;
      if (g > 192 && b > 205 && Math.min(g, b) - r > 54) cyan++;
      count++;
    }
  }
  return { gold: gold / count, cyan: cyan / count };
}

export function classifyShopGlow(signal: ReturnType<typeof shopGlow>, peers: ReturnType<typeof shopGlow>[]) {
  if (!peers.length) return null;
  const baseline = (key: 'gold' | 'cyan') => peers.map((peer) => peer[key]).sort((a, b) => a - b)[Math.floor(peers.length / 2)];
  const gold = signal.gold - baseline('gold');
  const cyan = signal.cyan - baseline('cyan');
  if (signal.gold >= 0.22 && gold >= 0.14 && gold > cyan) return 'upgrade';
  if (signal.cyan >= 0.20 && cyan >= 0.13) return 'pair';
  return null;
}
