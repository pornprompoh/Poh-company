import path from 'node:path';
import { shouldIgnoreRepoMapPath } from '../context/repo-map-builder.js';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';

export type StackTag =
  | 'static-html'
  | 'node-esm'
  | 'node-cjs'
  | 'typescript'
  | 'react'
  | 'vite'
  | 'express'
  | 'tailwind'
  | 'vitest'
  | 'node-test';

export interface WorkspaceStackDetection {
  readonly stacks: readonly StackTag[];
  readonly fileCount: number;
  readonly hasPackageJson: boolean;
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'your',
  'have',
  'will',
  'not',
  'are',
  'was',
  'were',
  'can',
  'all',
  'any',
  'use',
  'using',
  'make',
  'add',
  'file',
  'files',
  'code',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts normalized lowercase trigger keywords from prompts, markdown docs, or retry feedback.
 */
export function extractTriggerKeywords(
  texts: readonly (string | undefined)[],
  maxKeywords = 60,
): readonly string[] {
  const keywords = new Set<string>();

  for (const text of texts) {
    if (text === undefined || text.trim().length === 0) {
      continue;
    }
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, ' ')
      .split(/\s+/);

    for (const token of tokens) {
      if (token.length < 2 || token.length > 40 || STOP_WORDS.has(token)) {
        continue;
      }
      keywords.add(token);
      if (keywords.size >= maxKeywords) {
        return Array.from(keywords);
      }
    }
  }

  return Array.from(keywords);
}

/**
 * Scans the workspace sandbox (ignoring build/dependency folders) to detect concrete StackTags
 * so the skill loader and episodic memory retriever match the real project stack.
 */
export async function detectWorkspaceStack(
  sandbox: FileSandboxTool,
): Promise<WorkspaceStackDetection> {
  const rawFiles = await sandbox.listFiles();
  const files = rawFiles.filter((filePath) => !shouldIgnoreRepoMapPath(filePath));
  const stacks = new Set<StackTag>();

  let hasHtml = false;
  let hasMjs = false;
  let hasCjs = false;
  let hasJs = false;
  let hasTs = false;
  let hasJsxOrTsx = false;

  for (const relPath of files) {
    const lower = relPath.toLowerCase();
    const ext = path.extname(lower);
    const base = path.basename(lower);

    if (ext === '.html' || ext === '.htm') hasHtml = true;
    if (ext === '.mjs') hasMjs = true;
    if (ext === '.cjs') hasCjs = true;
    if (ext === '.js') hasJs = true;
    if (ext === '.ts' || ext === '.tsx') hasTs = true;
    if (ext === '.jsx' || ext === '.tsx') hasJsxOrTsx = true;

    if (base === 'tsconfig.json') stacks.add('typescript');
    if (base.startsWith('vite.config.')) stacks.add('vite');
    if (base.startsWith('tailwind.config.')) stacks.add('tailwind');
    if (base.startsWith('vitest.config.')) stacks.add('vitest');
  }

  let hasPackageJson = false;
  let packageModuleType: string | undefined;
  const depNames = new Set<string>();

  if (await sandbox.exists('package.json')) {
    hasPackageJson = true;
    try {
      const raw = await sandbox.readFile('package.json');
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        if (typeof parsed.type === 'string') {
          packageModuleType = parsed.type.trim().toLowerCase();
        }

        if (isRecord(parsed.dependencies)) {
          for (const key of Object.keys(parsed.dependencies)) {
            depNames.add(key.toLowerCase());
          }
        }
        if (isRecord(parsed.devDependencies)) {
          for (const key of Object.keys(parsed.devDependencies)) {
            depNames.add(key.toLowerCase());
          }
        }

        if (depNames.has('react') || depNames.has('react-dom')) stacks.add('react');
        if (depNames.has('vite')) stacks.add('vite');
        if (depNames.has('express')) stacks.add('express');
        if (depNames.has('tailwindcss') || depNames.has('@tailwindcss/vite')) {
          stacks.add('tailwind');
        }
        if (depNames.has('typescript')) stacks.add('typescript');
        if (depNames.has('vitest')) stacks.add('vitest');

        if (isRecord(parsed.scripts)) {
          const scriptsText = Object.values(parsed.scripts)
            .filter((v): v is string => typeof v === 'string')
            .join(' ')
            .toLowerCase();
          if (scriptsText.includes('node --test')) stacks.add('node-test');
          if (scriptsText.includes('vitest')) stacks.add('vitest');
          if (scriptsText.includes('vite')) stacks.add('vite');
        }
      }
    } catch {
      // Ignore malformed package.json during stack detection
    }
  }

  if (hasTs) {
    stacks.add('typescript');
  }
  const hasExplicitReactDependency = depNames.has('react') || depNames.has('react-dom');
  // Avoid falsely tagging React from leftover unused .jsx files when HTML + package.json have no React/Vite deps
  const looksLikeVanillaHtmlRepo = hasPackageJson && hasHtml && !hasExplicitReactDependency && !stacks.has('vite');
  if (hasJsxOrTsx && !stacks.has('react') && !looksLikeVanillaHtmlRepo) {
    stacks.add('react');
  }
  if (hasMjs || packageModuleType === 'module') {
    stacks.add('node-esm');
  } else if (hasCjs || (hasJs && packageModuleType === 'commonjs')) {
    stacks.add('node-cjs');
  }

  if (hasHtml && !stacks.has('react') && !stacks.has('vite')) {
    stacks.add('static-html');
  }

  return {
    stacks: Array.from(stacks).sort(),
    fileCount: files.length,
    hasPackageJson,
  };
}
