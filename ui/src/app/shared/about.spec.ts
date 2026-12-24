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
    const report = new URL(page.querySelectorAll('a')[2].href);
    expect([report.pathname, report.searchParams.get('template'), report.searchParams.get('version')])
      .toEqual(['/Jann-Electronics/KicadPCBTools/issues/new', 'bug_report.yml', version]);
    for (const each of page.querySelectorAll('a')) {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      each.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
    }
  });
});
