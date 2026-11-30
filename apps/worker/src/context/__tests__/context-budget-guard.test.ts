import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleBudgetedContext } from '../context-budget-guard.js';

test('assembleBudgetedContext trims in strict priority order (skills -> lessons -> repo_map -> contracts) and never drops task_and_errors', () => {
  const result = assembleBudgetedContext({
    taskAndErrors: 'CRITICAL ERROR: Fix missing export createAppServer in server.mjs line 12.',
    contracts: `API_CONTRACT: ${'C'.repeat(400)}`,
    repoMap: `REPO_MAP: ${'R'.repeat(500)}`,
    lessons: `LESSONS: ${'L'.repeat(500)}`,
    skills: `SKILLS: ${'S'.repeat(600)}`,
    maxTotalChars: 1_150,
  });

  assert.ok(result.totalChars <= 1_150);
  assert.ok(result.assembledContext.includes('CRITICAL ERROR: Fix missing export createAppServer'));
  assert.ok(result.trimmedSections.includes('skills'));
  assert.ok(result.trimmedSections.includes('lessons'));
  assert.ok(!result.trimmedSections.includes('task_and_errors'));
  assert.ok(!result.trimmedSections.includes('contracts'));
  assert.ok(result.assembledContext.includes('API_CONTRACT:'));
});

test('assembleBudgetedContext closes dangling markdown code fences safely when truncating', () => {
  const longCode = 'Task header\n```ts\n' + 'const x = 1234567890;\n'.repeat(60) + '```';
  const result = assembleBudgetedContext({
    taskAndErrors: longCode,
    maxTotalChars: 450,
  });

  assert.ok(result.totalChars <= 450);
  assert.ok(result.trimmedSections.includes('task_and_errors'));
  const fenceMatches = result.assembledContext.match(/```/g) ?? [];
  assert.equal(fenceMatches.length % 2, 0);
});

test('assembleBudgetedContext drops golden_example FIRST at Priority 6 before trimming skills or lessons', () => {
  const result = assembleBudgetedContext({
    taskAndErrors: 'TASK: Implement responsive card grid.',
    contracts: 'CONTRACT: GET /api/items -> 200',
    repoMap: 'REPO: public/index.html',
    lessons: 'LESSONS: Avoid overflow at 390px.',
    skills: `SKILLS: ${'S'.repeat(300)}`,
    goldenExample: `## Golden Reference Example\n${'G'.repeat(500)}`,
    maxTotalChars: 600,
  });

  assert.ok(result.totalChars <= 600);
  assert.equal(result.trimmedSections[0], 'golden_example');
  assert.equal(result.assembledContext.includes('Golden Reference Example'), false);
  assert.ok(result.assembledContext.includes('SKILLS:'));
  assert.ok(result.assembledContext.includes('LESSONS:'));
});
