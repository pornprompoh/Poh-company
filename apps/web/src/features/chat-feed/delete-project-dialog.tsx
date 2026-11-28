import type { Project } from '@poh-company/shared';
import { AlertTriangle, Check, Copy, Loader2, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  getProjectDeletionImpact,
  isConfirmationNameMatched,
  type ProjectDeletionImpact,
} from '@/features/chat-feed/delete-project.service';
import { cn } from '@/lib/utils';

export interface DeleteProjectDialogProps {
  readonly open: boolean;
  readonly project: Project | null;
  readonly companySlug: string;
  readonly onClose: () => void;
  readonly onConfirmDelete: (project: Project) => Promise<void>;
}

const COPY_FEEDBACK_MS = 2000;

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function DeleteProjectDialog({
  open,
  project,
  companySlug,
  onClose,
  onConfirmDelete,
}: DeleteProjectDialogProps) {
  const [impact, setImpact] = useState<ProjectDeletionImpact | null>(null);
  const [isLoadingImpact, setIsLoadingImpact] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [copied, setCopied] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || project === null) {
      setTypedName('');
      setCopied(false);
      setError(null);
      setImpact(null);
      setIsLoadingImpact(false);
      setIsDeleting(false);
      return;
    }

    let active = true;
    setTypedName('');
    setCopied(false);
    setError(null);
    setIsLoadingImpact(true);

    void getProjectDeletionImpact(project, companySlug)
      .then((result) => {
        if (active) {
          setImpact(result);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          const msg = err instanceof Error ? err.message : String(err);
          setError(msg);
        }
      })
      .finally(() => {
        if (active) {
          setIsLoadingImpact(false);
        }
      });

    return () => {
      active = false;
    };
  }, [companySlug, open, project]);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => {
      setCopied(false);
    }, COPY_FEEDBACK_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [copied]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isDeleting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isDeleting, onClose, open]);

  if (!open || project === null) {
    return null;
  }

  const isRunning = project.status === 'running';
  const nameMatches = isConfirmationNameMatched(typedName, project.title);
  const canConfirm = !isLoadingImpact && !isDeleting && !isRunning && nameMatches;
  const totalWebpCount =
    impact !== null ? Math.max(impact.screenshotCount, impact.storagePaths.length) : 0;

  const handleCopy = async (): Promise<void> => {
    const ok = await copyTextToClipboard(project.title);
    if (ok) {
      setCopied(true);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!canConfirm) {
      return;
    }

    setIsDeleting(true);
    setError(null);
    try {
      await onConfirmDelete(project);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="ลบโปรเจกต์ถาวร"
      onClick={() => {
        if (!isDeleting) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <form
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => void handleSubmit(event)}
        className="w-full max-w-md space-y-4 rounded-xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-400">
              <AlertTriangle className="h-4 w-4" />
            </span>
            <h2 className="text-sm font-semibold text-zinc-100">ลบโปรเจกต์ถาวร</h2>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-zinc-400 hover:text-zinc-100"
            disabled={isDeleting}
            onClick={onClose}
            aria-label="ปิดหน้าต่าง"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Impact Summary */}
        <div className="space-y-2 rounded-lg border border-zinc-800/90 bg-zinc-900/50 p-3.5 text-xs">
          <p className="font-medium text-zinc-300">ข้อมูลที่จะถูกลบออกจากระบบถาวร:</p>

          {isLoadingImpact ? (
            <div className="space-y-1.5 py-1">
              <div className="h-3.5 w-3/4 animate-pulse rounded bg-zinc-800" />
              <div className="h-3.5 w-2/3 animate-pulse rounded bg-zinc-800" />
              <div className="h-3.5 w-4/5 animate-pulse rounded bg-zinc-800" />
            </div>
          ) : (
            <ul className="space-y-1 text-zinc-400">
              <li className="flex items-center justify-between gap-2">
                <span>• ข้อมูลโปรเจกต์ (`projects`)</span>
                <span className="font-mono text-zinc-200">{project.slug}</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <span>• ข้อความแชต Handoff (`project_messages`)</span>
                <span className="font-mono text-zinc-200">
                  {impact?.messageCount ?? 0} รายการ
                </span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <span>• ภาพแคป &amp; ไฟล์ WebP (Storage + DB)</span>
                <span className="font-mono text-zinc-200">{totalWebpCount} ไฟล์</span>
              </li>
            </ul>
          )}

          <p className="border-t border-zinc-800/80 pt-2 text-[11px] leading-relaxed text-zinc-500">
            การลบนี้มีผลเฉพาะบน Cloud Database &amp; Storage และไม่สามารถกู้คืนได้
            (โฟลเดอร์ในเครื่องและ GitHub Repo จะไม่ถูกลบ)
          </p>
        </div>

        {/* Active Running Guard */}
        {isRunning && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            โปรเจกต์นี้กำลังทำงานอยู่ (<span className="font-mono">running</span>) กรุณากดปุ่ม{' '}
            <span className="font-medium">Pause</span> ก่อนทำการลบ
          </div>
        )}

        {/* Copyable Project Name + Typed Confirmation */}
        <div className="space-y-2">
          <p className="text-xs text-zinc-400">
            พิมพ์ชื่อโปรเจกต์ด้านล่างให้ตรงกันเพื่อยืนยันการลบถาวร
          </p>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-sm text-zinc-100 select-all">
              {project.title}
            </code>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                'h-7 shrink-0 px-2.5 text-[11px]',
                copied && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
              )}
              onClick={() => void handleCopy()}
              disabled={isDeleting}
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3" />
                  <span>คัดลอกแล้ว ✓</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>คัดลอก</span>
                </>
              )}
            </Button>
          </div>

          <input
            type="text"
            value={typedName}
            onChange={(event) => setTypedName(event.target.value)}
            placeholder={project.title}
            autoComplete="off"
            spellCheck={false}
            disabled={isDeleting || isRunning}
            aria-label="พิมพ์ชื่อโปรเจกต์เพื่อยืนยันการลบ"
            className="h-9 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-red-500/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>

        {/* Inline Error */}
        {error !== null && (
          <p
            role="alert"
            className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"
          >
            {error}
          </p>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={isDeleting}
          >
            ยกเลิก
          </Button>
          <button
            type="submit"
            disabled={!canConfirm}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-red-600 px-3.5 text-xs font-medium text-white transition-colors hover:bg-red-500 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-red-600"
          >
            {isDeleting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>กำลังลบไฟล์และข้อมูล...</span>
              </>
            ) : (
              <>
                <Trash2 className="h-3.5 w-3.5" />
                <span>ลบโปรเจกต์ถาวร</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
