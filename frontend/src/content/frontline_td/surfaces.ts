// Base-pack surfaces. A class missing from `costs` is impassable.
import { contentId } from '../../core/index';
import type { SurfaceContent } from '../../features/terrain/content';

export const surfaces: readonly SurfaceContent[] = [
  {
    id: contentId('frontline_td:ground'),
    costs: { 'frontline_td:ground': 10 },
    speedBp: 10000,
    color: '#5a8f3c',
    visual: 'meadow',
  },
  {
    id: contentId('frontline_td:forest'),
    costs: { 'frontline_td:ground': 20 },
    speedBp: 6000,
    color: '#2d5a27',
    visual: 'forest',
  },
  {
    id: contentId('frontline_td:shallow_water'),
    costs: { 'frontline_td:ground': 30 },
    speedBp: 5000,
    color: '#3f7fbf',
    visual: 'shallow_water',
  },
  {
    id: contentId('frontline_td:deep_water'),
    costs: {},
    speedBp: 5000,
    color: '#1f3f7f',
    visual: 'deep_water',
  },
  {
    id: contentId('frontline_td:rock'),
    costs: {},
    speedBp: 10000,
    color: '#7a7a7a',
    visual: 'rock',
  },
  {
    // Ore deposit field: ground-like movement, marked for miners.
    id: contentId('frontline_td:ore_field'),
    costs: { 'frontline_td:ground': 10 },
    speedBp: 10000,
    color: '#b88934',
    deposit: contentId('frontline_td:ore'),
    visual: 'ore',
  },
];
