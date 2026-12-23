import { TestBed } from '@angular/core/testing';

import { version } from '../../../package.json';
import { About } from './about';

describe('About', () => {
  it('says the version and opens the website outside the window', async () => {
    const fixture = TestBed.createComponent(About);
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.textContent).toContain(`Version ${version}`);
    const link = page.querySelector('a')!;
    expect([link.href, link.target]).toEqual(['https://jannelectronics.com/', '_blank']);
  });
});
