import type { Agent, AgentRoleKey, AgentSpriteConfig, AgentToolKey } from '@poh-company/shared';
import { Check, Lock, X } from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  ALL_AGENT_TOOL_KEYS,
  MODEL_PRESETS,
  SEEDED_ROLE_KEYS,
  type CreateAgentInput,
  type UpdateAgentInput,
} from '@/features/agent-pool/use-agent-pool';
import { cn } from '@/lib/utils';

export interface AgentFormDrawerProps {
  readonly open: boolean;
  readonly agent: Agent | null;
  readonly localOllamaModels: readonly string[];
  readonly onClose: () => void;
  readonly onCreate: (input: CreateAgentInput) => Promise<Agent | null>;
  readonly onUpdate: (id: string, input: UpdateAgentInput) => Promise<Agent | null>;
}

const ACCENT_COLORS: readonly string[] = [
  '#F59E0B',
  '#38BDF8',
  '#818CF8',
  '#EC4899',
  '#22C55E',
  '#14B8A6',
  '#F97316',
  '#A855F7',
  '#06B6D4',
];

const SPRITE_VARIANTS: readonly string[] = [
  'executive',
  'planner',
  'architect',
  'designer',
  'developer',
  'tester',
  'reviewer',
  'devops',
  'specialist',
];

const TOOL_GROUPS: readonly {
  readonly label: string;
  readonly tools: readonly AgentToolKey[];
}[] = [
  { label: 'Orchestration', tools: ['route_next', 'update_status'] },
  { label: 'Files', tools: ['read_file', 'write_md', 'write_sql', 'write_file'] },
  { label: 'Build & QA', tools: ['run_build', 'run_test', 'process_manager', 'terminal_whitelist'] },
  { label: 'Visual', tools: ['playwright_qa', 'upload_webp'] },
  { label: 'Release', tools: ['git_manager', 'github_pr'] },
];

function slugifyRoleKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
}

function isSeededRoleKey(roleKey: string): boolean {
  return SEEDED_ROLE_KEYS.has(roleKey as AgentRoleKey);
}

