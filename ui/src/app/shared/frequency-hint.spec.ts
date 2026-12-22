import { TestBed } from '@angular/core/testing';

import { FrequencyHint, maxSpacing } from './frequency-hint';

describe('FrequencyHint', () => {
  it('gives a twentieth of the wavelength in the dielectric', () => {
    expect(maxSpacing(2.4, 4.3)).toBe(3);
    expect(maxSpacing(5.8, 4.3)).toBe(1.2);
    expect(maxSpacing(1, 1)).toBe(14.95);
  });

  it('warns only above the maximum', () => {
    const fixture = TestBed.createComponent(FrequencyHint);
    const page: HTMLElement = fixture.nativeElement;
    for (const [value, warns] of [[1, false], [3, false], [3.1, true], [NaN, false]] as const) {
      fixture.componentRef.setInput('value', value);
      fixture.detectChanges();
      expect(page.textContent).toContain('3 mm');
      expect(!!page.querySelector('.warn')).toBe(warns);
    }
  });
});
