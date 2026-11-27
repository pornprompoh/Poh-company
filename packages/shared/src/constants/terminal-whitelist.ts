export const ALLOWED_TERMINAL_COMMANDS = [
  'pnpm',
  'npm',
  'npx',
  'node',
  'tsc',
  'vitest',
  'playwright',
  'eslint',
  'vite',
  'next',
] as const;

export type AllowedTerminalCommand = (typeof ALLOWED_TERMINAL_COMMANDS)[number];

export const BLOCKED_SHELL_PATTERNS = [
  '&&',
  '||',
  ';',
  '|',
  '`',
  '$(',
  '>',
  '>>',
  '<',
  'rm -rf',
  'del /f',
  'rmdir /s',
  'sudo',
  'su',
  'chmod',
  'chown',
  'curl',
  'wget',
  'powershell',
  'cmd /c',
  'sh -c',
  'bash -c',
] as const;

export type BlockedShellPattern = (typeof BLOCKED_SHELL_PATTERNS)[number];
