export { OfficeCanvas, type OfficeCanvasProps } from '@/features/office-canvas/office-canvas';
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
