import { Component, computed, inject, input } from '@angular/core';

import { Point } from '../../core/geometry';
import { elementSize, Size } from '../../shared/element-size';
import { Glyph } from '../../shared/glyph';
import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { Box, CornerShape, SMALLEST_MM } from './design';
import { Editor } from './editor';
import { SpotEdit } from './spot-edit';
import { TypedField } from './typed-field';

const GAP_PX = 44;
const EDGE_PX = 8;

/** Beside the shape and near the chosen point. If it does not fit whole, where it covers the least. */
export function placeCard([x, y]: Point, box: Box, { width, height }: Size, frame: Size): Point {
  const inside = (at: number, length: number, total: number) => Math.max(EDGE_PX, Math.min(at, total - length - EDGE_PX));
  const overlap = (left: number, top: number, gap: number) =>
    Math.max(0, Math.min(left + width, box[2] + gap) - Math.max(left, box[0] - gap)) *
    Math.max(0, Math.min(top + height, box[3] + gap) - Math.max(top, box[1] - gap));
  const places = [
    { at: [box[2] + GAP_PX, y - height / 2], away: box[2] - x },
    { at: [box[0] - GAP_PX - width, y - height / 2], away: x - box[0] },
    { at: [x - width / 2, box[3] + GAP_PX], away: box[3] - y },
    { at: [x - width / 2, box[1] - GAP_PX - height], away: y - box[1] },
  ].map(({ at, away }) => {
    const left = inside(at[0], width, frame.width);
    const top = inside(at[1], height, frame.height);
    const hidesSpot = x > left - EDGE_PX && x < left + width + EDGE_PX && y > top - EDGE_PX && y < top + height + EDGE_PX;
    // The worst is covering the chosen point; then the shape, and last the dimensions around it.
    const covers = (hidesSpot ? 1e9 : 0) + overlap(left, top, 0) * 100 + overlap(left, top, GAP_PX);
    return { at: [left, top] as const, away, covers };
  });
  return places.reduce((best, place) => (place.covers - best.covers || place.away - best.away) < 0 ? place : best).at;
}

/** What can be changed on the chosen corner or side of the drawing. */
@Component({
  selector: 'app-spot-card',
  imports: [Glyph, NumberField, Segmented, TypedField],
  templateUrl: './spot-card.html',
  styleUrl: './spot-card.css',
  host: {
    role: 'group',
    '[attr.aria-label]': 'edit.name()',
    '[style.left.px]': 'place()[0]',
    '[style.top.px]': 'place()[1]',
    '[style.max-height.px]': 'frame().height - 16',
    '[style.opacity]': 'size().width ? 1 : 0',
  },
})
export class SpotCard {
  readonly anchor = input.required<Point>();
  readonly box = input.required<Box>();
  readonly frame = input.required<Size>();

  protected readonly editor = inject(Editor);
  protected readonly edit = inject(SpotEdit);
  protected readonly size = elementSize();
  protected readonly smallest = SMALLEST_MM;
  protected readonly shapes: Option<CornerShape>[] = [
    { value: 'square', label: 'Square' },
    { value: 'cut', label: 'Chamfer' },
    { value: 'round', label: 'Fillet' },
  ];

  protected readonly place = computed(() => placeCard(this.anchor(), this.box(), this.size(), this.frame()));
}
