import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  DEFAULT_SKILLS_MAX_CHARS,
  loadAllSkills,
  parseSkillMarkdown,
  resolveDefaultSkillsDir,
  selectSkillsForRole,
} from '../skill-loader.js';
import { detectWorkspaceStack, extractTriggerKeywords } from '../stack-detector.js';

async function createTempSandbox(slug: string): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), `poh-skills-${slug}-`));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: slug,
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('detectWorkspaceStack detects Static HTML, Node ESM, and React+Vite+TypeScript stacks accurately', async () => {
  // 1. Static HTML + Node ESM
  const staticCase = await createTempSandbox('static-esm');
  try {
    await staticCase.sandbox.writeFile(
      'package.json',
      JSON.stringify({
        name: 'landing',
        type: 'module',
        scripts: { start: 'node server.mjs', test: 'node --test' },
      }),
    );
    await staticCase.sandbox.writeFile('public/index.html', '<h1>Hi</h1>');
    await staticCase.sandbox.writeFile('server.mjs', 'export function createAppServer() {}');

    const detected = await detectWorkspaceStack(staticCase.sandbox);
    assert.ok(detected.stacks.includes('static-html'));
    assert.ok(detected.stacks.includes('node-esm'));
    assert.ok(detected.stacks.includes('node-test'));
    assert.equal(detected.stacks.includes('react'), false);
    assert.equal(detected.stacks.includes('vite'), false);

    // Even if an orphaned .jsx file exists without react/vite in package.json, Vanilla HTML stays static-html
    await staticCase.sandbox.writeFile('src/components/Unused.jsx', 'export default function Unused() {}');
    const detectedWithOrphanJsx = await detectWorkspaceStack(staticCase.sandbox);
    assert.equal(detectedWithOrphanJsx.stacks.includes('react'), false);
    assert.ok(detectedWithOrphanJsx.stacks.includes('static-html'));
  } finally {
    await rm(staticCase.baseDir, { recursive: true, force: true });
  }

  // 2. React + Vite + TypeScript + Tailwind + Vitest
  const reactCase = await createTempSandbox('react-vite');
  try {
    await reactCase.sandbox.writeFile(
      'package.json',
      JSON.stringify({
        name: 'web-app',
        type: 'module',
        scripts: { dev: 'vite', test: 'vitest run' },
        dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: { vite: '^6.0.0', typescript: '^5.8.0', tailwindcss: '^4.0.0', vitest: '^3.0.0' },
      }),
    );
    await reactCase.sandbox.writeFile('tsconfig.json', '{}');
    await reactCase.sandbox.writeFile('src/App.tsx', 'export function App() { return null; }');

    const detected = await detectWorkspaceStack(reactCase.sandbox);
    assert.ok(detected.stacks.includes('react'));
    assert.ok(detected.stacks.includes('vite'));
    assert.ok(detected.stacks.includes('typescript'));
    assert.ok(detected.stacks.includes('tailwind'));
    assert.ok(detected.stacks.includes('vitest'));
    assert.equal(detected.stacks.includes('static-html'), false);
  } finally {
    await rm(reactCase.baseDir, { recursive: true, force: true });
  }
});

test('all 7 bundled skill files in apps/worker/skills/ parse cleanly with valid frontmatter', async () => {
  const skillsDir = resolveDefaultSkillsDir();
  const skills = await loadAllSkills(skillsDir);
  assert.ok(skills.length >= 7, `Expected at least 7 bundled skills, got ${skills.length}`);

  const ids = new Set(skills.map((s) => s.id));
  assert.ok(ids.has('architect-contract-first-design'));
  assert.ok(ids.has('ui-design-tokens-precision'));
  assert.ok(ids.has('frontend-responsive-layout'));
  assert.ok(ids.has('frontend-react-vite-hygiene'));
  assert.ok(ids.has('backend-node-esm-safety'));
  assert.ok(ids.has('qa-deterministic-verification'));
  assert.ok(ids.has('devops-clean-release-pr'));

  assert.equal(parseSkillMarkdown('no frontmatter here', 'bad.md'), null);
});

test('selectSkillsForRole filters by role & stack (skips React skill for Static HTML), enforces 2,200-char cap, and supports zero-code extensibility', async () => {
  // Static HTML project: frontend_dev should NOT receive React/Vite skill
  const staticSkills = await selectSkillsForRole({
    roleKey: 'frontend_dev',
    detectedStacks: ['static-html', 'node-esm'],
    triggerKeywords: extractTriggerKeywords(['responsive 390px overflow centered layout']),
  });
  assert.equal(staticSkills.selected.length, 1);
  assert.equal(staticSkills.selected[0]?.id, 'frontend-responsive-layout');
  assert.ok(staticSkills.markdown.includes('## Role Skills'));
  assert.ok(staticSkills.markdown.length <= DEFAULT_SKILLS_MAX_CHARS);

  // React + Vite project: frontend_dev receives both responsive-layout and react-vite-hygiene
  const reactSkills = await selectSkillsForRole({
    roleKey: 'frontend_dev',
    detectedStacks: ['react', 'vite', 'typescript'],
    triggerKeywords: extractTriggerKeywords(['react vite component responsive mobile']),
  });
  assert.equal(reactSkills.selected.length, 2);
  const reactIds = reactSkills.selected.map((s) => s.id);
  assert.ok(reactIds.includes('frontend-responsive-layout'));
  assert.ok(reactIds.includes('frontend-react-vite-hygiene'));
  assert.ok(reactSkills.markdown.length <= DEFAULT_SKILLS_MAX_CHARS);

  // Zero-code extensibility + strict custom maxChars cap
  const tempSkillsDir = await mkdtemp(path.join(os.tmpdir(), 'poh-custom-skills-'));
  try {
    await mkdir(path.join(tempSkillsDir, 'custom'), { recursive: true });
    await writeFile(
      path.join(tempSkillsDir, 'custom', 'extra-rule.md'),
      [
        '---',
        'id: custom-backend-rule',
        'roles: backend_dev',
        'stacks: node-esm',
        'triggers: cache, redis',
        'priority: 15',
        '---',
        '# Custom Caching Discipline',
        `- ${'Use bounded in-memory caches with TTL eviction. '.repeat(20)}`,
      ].join('\n'),
      'utf8',
    );

    const customRes = await selectSkillsForRole({
      roleKey: 'backend_dev',
      detectedStacks: ['node-esm'],
      triggerKeywords: ['cache'],
      skillsDir: tempSkillsDir,
      maxChars: 300,
    });
    assert.equal(customRes.selected.length, 1);
    assert.equal(customRes.selected[0]?.id, 'custom-backend-rule');
    assert.ok(customRes.markdown.length <= 300);
  } finally {
    await rm(tempSkillsDir, { recursive: true, force: true });
  }
});
