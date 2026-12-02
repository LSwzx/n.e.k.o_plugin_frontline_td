import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ModifiersSection } from '../../../ui/inspector/index';
import type { LogisticsInspection } from '../protocol';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && 'x' in opts && 'y' in opts
        ? `${key}(${String(opts['x'])},${String(opts['y'])})`
        : key,
  }),
}));

const { LogisticsSection } = await import('./LogisticsSection');

describe('LogisticsSection & ModifiersSection markup (ADR 0066)', () => {
  it('renders reserve_fed badge and clickable bottleneckAt button without raw numeric handles', () => {
    const logistics: LogisticsInspection = {
      slots: [
        {
          cargo: 'frontline_td:ammo',
          capacity: 60_000,
          amount: 12_000,
          class: 'lifeline',
          export: false,
          site: false,
          fromReserve: true,
          unmet: 'intercepted',
        },
      ],
      bottleneck: 999,
      bottleneckAt: { x: 18, y: 24 },
      attachedNode: 123,
      node: null,
    };
    const html = renderToStaticMarkup(<LogisticsSection logistics={logistics} />);
    expect(html).toContain('panel.reserve_fed');
    expect(html).toContain('reason.intercepted');
    expect(html).toContain('inspector.bottleneck_at(18,24)');
  });

  it('formats rate_bp and mult_bp modifiers cleanly without raw multipliers', () => {
    const html = renderToStaticMarkup(
      <ModifiersSection
        modifiers={[
          {
            stat: 'move',
            source: 'frontline_td:logistics.energy_low',
            op: 'rate_bp',
            value: -7500,
          },
          {
            stat: 'move',
            source: 'frontline_td:test.mult_slow',
            op: 'mult_bp',
            value: -9000,
          },
          {
            stat: 'move',
            source: 'frontline_td:logistics.energy_empty',
            op: 'mult_bp',
            value: -10000,
          },
          {
            stat: 'fire',
            source: 'frontline_td:logistics.power_out',
            op: 'mult_bp',
            value: -10000,
          },
          { stat: 'fire', source: 'frontline_td:test.boost', op: 'rate_bp', value: 2500 },
          { stat: 'fire', source: 'frontline_td:test.mult_boost', op: 'mult_bp', value: 2500 },
        ]}
      />,
    );
    expect(html).toContain('-75%');
    expect(html).toContain('×10%');
    expect(html).toContain('×0%');
    expect(html).toContain('+25%');
    expect(html).toContain('×125%');
    expect(html).not.toContain('×-');
  });
});
