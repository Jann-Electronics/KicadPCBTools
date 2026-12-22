import { Component, inject } from '@angular/core';

import { NumberField } from '../../shared/number-field';
import { Option, Segmented } from '../../shared/segmented';
import { FINE_LINE_MM, FINE_TEXT_MM, isFine } from './checks';
import { Fill, holderOf, Item, Look, Rect } from './design';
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
  protected readonly fineLine = FINE_LINE_MM;
  protected readonly fineText = FINE_TEXT_MM;
  protected readonly names: Record<Item['kind'], string> = { rect: 'Rectangle', poly: 'Polygon', line: 'Line', text: 'Text' };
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

  protected follow(item: Rect, text: string | null): void {
    if (text === null) {
      this.editor.set(item.id, { width: item.width, height: item.height, fit: null }, '');
      return;
    }
    const inside = this.editor.texts().find((t) => holderOf(t, this.editor.items())?.id === item.id);
    const id = text || inside?.id || this.editor.texts()[0].id;
    this.editor.set(item.id, { fit: { text: id, margin: item.fit?.margin ?? 0.5 } }, '');
  }

  protected fitted(item: Rect): 'width' | 'height' | '' {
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
