// Pure footprint and range placement checks plus reject code lists.
export { checkFootprint, checkRange, FOOTPRINT_CODES, RANGE_CODES } from './placement';
// Placement rule and view interfaces shared by sim and client preview.
export type { PlacementRule, PlacementView } from './placement';
// Snapshot-backed PlacementView adapter and unified placement evaluator shared by client preview, pause plan, and bots.
export { evaluateFootprintCells, evaluatePlacement, makePlacementView } from './placement-view';
// Pure demolition footprint centering and cancel classification helpers.
export { centeredFootprint, classifyCancelSelection } from './demolish';
