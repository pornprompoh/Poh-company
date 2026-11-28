export {
  AgentInspectorPanel,
  type AgentInspectorPanelProps,
} from '@/features/office-canvas/agent-inspector-panel';
export {
  AgentPlayerController,
  type AgentPlayerControllerOptions,
  type ControlModeState,
  type ControlSessionSnapshot,
  type ControllableAgentTarget,
} from '@/features/office-canvas/agent-player-controller';
export { AmbientFxLayer } from '@/features/office-canvas/ambient-fx-layer';
export {
  ControlModeHud,
  type ControlModeHudProps,
} from '@/features/office-canvas/control-mode-hud';
export {
  DayNightLighting,
  LIGHTING_MODE_STORAGE_KEY,
  getStoredLightingMode,
  isValidLightingMode,
  resolveLightingPeriod,
  setStoredLightingMode,
  type LightingMode,
  type ResolvedLightingPeriod,
} from '@/features/office-canvas/day-night-lighting';
export { DoorSprite, type DoorFrameState, type DoorTextureSet } from '@/features/office-canvas/door-sprite';
export {
  IdleBreakScheduler,
  type IdleBreakAgentTarget,
  type IdleBreakPhase,
  type IdleBreakSchedulerOptions,
} from '@/features/office-canvas/idle-break-scheduler';
export {
  LightingModeSwitcher,
  type LightingModeSwitcherProps,
} from '@/features/office-canvas/lighting-mode-switcher';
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
export {
  OfficeWalkability,
  findWalkablePath,
  type DeskObstacle,
  type FindWalkablePathOptions,
  type GridCell,
} from '@/features/office-canvas/office-walkability';
export {
  SpeechBubbleLayer,
  formatBubbleText,
  type SpeechBubbleOptions,
} from '@/features/office-canvas/speech-bubble-layer';
export { ThemeSwitcher, type ThemeSwitcherProps } from '@/features/office-canvas/theme-switcher';
export {
  useCompanyAgents,
  type OfficeAgentEntity,
  type UseCompanyAgentsResult,
} from '@/features/office-canvas/use-company-agents';
