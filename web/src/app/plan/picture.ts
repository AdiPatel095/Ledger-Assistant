// A projection, turned into what the chart draws.

import type { ProjectionResult } from '../../core/index.ts';
import type { Column, Picture } from './Horizon.tsx';
import { bucketValue, LAYERS, pointLabel, shown, yearIndex } from './model.ts';

/** One column for "now" and one for the end of every year of the plan. */
export const columnsOf = (result: ProjectionResult): Column[] => result.points.map((p) => ({ label: pointLabel(p), year: p.year }));

export function pictureOf(result: ProjectionResult, real: boolean, key: string, name: string): Picture {
  const points = result.points;
  const each = (value: (p: (typeof points)[number]) => number): number[] => points.map((p) => shown(p, value(p), real));
  const unfunded = points.map((p) => p.shortfall > 0.5);
  const from = unfunded.indexOf(true);
  return {
    key, name,
    assets: LAYERS.map((l) => each((p) => bucketValue(p, l.id))),
    below: [each((p) => p.debt), each((p) => p.shortfall)],
    need: each((p) => p.fiNumber),
    independent: yearIndex(result, result.fiYear),
    short: from >= 0 ? [from, unfunded.lastIndexOf(true)] : undefined,
  };
}

/** What a future would own in each column: every kind of asset together. */
export const totalsOf = (result: ProjectionResult, real: boolean): number[] => result.points.map((p) => shown(p, p.assets, real));
