// SVG path builders for lines and areas through points, with the monotone curve (it never overshoots
// between points, so a running total never appears to dip). Coordinates are rounded to 3 decimals, as the
// paths always were.

interface PathContext {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void;
  closePath(): void;
}

class Path implements PathContext {
  private x0: number | null = null;
  private y0: number | null = null;
  private x1: number | null = null;
  private y1: number | null = null;
  text = '';
  private n(v: number): number { return Math.round(v * 1000) / 1000; }
  moveTo(x: number, y: number): void { this.x0 = this.x1 = +x; this.y0 = this.y1 = +y; this.text += `M${this.n(x)},${this.n(y)}`; }
  closePath(): void { if (this.x1 !== null) { this.x1 = this.x0; this.y1 = this.y0; this.text += 'Z'; } }
  lineTo(x: number, y: number): void { this.x1 = +x; this.y1 = +y; this.text += `L${this.n(x)},${this.n(y)}`; }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    this.x1 = +x; this.y1 = +y;
    this.text += `C${this.n(x1)},${this.n(y1)},${this.n(x2)},${this.n(y2)},${this.n(x)},${this.n(y)}`;
  }
}

export interface Curve {
  areaStart(): void;
  areaEnd(): void;
  lineStart(): void;
  lineEnd(): void;
  point(x: number, y: number): void;
}

export type CurveFactory = (context: PathContext) => Curve;

class Linear implements Curve {
  private line = NaN;
  private at = 0;
  private context: PathContext;
  constructor(context: PathContext) { this.context = context; }
  areaStart(): void { this.line = 0; }
  areaEnd(): void { this.line = NaN; }
  lineStart(): void { this.at = 0; }
  lineEnd(): void {
    if (this.line || (this.line !== 0 && this.at === 1)) this.context.closePath();
    this.line = 1 - this.line;
  }
  point(x: number, y: number): void {
    x = +x; y = +y;
    switch (this.at) {
      case 0: this.at = 1; if (this.line) this.context.lineTo(x, y); else this.context.moveTo(x, y); break;
      case 1: this.at = 2; // falls through
      default: this.context.lineTo(x, y); break;
    }
  }
}

export const curveLinear: CurveFactory = (context) => new Linear(context);

function sign(x: number): number { return x < 0 ? -1 : 1; }

