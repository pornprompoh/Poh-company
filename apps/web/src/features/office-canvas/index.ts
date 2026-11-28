export {
  AgentInspectorPanel,
  type AgentInspectorPanelProps,
} from '@/features/office-canvas/agent-inspector-panel';
export { DoorSprite, type DoorFrameState, type DoorTextureSet } from '@/features/office-canvas/door-sprite';
export { OfficeCanvas, type OfficeCanvasProps } from '@/features/office-canvas/office-canvas';
export {
  ZONED_OFFICE_FLOORPLAN,
  classifyFloorTileKind,
  computeCorridorWaypoints,
  resolveAgentSeatOnFloorplan,
  type DepartmentZoneSpec,
  type OfficeFloorplan,
  type ResolvedAgentSeat,
} from '@/features/office-canvas/office-floorplan';
export {
  DEFAULT_OFFICE_THEME_ID,
  OFFICE_THEMES,
  getOfficeThemeCatalogItem,
  getStoredCompanyThemeId,
  resolveCompanyThemeId,
  setStoredCompanyThemeId,
  type OfficeThemeCatalogItem,
  type OfficeThemeId,
  type OfficeThemeManifest,
} from '@/features/office-canvas/office-theme-registry';
export { ThemeSwitcher, type ThemeSwitcherProps } from '@/features/office-canvas/theme-switcher';
export {
  useCompanyAgents,
  type OfficeAgentEntity,
  type UseCompanyAgentsResult,
} from '@/features/office-canvas/use-company-agents';
