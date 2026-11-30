import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { loadContent } from '../../../content/index';
import type { ProductionInspection } from '../protocol';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts !== undefined && 'name' in opts) {
        return `${key}:${String(opts['name'])}`;
      }
      return key;
    },
  }),
}));

const { ProductionSection } = await import('./ProductionSection');

describe('ProductionSection', () => {
  const db = loadContent();

  it('renders locked state with warn tone alongside nextUnit output label', () => {
    const locked: ProductionInspection = {
      state: 'locked',
      progress: 0,
      total: 100,
      missing: [],
      full: [],
      nextUnit: 'frontline_td:robot',
    };

    const html = renderToStaticMarkup(<ProductionSection production={locked} db={db} />);
    expect(html).toContain('prod.locked');
    expect(html).toContain('warnText');
    expect(html).toContain('panel.next_unit:unit.robot');
    expect(html).not.toContain('(0/100)');
  });

  it('renders active production progress with normal kvValue tone', () => {
    const producing: ProductionInspection = {
      state: 'producing',
      progress: 40,
      total: 100,
      missing: [],
      full: [],
      nextUnit: 'frontline_td:robot',
    };

    const html = renderToStaticMarkup(<ProductionSection production={producing} db={db} />);
    expect(html).toContain('prod.producing (40/100)');
    expect(html).toContain('kvValue');
    expect(html).not.toContain('warnText');
  });
});
