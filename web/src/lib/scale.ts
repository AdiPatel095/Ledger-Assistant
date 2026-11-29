// Linear scales and "nice" tick values. The tick arithmetic is the long-standing one charts use (steps of
// 1, 2 or 5 times a power of ten), so axis labels land on the same values they always have.

const e10 = Math.sqrt(50), e5 = Math.sqrt(10), e2 = Math.sqrt(2);

function tickSpec(start: number, stop: number, count: number): [number, number, number] {
  const step = (stop - start) / Math.max(0, count);
  const power = Math.floor(Math.log10(step));
  const error = step / Math.pow(10, power);
  const factor = error >= e10 ? 10 : error >= e5 ? 5 : error >= e2 ? 2 : 1;
  let i1: number, i2: number, inc: number;
  if (power < 0) {
    inc = Math.pow(10, -power) / factor;
    i1 = Math.round(start * inc);
    i2 = Math.round(stop * inc);
    if (i1 / inc < start) ++i1;
    if (i2 / inc > stop) --i2;
    inc = -inc;
  } else {
    inc = Math.pow(10, power) * factor;
    i1 = Math.round(start / inc);
    i2 = Math.round(stop / inc);
    if (i1 * inc < start) ++i1;
    if (i2 * inc > stop) --i2;
  }
  if (i2 < i1 && 0.5 <= count && count < 2) return tickSpec(start, stop, count * 2);
  return [i1, i2, inc];
}

export function ticks(start: number, stop: number, count: number): number[] {
  stop = +stop; start = +start; count = +count;
  if (!(count > 0)) return [];
  if (start === stop) return [start];
  const reverse = stop < start;
  const [i1, i2, inc] = reverse ? tickSpec(stop, start, count) : tickSpec(start, stop, count);
  if (!(i2 >= i1)) return [];
  const n = i2 - i1 + 1;
  const out = new Array<number>(n);
  if (reverse) {
    if (inc < 0) for (let i = 0; i < n; ++i) out[i] = (i2 - i) / -inc;
    else for (let i = 0; i < n; ++i) out[i] = (i2 - i) * inc;
  } else {
    if (inc < 0) for (let i = 0; i < n; ++i) out[i] = (i1 + i) / -inc;
    else for (let i = 0; i < n; ++i) out[i] = (i1 + i) * inc;
  }
  return out;
}

export function tickIncrement(start: number, stop: number, count: number): number {
  return tickSpec(+start, +stop, +count)[2];
}

export interface ScaleLinear {
  (value: number): number;
  domain(): number[];
  domain(values: number[]): ScaleLinear;
  range(): number[];
  range(values: number[]): ScaleLinear;
  clamp(on: boolean): ScaleLinear;
  invert(value: number): number;
  ticks(count?: number): number[];
  nice(count?: number): ScaleLinear;
  copy(): ScaleLinear;
}

export function scaleLinear(domainIn: number[] = [0, 1], rangeIn: number[] = [0, 1]): ScaleLinear {
  let domain = domainIn.map(Number);
  let range = rangeIn.map(Number);
  let clamped = false;
  const map = (v: number, d: number[], r: number[]) => {
    // Piecewise for poly-linear domains, like the familiar scales.
    const n = Math.min(d.length, r.length) - 1;
    let i = 1;
    if (n > 1) {
      const asc = d[n] >= d[0];
      while (i < n && (asc ? v > d[i] : v < d[i])) i++;
    }
    const d0 = d[i - 1], d1 = d[i], r0 = r[i - 1], r1 = r[i];
    let t = d1 - d0 ? (v - d0) / (d1 - d0) : 0.5;
    if (Number.isNaN(t)) t = 0.5;
    if (clamped) t = Math.max(0, Math.min(1, t));
    return r0 + (r1 - r0) * t;
  };
  const scale = ((v: number) => map(+v, domain, range)) as ScaleLinear;
  scale.domain = ((values?: number[]) => {
    if (!values) return domain.slice();
    domain = values.map(Number);
    return scale;
  }) as ScaleLinear['domain'];
  scale.range = ((values?: number[]) => {
    if (!values) return range.slice();
    range = values.map(Number);
    return scale;
  }) as ScaleLinear['range'];
  scale.clamp = (on: boolean) => { clamped = !!on; return scale; };
  scale.invert = (v: number) => map(+v, range, domain);
  scale.ticks = (count = 10) => ticks(domain[0], domain[domain.length - 1], count);
  scale.nice = (count = 10) => {
    const d = domain.slice();
    let i0 = 0, i1 = d.length - 1;
    let start = d[i0], stop = d[i1];
    let prestep: number | undefined, step: number;
    let maxIter = 10;
    if (stop < start) { [start, stop] = [stop, start]; [i0, i1] = [i1, i0]; }
    while (maxIter-- > 0) {
      step = tickIncrement(start, stop, count);
      if (step === prestep) { d[i0] = start; d[i1] = stop; domain = d; return scale; }
      else if (step > 0) { start = Math.floor(start / step) * step; stop = Math.ceil(stop / step) * step; }
      else if (step < 0) { start = Math.ceil(start * step) / step; stop = Math.floor(stop * step) / step; }
      else break;
      prestep = step;
    }
    return scale;
  };
  scale.copy = () => scaleLinear(domain, range).clamp(clamped);
  return scale;
}
