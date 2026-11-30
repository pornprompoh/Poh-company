import type { ViewportDomSnapshot } from './layout-audit-evaluator.js';

export interface ExpectedUiFeatureRequirements {
  readonly requiresFormInput: boolean;
  readonly requiresModeOrTabSwitching: boolean;
  readonly requiresRichListOrCards: boolean;
  readonly evidenceSources: readonly string[];
}

export interface FeatureCompletenessIssue {
  readonly category: 'incomplete_stub';
  readonly message: string;
  readonly suggestion: string;
}

export interface FeatureCompletenessInput {
  readonly prompt?: string;
  readonly briefMd?: string;
  readonly specMd?: string;
  readonly snapshots: readonly ViewportDomSnapshot[];
  readonly htmlContents?: readonly string[];
}

export interface FeatureCompletenessResult {
  readonly passed: boolean;
  readonly expected: ExpectedUiFeatureRequirements;
  readonly measured: {
    readonly formOrInputCount: number;
    readonly actionControlCount: number;
    readonly visibleTextLength: number;
    readonly usedLegacyMockDom: boolean;
  };
  readonly issues: readonly FeatureCompletenessIssue[];
  readonly actionableFeedback: string;
}

const MIN_RICH_VISIBLE_TEXT_CHARS = 120;

const FORM_INPUT_PATTERN =
  /\b(?:forms?|inputs?|textarea|textbox|submit\s+form|new\s+(?:card|deck|note|task|todo|item|entry)|add\s+(?:card|deck|note|task|todo|form|item)|create\s+(?:card|deck|note|form|entry))\b|กรอก|แบบฟอร์ม|เพิ่ม(?:การ์ด|เด็ค|โน้ต|รายการ|ข้อมูล|คำศัพท์|งาน)|สร้าง(?:การ์ด|เด็ค|โน้ต|รายการ|ข้อมูล|แบบฟอร์ม|คำศัพท์)/i;

const MODE_TAB_QUIZ_PATTERN =
  /\b(?:quiz|study\s+mode|flip\s+card|tabs?|switch(?:er|ing)?|toggle|multi[- ]?step|filter)\b|โหมด|สลับ|แท็บ|ควิซ|ทดสอบ|พลิกการ์ด/i;

const RICH_LIST_CARDS_PATTERN =
  /\b(?:tables?|lists?|cards?|flashcards?|decks?|dashboard|catalog|kanban)\b|รายการ|ตาราง|การ์ด|แฟลชการ์ด|เด็ค|แดชบอร์ด/i;

function sanitizeRequirementsTextForFeatureScan(raw: string): string {
  // Avoid false positives from color-theme mentions ("dark mode") or generic scaffolding verbs ("สร้างเว็บ")
  return raw
    .replace(/\b(?:dark|light|night)\s+modes?\b/gi, '')
    .replace(
      /สร้าง(?:เว็บ(?:ไซต์)?|หน้าเว็บ|แอป(?:พลิเคชัน)?|ระบบ|โปรเจกต์|ซอฟต์แวร์|API|Backend|Server|Database|ฐานข้อมูล)/gi,
      '',
    );
}

/**
 * Deterministically infers concrete UI interaction/content expectations from Prompt, BRIEF.md, and SPEC.md.
 * Simple showcase/landing specs that do not request forms, modes, or lists/cards produce all `false` flags.
 */
export function extractExpectedUiFeatures(input: {
  readonly prompt?: string;
  readonly briefMd?: string;
  readonly specMd?: string;
}): ExpectedUiFeatureRequirements {
  const combined = sanitizeRequirementsTextForFeatureScan(
    [input.prompt ?? '', input.briefMd ?? '', input.specMd ?? '']
      .filter((s) => s.trim().length > 0)
      .join('\n'),
  );

  const evidenceSources: string[] = [];
  if (input.prompt && input.prompt.trim().length > 0) evidenceSources.push('prompt');
  if (input.briefMd && input.briefMd.trim().length > 0) evidenceSources.push('BRIEF.md');
  if (input.specMd && input.specMd.trim().length > 0) evidenceSources.push('SPEC.md');

  const requiresFormInput = FORM_INPUT_PATTERN.test(combined);
  const requiresModeOrTabSwitching =
    MODE_TAB_QUIZ_PATTERN.test(combined) ||
    /(?:^|[\s,(])modes?(?:[\s,.)]|$)/i.test(combined);
  const requiresRichListOrCards = RICH_LIST_CARDS_PATTERN.test(combined);

  return {
    requiresFormInput,
    requiresModeOrTabSwitching,
    requiresRichListOrCards,
    evidenceSources,
  };
}

