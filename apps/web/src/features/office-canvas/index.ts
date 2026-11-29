export {
  AgentInspectorPanel,
  type AgentInspectorPanelProps,
} from '@/features/office-canvas/agent-inspector-panel';
export {
  AgentPlayerController,
  type ActiveSpeedBuff,
  type AgentPlayerControllerOptions,
  type ControlModeState,
  type ControlSessionSnapshot,
  type ControllableAgentTarget,
  type LocalPositionUpdatePayload,
  type SpeedBuffKind,
  type StartControlOptions,
} from '@/features/office-canvas/agent-player-controller';
export {
  type ControllableEntity,
  type ControllableEntityKind,
} from '@/features/office-canvas/controllable-entity';
export { AmbientFxLayer } from '@/features/office-canvas/ambient-fx-layer';
export {
  AutoDirectorButton,
  type AutoDirectorButtonProps,
} from '@/features/office-canvas/auto-director-button';
export {
  BoardSummaryModal,
  type BoardSummaryModalProps,
} from '@/features/office-canvas/board-summary-modal';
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
export { EmoteBubbleLayer } from '@/features/office-canvas/emote-bubble-layer';
export { FootstepDustLayer } from '@/features/office-canvas/footstep-dust-layer';
export {
  deriveActiveWorkingAgent,
  type DeriveActiveWorkingAgentInput,
  type HydratedAgentState,
} from '@/features/office-canvas/hydrate-working-state';
export {
  IdleBreakScheduler,
  type IdleBreakAgentTarget,
  type IdleBreakPhase,
  type IdleBreakSchedulerOptions,
} from '@/features/office-canvas/idle-break-scheduler';
export { InteractionPromptLayer } from '@/features/office-canvas/interaction-prompt-layer';
export {
  LightingModeSwitcher,
  type LightingModeSwitcherProps,
} from '@/features/office-canvas/lighting-mode-switcher';
export {
  MobileInteractButton,
  type MobileInteractButtonProps,
} from '@/features/office-canvas/mobile-interact-button';
export {
  HIDDEN_JOYSTICK_STATE,
  JOYSTICK_ACTIVATION_DRAG_PX,
  JOYSTICK_DEADZONE_PX,
  JOYSTICK_KNOB_RADIUS_PX,
  JOYSTICK_OUTER_RADIUS_PX,
  MobileTouchJoystick,
  computeJoystickVector,
  type ComputedJoystickVector,
  type FloatingJoystickVisualState,
  type MobileTouchJoystickProps,
} from '@/features/office-canvas/mobile-touch-joystick';
export { useIsTouchDevice } from '@/features/office-canvas/use-is-touch-device';
export {
  OfficeCanvas,
  type OfficeCanvasHandle,
  type OfficeCanvasProps,
  type OfficeCanvasStateSnapshot,
} from '@/features/office-canvas/office-canvas';
export { type LocalPlayerMoveEvent } from '@/features/office-canvas/office-scene';
export {
  VISITOR_SKIN_ACCENTS,
  VISITOR_SKIN_KEYS,
  getCachedVisitorTextures,
  isVisitorSkinKey,
  loadVisitorSkinTextures,
  pickDeterministicVisitorSkin,
  pickRandomVisitorSkin,
  preloadAllVisitorSkins,
  type LoadedVisitorTextures,
  type VisitorSkinKey,
} from '@/features/office-canvas/pixel-asset-loader';
export {
  RemotePeerManager,
  toRemoteVisitorEntityId,
  type RemotePeerManagerOptions,
} from '@/features/office-canvas/remote-peer-manager';
export {
  PIPELINE_ROLE_ORDER,
  PipelineProgressBar,
  sortEntitiesByPipelineOrder,
  type PipelineProgressBarProps,
} from '@/features/office-canvas/pipeline-progress-bar';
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
  COWORKER_BUMP_RADIUS_TILES,
  INTERACTION_RADIUS_TILES,
  findNearestInteractionTarget,
  pickCoworkerGreeting,
  resolveFloorSurface,
  type BoardTargetInfo,
  type CoworkerCandidate,
  type FloorSurfaceKind,
  type InteractionKind,
  type InteractionTarget,
} from '@/features/office-canvas/office-interaction';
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
export {
  VisitorSprite,
  type VisitorSpriteOptions,
} from '@/features/office-canvas/visitor-sprite';
export { WarpEffectLayer } from '@/features/office-canvas/warp-effect-layer';
