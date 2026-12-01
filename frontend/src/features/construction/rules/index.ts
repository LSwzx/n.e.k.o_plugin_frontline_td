// Pure footprint and range placement checks plus reject code lists.
export { checkFootprint, checkRange, FOOTPRINT_CODES, RANGE_CODES } from './placement';
// Placement rule and view interfaces shared by sim and client preview.
export type { PlacementRule, PlacementView } from './placement';
// Snapshot-backed PlacementView adapter and footprint cell helpers for client build ghost and bots.
export { evaluateFootprintCells, hasUnitsInFootprint, makePlacementView } from './placement-view';
// Pure demolition footprint centering and cancel classification helpers.
export { centeredFootprint, classifyCancelSelection } from './demolish';