function measureStaticHtmlStructure(htmlContents: readonly string[]): {
  readonly formOrInputCount: number;
  readonly actionControlCount: number;
  readonly textLength: number;
} {
  let formOrInputCount = 0;
  let actionControlCount = 0;
  let textLength = 0;

  for (const rawHtml of htmlContents) {
    const cleanHtml = rawHtml
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');

    const forms = cleanHtml.match(/<form\b/gi) ?? [];
    const inputs = cleanHtml.match(/<input\b(?![^>]*type\s*=\s*['"]hidden['"])/gi) ?? [];
    const textareas = cleanHtml.match(/<textarea\b/gi) ?? [];
    formOrInputCount += forms.length + inputs.length + textareas.length;

    const buttons = cleanHtml.match(/<button\b/gi) ?? [];
    const links = cleanHtml.match(/<a\b[^>]*\bhref\s*=/gi) ?? [];
    const roles = cleanHtml.match(/\brole\s*=\s*["'](?:tab|button)["']/gi) ?? [];
    const selects = cleanHtml.match(/<select\b/gi) ?? [];
    actionControlCount += buttons.length + links.length + roles.length + selects.length;

    const visibleText = cleanHtml
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    textLength = Math.max(textLength, visibleText.length);
  }

  return { formOrInputCount, actionControlCount, textLength };
}

/**
 * Evaluates rendered DOM snapshots + static HTML structure against spec requirements
 * to block empty/stub pages (e.g. a single title + refresh button) from passing Visual QA.
 */
export function evaluateFeatureCompleteness(
  input: FeatureCompletenessInput,
): FeatureCompletenessResult {
  const expected = extractExpectedUiFeatures(input);
  const htmlList = input.htmlContents ?? [];
  const staticMeasured = measureStaticHtmlStructure(htmlList);

  const usedLegacyMockDom =
    input.snapshots.length > 0 &&
    input.snapshots.every(
      (s) =>
        s.bodyFontSizePx === null &&
        s.primaryHeading === null &&
        s.interactiveElements.length === 0,
    );

  let domFormOrInputCount = 0;
  let domActionControlCount = 0;
  let domTextLength = 0;

  for (const snapshot of input.snapshots) {
    domTextLength = Math.max(domTextLength, snapshot.visibleTextLength);

    let snapInputs = 0;
    let snapControls = 0;
    for (const el of snapshot.interactiveElements) {
      if (!el.visible) {
        continue;
      }
      const tag = el.tag.toLowerCase();
      if (tag === 'input' || tag === 'textarea') {
        snapInputs += 1;
      }
      if (
        tag === 'button' ||
        tag === 'a' ||
        tag === 'select' ||
        el.selector.toLowerCase().includes('tab') ||
        el.selector.toLowerCase().includes('button')
      ) {
        snapControls += 1;
      }
    }
    domFormOrInputCount = Math.max(domFormOrInputCount, snapInputs);
    domActionControlCount = Math.max(domActionControlCount, snapControls);
  }

  const formOrInputCount = Math.max(domFormOrInputCount, staticMeasured.formOrInputCount);
  const actionControlCount = Math.max(domActionControlCount, staticMeasured.actionControlCount);
  const visibleTextLength =
    usedLegacyMockDom && staticMeasured.textLength > 0
      ? Math.max(domTextLength, staticMeasured.textLength)
      : Math.max(domTextLength, staticMeasured.textLength);

  // If unit test passes only a legacy mock DomHealthSnapshot with no HTML files at all,
  // avoid false positives on form/control counts because legacy DomHealthSnapshot drops element tags.
  const canInspectElements = !usedLegacyMockDom || htmlList.length > 0;
  const issues: FeatureCompletenessIssue[] = [];

  if (expected.requiresFormInput && canInspectElements && formOrInputCount < 1) {
    issues.push({
      category: 'incomplete_stub',
      message:
        'incomplete_stub: Spec/Prompt requires user form or text input controls, but rendered page has 0 <form>/<input>/<textarea> elements.',
      suggestion:
        'Implement the complete interactive creation/input form (<form>, <input>, <textarea>, submit button) in public/index.html and public/app.js per SPEC.md.',
    });
  }

  if (expected.requiresModeOrTabSwitching && canInspectElements && actionControlCount < 2) {
    issues.push({
      category: 'incomplete_stub',
      message:
        `incomplete_stub: Spec/Prompt requires mode/tab/quiz/filter switching controls, but page only renders ${actionControlCount} interactive control(s) (need >= 2).`,
      suggestion:
        'Render all requested mode/tab/action buttons (<button>, [role="tab"]) and interactive flows instead of a single-button stub.',
    });
  }

  if (expected.requiresRichListOrCards && visibleTextLength < MIN_RICH_VISIBLE_TEXT_CHARS) {
    issues.push({
      category: 'incomplete_stub',
      message:
        `incomplete_stub: Spec/Prompt requires list/cards/table content, but page only shows ${visibleTextLength} visible chars (< ${MIN_RICH_VISIBLE_TEXT_CHARS}) — incomplete stub UI.`,
      suggestion:
        'Render real initial items/cards/table rows, labels, empty/summary state, and feature content matching SPEC.md.',
    });
  }

  const passed = issues.length === 0;
  const actionableFeedback = passed
    ? 'Feature completeness / anti-stub check passed all inferred spec requirements.'
    : issues.map((issue) => `- [INCOMPLETE_STUB] ${issue.message} Fix: ${issue.suggestion}`).join('\n');

  return {
    passed,
    expected,
    measured: {
      formOrInputCount,
      actionControlCount,
      visibleTextLength,
      usedLegacyMockDom,
    },
    issues,
    actionableFeedback,
  };
}
