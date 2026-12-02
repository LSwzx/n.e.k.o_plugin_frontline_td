import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: '../static',
    emptyOutDir: true,
    assetsDir: 'app',
    sourcemap: false,
  },
  test: {
    // Why Not jsdom/happy-dom: unit and scenario tests run in pure Node.
    // Stateful subscriptions/controllers live in pure `.ts` helpers for direct
    // testing, static markup uses `renderToStaticMarkup`, real DOM/WebGL is
    // covered by Playwright `e2e/`, and `vi.mock('react')` hook doubles are
    // forbidden by `ratchet`.
    environment: 'node',
    // Two tiers: `unit` (fast, everything) and `scenario` (full-match /
    // property tests named *.scenario.test.ts, may run whole matches).
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.{ts,tsx}', 'tooling/**/*.test.ts', 'eval/**/*.test.ts'],
          exclude: ['**/*.scenario.test.{ts,tsx}'],
        },
      },
      {
        extends: true,
        test: {
          name: 'scenario',
          environment: 'node',
          // Headroom over the 5s default: scenario tests simulate full
          // matches and slow down sharply when verify runs other CPU-heavy
          // checks concurrently.
          testTimeout: 15_000,
          include: [
            'src/**/*.scenario.test.{ts,tsx}',
            'tooling/**/*.scenario.test.ts',
            'eval/**/*.scenario.test.ts',
          ],
        },
      },
    ],
  },
});