class MonotoneX implements Curve {
  private line = NaN;
  private at = 0;
  private x0 = NaN; private y0 = NaN; private x1 = NaN; private y1 = NaN; private t0 = NaN;
  private context: PathContext;
  constructor(context: PathContext) { this.context = context; }
  private slope3(x2: number, y2: number): number {
    const h0 = this.x1 - this.x0, h1 = x2 - this.x1;
    const s0 = (this.y1 - this.y0) / (h0 || (h1 < 0 ? -0 : 0)), s1 = (y2 - this.y1) / (h1 || (h0 < 0 ? -0 : 0));
    const p = (s0 * h1 + s1 * h0) / (h0 + h1);
    return (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
  }
  private slope2(t: number): number {
    const h = this.x1 - this.x0;
    return h ? (3 * (this.y1 - this.y0) / h - t) / 2 : t;
  }
  private hermite(t0: number, t1: number): void {
    const dx = (this.x1 - this.x0) / 3;
    this.context.bezierCurveTo(this.x0 + dx, this.y0 + dx * t0, this.x1 - dx, this.y1 - dx * t1, this.x1, this.y1);
  }
  areaStart(): void { this.line = 0; }
  areaEnd(): void { this.line = NaN; }
  lineStart(): void { this.x0 = this.x1 = this.y0 = this.y1 = this.t0 = NaN; this.at = 0; }
  lineEnd(): void {
    switch (this.at) {
      case 2: this.context.lineTo(this.x1, this.y1); break;
      case 3: this.hermite(this.t0, this.slope2(this.t0)); break;
    }
    if (this.line || (this.line !== 0 && this.at === 1)) this.context.closePath();
    this.line = 1 - this.line;
  }
  point(x: number, y: number): void {
    let t1 = NaN;
    x = +x; y = +y;
    if (x === this.x1 && y === this.y1) return;
    switch (this.at) {
      case 0: this.at = 1; if (this.line) this.context.lineTo(x, y); else this.context.moveTo(x, y); break;
      case 1: this.at = 2; break;
      case 2: this.at = 3; t1 = this.slope3(x, y); this.hermite(this.slope2(t1), t1); break;
      default: t1 = this.slope3(x, y); this.hermite(this.t0, t1); break;
    }
    this.x0 = this.x1; this.x1 = x;
    this.y0 = this.y1; this.y1 = y;
    this.t0 = t1;
  }
}

export const curveMonotoneX: CurveFactory = (context) => new MonotoneX(context);

type Accessor<D> = (d: D, i: number, data: D[]) => number;
type Defined<D> = (d: D, i: number, data: D[]) => boolean;

export interface Line<D> {
  (data: Iterable<D>): string | null;
  x(f: Accessor<D> | number): Line<D>;
  y(f: Accessor<D> | number): Line<D>;
  defined(f: Defined<D> | boolean): Line<D>;
  curve(c: CurveFactory): Line<D>;
}

const constant = <T,>(v: T) => () => v;

export function line<D = [number, number]>(): Line<D> {
  let x: Accessor<D> = (d) => (d as unknown as number[])[0];
  let y: Accessor<D> = (d) => (d as unknown as number[])[1];
  let defined: Defined<D> = () => true;
  let curve = curveLinear;
  const shape = ((input: Iterable<D>) => {
    const data = Array.from(input);
    const n = data.length;
    const buffer = new Path();
    const out = curve(buffer);
    let on = false;
    for (let i = 0; i <= n; ++i) {
      if (!(i < n && defined(data[i], i, data)) === on) {
        if ((on = !on)) out.lineStart(); else out.lineEnd();
      }
      if (on) out.point(+x(data[i], i, data), +y(data[i], i, data));
    }
    return buffer.text || null;
  }) as Line<D>;
  shape.x = (f) => { x = typeof f === 'function' ? f : constant(+f); return shape; };
  shape.y = (f) => { y = typeof f === 'function' ? f : constant(+f); return shape; };
  shape.defined = (f) => { defined = typeof f === 'function' ? f : constant(!!f); return shape; };
  shape.curve = (c) => { curve = c; return shape; };
  return shape;
}

export interface Area<D> {
  (data: Iterable<D>): string | null;
  x(f: Accessor<D> | number): Area<D>;
  y0(f: Accessor<D> | number): Area<D>;
  y1(f: Accessor<D> | number): Area<D>;
  y(f: Accessor<D> | number): Area<D>;
  defined(f: Defined<D> | boolean): Area<D>;
  curve(c: CurveFactory): Area<D>;
}

export function area<D = [number, number]>(): Area<D> {
  let x0: Accessor<D> = (d) => (d as unknown as number[])[0];
  let y0: Accessor<D> = constant(0);
  let y1: Accessor<D> | null = (d) => (d as unknown as number[])[1];
  let defined: Defined<D> = () => true;
  let curve = curveLinear;
  const shape = ((input: Iterable<D>) => {
    const data = Array.from(input);
    const n = data.length;
    const x0z = new Array<number>(n), y0z = new Array<number>(n);
    const buffer = new Path();
    const out = curve(buffer);
    let on = false;
    let j = 0;
    for (let i = 0; i <= n; ++i) {
      if (!(i < n && defined(data[i], i, data)) === on) {
        if ((on = !on)) {
          j = i;
          out.areaStart();
          out.lineStart();
        } else {
          out.lineEnd();
          out.lineStart();
          for (let k = i - 1; k >= j; --k) out.point(x0z[k], y0z[k]);
          out.lineEnd();
          out.areaEnd();
        }
      }
      if (on) {
        x0z[i] = +x0(data[i], i, data);
        y0z[i] = +y0(data[i], i, data);
        out.point(x0z[i], y1 ? +y1(data[i], i, data) : y0z[i]);
      }
    }
    return buffer.text || null;
  }) as Area<D>;
  shape.x = (f) => { x0 = typeof f === 'function' ? f : constant(+f); return shape; };
  shape.y0 = (f) => { y0 = typeof f === 'function' ? f : constant(+f); return shape; };
  shape.y1 = (f) => { y1 = typeof f === 'function' ? f : constant(+f); return shape; };
  shape.y = (f) => { y0 = typeof f === 'function' ? f : constant(+f); y1 = null; return shape; };
  shape.defined = (f) => { defined = typeof f === 'function' ? f : constant(!!f); return shape; };
  shape.curve = (c) => { curve = c; return shape; };
  return shape;
}
