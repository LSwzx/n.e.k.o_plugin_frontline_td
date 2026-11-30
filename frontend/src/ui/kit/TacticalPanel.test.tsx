import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TacticalPanel } from './TacticalPanel';
import styles from './TacticalPanel.module.css';

function rootClasses(html: string): string[] {
  const match = /^<section class="([^"]*)"/.exec(html);
  return (match?.[1] ?? '').split(/\s+/).filter(Boolean);
}

describe('TacticalPanel variants', () => {
  it('defaults to variant="card" with optional compact padding and never attaches capsule rounding', () => {
    const plain = rootClasses(
      renderToStaticMarkup(
        <TacticalPanel tone="neutral">
          <span>card</span>
        </TacticalPanel>,
      ),
    );
    expect(plain).toContain(styles['variant-card']);
    expect(plain).not.toContain(styles['compact']);
    expect(plain).not.toContain(styles['variant-capsule']);
    expect(plain).not.toContain(styles['variant-frameless']);

    const compactCard = rootClasses(
      renderToStaticMarkup(
        <TacticalPanel tone="neutral" compact>
          <span>compact-card</span>
        </TacticalPanel>,
      ),
    );
    expect(compactCard).toContain(styles['variant-card']);
    expect(compactCard).toContain(styles['compact']);
    expect(compactCard).not.toContain(styles['variant-capsule']);
  });

  it('emits variant-capsule and variant-frameless classes when requested', () => {
    const capsule = rootClasses(
      renderToStaticMarkup(
        <TacticalPanel tone="mode" variant="capsule">
          <span>capsule</span>
        </TacticalPanel>,
      ),
    );
    expect(capsule).toContain(styles['variant-capsule']);
    expect(capsule).not.toContain(styles['variant-card']);

    const frameless = rootClasses(
      renderToStaticMarkup(
        <TacticalPanel tone="mode" variant="frameless" compact>
          <span>frameless</span>
        </TacticalPanel>,
      ),
    );
    expect(frameless).toContain(styles['variant-frameless']);
    expect(frameless).toContain(styles['compact']);
    expect(frameless).not.toContain(styles['variant-capsule']);
  });
});