export function AgentFormDrawer({
  open,
  agent,
  localOllamaModels,
  onClose,
  onCreate,
  onUpdate,
}: AgentFormDrawerProps) {
  const isEditing = agent !== null;
  const roleLocked = isEditing;

  const [name, setName] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [roleTouched, setRoleTouched] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [primaryModel, setPrimaryModel] = useState('gemini-flash');
  const [fallbackModel, setFallbackModel] = useState('ollama/qwen');
  const [allowedTools, setAllowedTools] = useState<AgentToolKey[]>(['read_file', 'write_md']);
  const [accentColor, setAccentColor] = useState('#38BDF8');
  const [variant, setVariant] = useState('specialist');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    if (agent !== null) {
      setName(agent.name);
      setRoleKey(agent.role_key);
      setRoleTouched(true);
      setSystemPrompt(agent.system_prompt);
      setPrimaryModel(agent.primary_model);
      setFallbackModel(agent.fallback_model);
      setAllowedTools([...agent.allowed_tools]);
      setAccentColor(agent.sprite_config.color ?? '#38BDF8');
      setVariant(agent.sprite_config.variant ?? 'specialist');
    } else {
      setName('');
      setRoleKey('');
      setRoleTouched(false);
      setSystemPrompt('');
      setPrimaryModel('gemini-flash');
      setFallbackModel('ollama/qwen');
      setAllowedTools(['read_file', 'write_md']);
      setAccentColor('#38BDF8');
      setVariant('specialist');
    }
    setFormError(null);
  }, [agent, open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, open]);

  const modelSuggestions = useMemo<string[]>(() => {
    const formattedLocal = localOllamaModels
      .map((model) => (model.startsWith('ollama/') ? model : `ollama/${model}`))
      .filter((model) => model.length > 'ollama/'.length);
    return Array.from(new Set([...MODEL_PRESETS, ...formattedLocal]));
  }, [localOllamaModels]);

  if (!open) {
    return null;
  }

  const toggleTool = (tool: AgentToolKey): void => {
    setAllowedTools((prev) =>
      prev.includes(tool) ? prev.filter((item) => item !== tool) : [...prev, tool],
    );
  };

  const handleNameChange = (value: string): void => {
    setName(value);
    if (!isEditing && !roleTouched) {
      setRoleKey(slugifyRoleKey(value));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(null);

    const cleanName = name.trim();
    const cleanRole = roleKey.trim().toLowerCase();
    const cleanPrompt = systemPrompt.trim();
    const cleanPrimary = primaryModel.trim();
    const cleanFallback = fallbackModel.trim();

    if (cleanName.length === 0 || cleanPrompt.length === 0) {
      setFormError('Name and system prompt are required.');
      return;
    }
    if (!isEditing && !/^[a-z0-9_]+$/.test(cleanRole)) {
      setFormError('role_key must match ^[a-z0-9_]+$ (lowercase, digits, underscore).');
      return;
    }
    if (cleanPrimary.length === 0 || cleanFallback.length === 0) {
      setFormError('Primary and fallback models are required.');
      return;
    }

    const nextSpriteConfig: AgentSpriteConfig = {
      ...(agent?.sprite_config ?? {}),
      color: accentColor,
      variant,
      spriteSheetKey: agent?.sprite_config.spriteSheetKey ?? `agent_${cleanRole}`,
    };

    const orderedTools = ALL_AGENT_TOOL_KEYS.filter((tool) => allowedTools.includes(tool));

    setSaving(true);
    try {
      const saved = isEditing
        ? await onUpdate(agent.id, {
            name: cleanName,
            system_prompt: cleanPrompt,
            primary_model: cleanPrimary,
            fallback_model: cleanFallback,
            allowed_tools: orderedTools,
            sprite_config: nextSpriteConfig,
          })
        : await onCreate({
            role_key: cleanRole,
            name: cleanName,
            system_prompt: cleanPrompt,
            primary_model: cleanPrimary,
            fallback_model: cleanFallback,
            allowed_tools: orderedTools,
            sprite_config: nextSpriteConfig,
          });

      if (saved !== null) {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEditing ? `Edit ${agent.name}` : 'Create agent'}
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-zinc-950/75 backdrop-blur-xs"
    >
      <form
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => void handleSubmit(event)}
        className="flex h-dvh w-full max-w-lg flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: accentColor }}
            />
            <h2 className="truncate text-sm font-medium text-zinc-100">
              {isEditing ? agent.name : 'New Agent'}
            </h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={onClose}
            aria-label="Close drawer"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 scrollbar-none">
          {formError !== null && (
            <p className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {formError}
            </p>
          )}

          {/* Identity */}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-[11px] font-medium text-zinc-400">Display Name</span>
              <input
                type="text"
                value={name}
                onChange={(event) => handleNameChange(event.target.value)}
                placeholder="e.g. Security Auditor"
                required
                className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
              />
            </label>

            <label className="space-y-1.5">
              <span className="flex items-center gap-1 text-[11px] font-medium text-zinc-400">
                <span>Role Key</span>
                {roleLocked && <Lock className="h-3 w-3 text-zinc-500" />}
              </span>
              <input
                type="text"
                value={roleKey}
                disabled={roleLocked}
                onChange={(event) => {
                  setRoleTouched(true);
                  setRoleKey(event.target.value.toLowerCase());
                }}
                placeholder="security_auditor"
                required
                className={cn(
                  'h-8 w-full rounded-md border border-zinc-800 px-2.5 font-mono text-xs focus:border-zinc-600 focus:outline-none',
                  roleLocked
                    ? 'cursor-not-allowed bg-zinc-900/40 text-zinc-500'
                    : 'bg-zinc-900/70 text-zinc-100 placeholder:text-zinc-600',
                )}
              />
              {isEditing && isSeededRoleKey(agent.role_key) && (
                <p className="font-mono text-[10px] text-zinc-600">Bound to Worker handler</p>
              )}
            </label>
          </div>

          {/* System Prompt */}
          <label className="block space-y-1.5">
            <span className="text-[11px] font-medium text-zinc-400">System Prompt</span>
            <textarea
              rows={5}
              value={systemPrompt}
              onChange={(event) => setSystemPrompt(event.target.value)}
              placeholder="Single-responsibility instructions for this role..."
              required
              className="w-full resize-y rounded-md border border-zinc-800 bg-zinc-900/70 p-2.5 font-mono text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none scrollbar-none"
            />
          </label>

          {/* Model Configuration */}
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5">
                <span className="text-[11px] font-medium text-zinc-400">Primary Model</span>
                <input
                  type="text"
                  list="agent-model-presets"
                  value={primaryModel}
                  onChange={(event) => setPrimaryModel(event.target.value)}
                  required
                  className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 font-mono text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
                />
              </label>

              <label className="space-y-1.5">
                <span className="text-[11px] font-medium text-zinc-400">Fallback Model</span>
                <input
                  type="text"
                  list="agent-model-presets"
                  value={fallbackModel}
                  onChange={(event) => setFallbackModel(event.target.value)}
                  required
                  className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 font-mono text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
                />
              </label>
            </div>

            <datalist id="agent-model-presets">
              {modelSuggestions.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>

            <div className="space-y-1.5">
              <span className="block font-mono text-[10px] text-zinc-500">
                Quick-pick fallback (Cloud / Local Ollama)
              </span>
              <div className="flex flex-wrap gap-1">
                {modelSuggestions.map((model) => {
                  const isOllamaLocal =
                    model.startsWith('ollama/') && !MODEL_PRESETS.includes(model);
                  return (
                    <button
                      key={model}
                      type="button"
                      onClick={() => setFallbackModel(model)}
                      className={cn(
                        'rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors cursor-pointer',
                        fallbackModel === model
                          ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                          : isOllamaLocal
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:border-emerald-500/50'
                            : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                      )}
                    >
                      {model}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Allowed Tools (14 AgentToolKey) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">Allowed Tools</span>
              <span className="font-mono text-[10px] text-zinc-500">
                {allowedTools.length}/{ALL_AGENT_TOOL_KEYS.length}
              </span>
            </div>

            <div className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-900/40 p-3">
              {TOOL_GROUPS.map((group) => (
                <div key={group.label} className="space-y-1">
                  <p className="font-mono text-[10px] text-zinc-500">{group.label}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {group.tools.map((tool) => {
                      const active = allowedTools.includes(tool);
                      return (
                        <button
                          key={tool}
                          type="button"
                          onClick={() => toggleTool(tool)}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] transition-colors cursor-pointer',
                            active
                              ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                              : 'border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300',
                          )}
                        >
                          {active && <Check className="h-3 w-3 text-emerald-400" />}
                          <span>{tool}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Sprite Config */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="text-[11px] font-medium text-zinc-400">Sprite Accent</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {ACCENT_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setAccentColor(hex)}
                    aria-label={`Select color ${hex}`}
                    className={cn(
                      'h-6 w-6 rounded-full border transition-transform cursor-pointer',
                      accentColor.toLowerCase() === hex.toLowerCase()
                        ? 'scale-110 border-white ring-2 ring-zinc-600'
                        : 'border-zinc-700 hover:scale-105',
                    )}
                    style={{ backgroundColor: hex }}
                  />
                ))}
                <input
                  type="text"
                  value={accentColor}
                  onChange={(event) => setAccentColor(event.target.value)}
                  aria-label="Custom accent hex color"
                  className="h-6 w-20 rounded border border-zinc-800 bg-zinc-900 px-1.5 font-mono text-[10px] text-zinc-200 focus:border-zinc-600 focus:outline-none"
                />
              </div>
            </div>

            <label className="space-y-1.5">
              <span className="text-[11px] font-medium text-zinc-400">Sprite Variant</span>
              <select
                value={variant}
                onChange={(event) => setVariant(event.target.value)}
                className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-2.5 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
              >
                {SPRITE_VARIANTS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-zinc-800/80 px-5 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? 'Saving...' : isEditing ? 'Save Changes' : 'Create Agent'}
          </Button>
        </div>
      </form>
    </div>
  );
}
