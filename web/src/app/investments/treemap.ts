// Laying blocks out to scale: every block's area is its share of the whole, kept as close to square as the
// space allows (the "squarified" treemap). Values must come largest first.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One rectangle per value, in the same order, together filling `box`. */
export function squarify(values: number[], box: Rect): Rect[] {
  const total = values.reduce((n, v) => n + Math.max(0, v), 0);
  const out: Rect[] = values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  if (!(total > 0) || box.w <= 0 || box.h <= 0) return out;
  const scale = (box.w * box.h) / total;
  const area = (i: number) => Math.max(0, values[i]) * scale;
  let { x, y, w, h } = box;
  let start = 0;
  while (start < values.length) {
    // A strip runs along the shorter side; it takes blocks for as long as that keeps them squarer.
    const side = Math.min(w, h);
    let end = start, sum = 0, worst = Infinity;
    while (end < values.length) {
      const next = sum + area(end);
      const ratio = next > 0 ? Math.max((side * side * area(start)) / (next * next), (next * next) / (side * side * Math.max(area(end), 1e-9))) : Infinity;
      if (end > start && ratio > worst) break;
      worst = ratio;
      sum = next;
      end++;
    }
    const thick = side > 0 ? sum / side : 0;
    let along = 0;
    for (let i = start; i < end; i++) {
      const length = thick > 0 ? area(i) / thick : 0;
      out[i] = w >= h ? { x, y: y + along, w: thick, h: length } : { x: x + along, y, w: length, h: thick };
      along += length;
    }
    if (w >= h) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    start = end;
  }
  return out;
}

/** A rectangle pulled in by `gap` on every side, never below nothing. */
export function inset(r: Rect, gap: number): Rect {
  const dx = Math.min(gap, r.w / 2), dy = Math.min(gap, r.h / 2);
  return { x: r.x + dx, y: r.y + dy, w: Math.max(0, r.w - dx * 2), h: Math.max(0, r.h - dy * 2) };
}

/**
 * `r` grown (or shrunk) so its area is `multiple` times what it was, held inside `bounds`: a block at the
 * left edge grows to the right, one in the middle grows evenly, and one that would outgrow the bounds one
 * way takes the area the other way. Several multiples of one block nest inside each other.
 */
export function grown(r: Rect, multiple: number, bounds: Rect): Rect {
  const area = r.w * r.h * Math.max(0, multiple);
  const s = Math.sqrt(Math.max(0, multiple));
  let w = r.w * s, h = r.h * s;
  if (h > bounds.h) {
    h = bounds.h;
    w = area / h;
  }
  if (w > bounds.w) {
    w = bounds.w;
    h = Math.min(bounds.h, area / w);
  }
  const fx = bounds.w > r.w ? Math.min(1, Math.max(0, (r.x - bounds.x) / (bounds.w - r.w))) : 0.5;
  const fy = bounds.h > r.h ? Math.min(1, Math.max(0, (r.y - bounds.y) / (bounds.h - r.h))) : 0.5;
  return { x: r.x - (w - r.w) * fx, y: r.y - (h - r.h) * fy, w, h };
}
