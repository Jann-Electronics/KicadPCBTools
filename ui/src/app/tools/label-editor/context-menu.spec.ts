import { TestBed } from '@angular/core/testing';

import { ContextMenu, MenuEntry } from './context-menu';

describe('ContextMenu', () => {
  const ran: string[] = [];
  const entry = (label: string, values: Partial<MenuEntry> = {}): MenuEntry => ({ label, run: () => ran.push(label), ...values });

  async function open(groups: MenuEntry[][]) {
    const fixture = TestBed.createComponent(ContextMenu);
    fixture.componentRef.setInput('label', 'Corner 1');
    fixture.componentRef.setInput('groups', groups);
    fixture.componentRef.setInput('at', [10, 10]);
    fixture.componentRef.setInput('frame', { width: 600, height: 400 });
    const element: HTMLElement = fixture.nativeElement;
    document.body.append(element);
    const closed: string[] = [];
    fixture.componentInstance.closed.subscribe(() => closed.push('closed'));
    await fixture.whenStable();
    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    return { element, closed, press };
  }

  beforeEach(() => (ran.length = 0));

  it('moves with the arrows over what can be chosen, and goes around', async () => {
    const { press } = await open([[entry('One'), entry('Off', { disabled: true })], [entry('Two')]]);
    const now = () => document.activeElement!.querySelector('span')!.textContent;
    expect(now()).toBe('One');
    press('ArrowDown');
    expect(now()).toBe('Two');
    press('ArrowDown');
    expect(now()).toBe('One');
    press('ArrowUp');
    expect(now()).toBe('Two');
  });

  it('closes before running what was chosen, and Escape runs nothing', async () => {
    const { element, closed, press } = await open([[entry('One', { checked: true })]]);
    press('Escape');
    expect([closed.length, ran.length]).toEqual([1, 0]);
    element.querySelector('button')!.click();
    expect([closed.length, ran]).toEqual([2, ['One']]);
    expect(element.querySelector('button')!.getAttribute('aria-checked')).toBe('true');
  });
});
