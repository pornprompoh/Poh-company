import type { SelfCheckIssue } from '../verification/dev-self-check.js';
import type { LayoutAuditViolation } from '../verification/layout-audit-evaluator.js';
import type { ParsedDiagnostic } from '../verification/smart-error-parser.js';

export type LessonCategory =
  | 'syntax'
  | 'export'
  | 'import'
  | 'missing_asset'
  | 'dom_sync'
  | 'runtime'
  | 'typography'
  | 'layout'
  | 'api'
  | 'qa'
  | 'build'
  | 'general';

export type LessonExtractionSource =
  | 'self_check_recovery'
  | 'retry_recovery'
  | 'loop_ceiling_pause';

export type ArchiveReason =
  | 'clean_run_decay'
  | 'capacity_eviction'
  | 'superseded_by_guardrail';

export interface LessonEntry {
  readonly id: string;
  readonly roleKey: string;
  readonly category: LessonCategory;
  readonly rule: string;
  readonly fingerprint: string;
  readonly stackTags: readonly string[];
  readonly keywords: readonly string[];
  readonly hitCount: number;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly promotedAt?: string;
  readonly cleanRunsSinceLastHit?: number;
  readonly supersededByGuardrail?: boolean;
}

export interface ArchivedLessonEntry extends LessonEntry {
  readonly archivedAt: string;
  readonly archiveReason: ArchiveReason;
}

export interface LessonStoreFile {
  readonly version: 1;
  readonly companySlug: string;
  readonly updatedAt: string;
  readonly lessons: readonly LessonEntry[];
}

export interface LessonArchiveFile {
  readonly version: 1;
  readonly companySlug: string;
  readonly updatedAt: string;
  readonly archivedLessons: readonly ArchivedLessonEntry[];
}

export interface RuleGovernanceStats {
  readonly consolidatedCount: number;
  readonly archivedCount: number;
  readonly activeCount: number;
  readonly promotedCount: number;
  readonly supersededCount: number;
  readonly decayedCount: number;
  readonly capacityEvictedCount: number;
  readonly revivedCount: number;
}

export interface LessonDraft {
  readonly roleKey: string;
  readonly category: LessonCategory;
  readonly rule: string;
  readonly fingerprint: string;
  readonly stackTags: readonly string[];
  readonly keywords: readonly string[];
}

export interface LessonExtractionInput {
  readonly roleKey: string;
  readonly stackTags?: readonly string[];
  readonly selfCheckIssues?: readonly SelfCheckIssue[];
  readonly layoutViolations?: readonly LayoutAuditViolation[];
  readonly smartDiagnostics?: readonly ParsedDiagnostic[];
  readonly retrySourceRole?: string;
  readonly retryFeedback?: string;
  readonly source?: LessonExtractionSource;
}

export interface RetrievedLesson {
  readonly entry: LessonEntry;
  readonly score: number;
}

export interface SkillPromotionResult {
  readonly roleKey: string;
  readonly promotedCount: number;
  readonly newlyPromotedCount: number;
  readonly totalRulesInFile: number;
  readonly filePath: string | null;
  readonly promotedFingerprints: readonly string[];
}

export interface RecordLessonsResult {
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly totalLessons: number;
  readonly filePath: string;
  readonly promotions?: readonly SkillPromotionResult[];
  readonly governance?: RuleGovernanceStats;
}
