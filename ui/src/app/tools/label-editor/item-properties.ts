import { Component, inject } from '@angular/core';

import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { FINE_LINE_MM, FINE_TEXT_MM, isFine } from './checks';
import { Art, Boxed, boxOf, Fill, Hatch, hatchOf, holderOf, Item, Look, pathOf, Poly, resizeArt, round, scale } from './design';
import { Editor } from './editor';

@Component({
  selector: 'app-item-properties',
  imports: [NumberField, Segmented],
  templateUrl: './item-properties.html',
  styles: `
    .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .order { display: flex; gap: 6px; }
    .warn { color: var(--warn); }
  `,
})
export class ItemProperties {
  protected readonly editor = inject(Editor);
  protected readonly isFine = isFine;
  protected readonly hatchOf = hatchOf;
  protected readonly fineLine = FINE_LINE_MM;
  protected readonly fineText = FINE_TEXT_MM;
  protected readonly names: Record<Item['kind'], string> = { rect: 'Rectangle', ellipse: 'Ellipse', poly: 'Polygon', art: 'Imported drawing', line: 'Line', text: 'Text' };
  protected readonly fills: Option<Fill>[] = [
    { value: 'solid', label: 'Filled' },
    { value: 'hatch', label: 'Hatched' },
    { value: 'outline', label: 'Outline' },
    { value: 'cut', label: 'Cut out' },
  ];
  protected readonly looks: Option<Look>[] = [
    { value: 'boxed', label: 'In a box' },
    { value: 'cut', label: 'Cut out' },
    { value: 'plain', label: 'Plain' },
  ];

  /** NaN and out of range values stay typed in the field with their error, without touching the drawing. */
  protected set(id: string, values: Record<string, number>, min = -Infinity, max = Infinity): void {
    if (Object.values(values).every((v) => v >= min && v <= max)) this.editor.set(id, values);
  }

  protected setHatch(item: Boxed | Poly, values: Partial<Hatch>): void {
    const hatch = { ...hatchOf(item), ...values };
    if (hatch.gap >= 0.1 && hatch.gap <= 50 && Math.abs(hatch.angle) <= 180) this.editor.set(item.id, { hatch }, `hatch:${Object.keys(values)}`);
  }

  protected sizeOf(item: Poly): [number, number] {
    const [x0, y0, x1, y1] = boxOf(pathOf(item));
    return [round(x1 - x0), round(y1 - y0)];
  }

  protected resize(item: Poly, axis: 0 | 1, size: number): void {
    const now = this.sizeOf(item)[axis];
    if (size >= 0.1 && size <= 1000 && now && size !== now) this.editor.replace([item.id], () => scale(item, size / now), `size:${item.id}`);
  }

  protected resizeArt(item: Art, axis: 0 | 1, size: number): void {
    if (size >= 0.1 && size <= 1000) this.editor.replace([item.id], () => resizeArt(item, axis, size), `size:${item.id}`);
  }

  protected follow(item: Boxed, text: string | null): void {
    if (text === null) {
      this.editor.set(item.id, { width: item.width, height: item.height, fit: null }, '');
      return;
    }
    const inside = this.editor.texts().find((t) => holderOf(t, this.editor.items())?.id === item.id);
    const id = text || inside?.id || this.editor.texts()[0].id;
    this.editor.set(item.id, { fit: { text: id, margin: item.fit?.margin ?? 0.5 } }, '');
  }

  protected fitted(item: Boxed): 'width' | 'height' | '' {
    const side = this.editor.fittedSide(item);
    return side === null ? '' : side ? 'height' : 'width';
  }

  protected isMissing(font: string): boolean {
    return !!font && !this.editor.fonts().some((f) => f.toLowerCase() === font.toLowerCase());
  }

  protected valueOf(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }

  protected checkedOf(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }
}
