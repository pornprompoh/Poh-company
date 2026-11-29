import type {
  VisitorMailboxCategory,
  VisitorMailboxMessage,
  VisitorMailboxQuota,
} from '@poh-company/shared';
import {
  Check,
  CheckCheck,
  Lightbulb,
  Mail,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  deriveDefaultSenderName,
  type SendMailboxMessageInput,
  type SendMailboxMessageResult,
} from '@/features/visitor-mailbox/use-visitor-mailbox';
import { cn } from '@/lib/utils';

export interface MailboxModalProps {
  readonly open: boolean;
  readonly isOwner: boolean;
  readonly userEmail?: string | null;
  readonly messages: readonly VisitorMailboxMessage[];
  readonly unreadCount: number;
  readonly quota?: VisitorMailboxQuota | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSendMessage: (input: SendMailboxMessageInput) => Promise<SendMailboxMessageResult>;
  readonly onMarkAsRead: (messageId: string) => Promise<void>;
  readonly onMarkAllAsRead: () => Promise<void>;
  readonly onDeleteMessage: (messageId: string) => Promise<void>;
  readonly onSentSound?: () => void;
}

const MAX_MESSAGE_CHARS = 500;
const MAX_NAME_CHARS = 60;

interface CategoryMeta {
  readonly key: VisitorMailboxCategory;
  readonly label: string;
  readonly badgeClass: string;
  readonly pillActiveClass: string;
}

const CATEGORIES: readonly CategoryMeta[] = [
  {
    key: 'suggestion',
    label: 'Suggestion',
    badgeClass: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
    pillActiveClass: 'border-sky-500/60 bg-sky-500/20 text-sky-200',
  },
  {
    key: 'idea',
    label: 'Idea',
    badgeClass: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
    pillActiveClass: 'border-amber-500/60 bg-amber-500/20 text-amber-200',
  },
  {
    key: 'greeting',
    label: 'Greeting',
    badgeClass: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
    pillActiveClass: 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200',
  },
] as const;

function getCategoryMeta(category: VisitorMailboxCategory): CategoryMeta {
  return CATEGORIES.find((item) => item.key === category) ?? CATEGORIES[0]!;
}

function formatRelativeTime(isoDate: string): string {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) {
    return '';
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86_400 * 7) return `${Math.floor(diffSec / 86_400)}d ago`;
  return new Date(parsed).toLocaleDateString();
}

/**
 * Dual-role dark glass modal for the in-office Interactive Mailbox prop:
 * - Visitor: Compose & drop a Suggestion / Idea / Greeting note + view their own sent notes.
 * - Owner: Realtime Visitor Suggestion Inbox with unread counters, mark-as-read, and delete.
 */
export function MailboxModal({
  open,
  isOwner,
  userEmail,
  messages,
  unreadCount,
  quota = null,
  loading,
  error,
  onClose,
  onSendMessage,
  onMarkAsRead,
  onMarkAllAsRead,
  onDeleteMessage,
  onSentSound,
}: MailboxModalProps) {
  const [senderName, setSenderName] = useState(() => deriveDefaultSenderName(userEmail));
  const [category, setCategory] = useState<VisitorMailboxCategory>('suggestion');
  const [messageText, setMessageText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [sentConfirmation, setSentConfirmation] = useState(false);

  // Sync default display name when email loads (without clobbering user edits while open)
  useEffect(() => {
    if (!open) {
      setSenderName(deriveDefaultSenderName(userEmail));
      setSubmitError(null);
      setSentConfirmation(false);
    }
  }, [open, userEmail]);

  // Close cleanly on Escape without triggering room exit
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const isDailyLimitReached = !isOwner && quota !== null && quota.remaining <= 0;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting || isDailyLimitReached) {
      return;
    }
    setSubmitError(null);
    setSentConfirmation(false);
    setSubmitting(true);

    const result = await onSendMessage({
      senderName,
      category,
      message: messageText,
    });

    setSubmitting(false);

    if (!result.ok) {
      setSubmitError(result.error ?? 'Failed to send note.');
      return;
    }

    setMessageText('');
    setSentConfirmation(true);
    onSentSound?.();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mailbox-modal-title"
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950/95 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-zinc-800/90 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className={cn(
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
                isOwner
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                  : 'border-sky-500/35 bg-sky-500/10 text-sky-300',
              )}
            >
              <Mail className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="mailbox-modal-title"
                  className="truncate text-sm font-semibold text-zinc-100"
                >
                  {isOwner ? 'Visitor Mailbox' : 'Office Mailbox'}
                </h2>
                {isOwner && unreadCount > 0 && (
                  <span className="inline-flex items-center rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-red-300">
                    {unreadCount} unread
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-zinc-400">
                {isOwner
                  ? 'Suggestions, ideas, and greetings left by office visitors'
                  : 'Leave a suggestion, idea, or greeting for the company owner'}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isOwner && unreadCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void onMarkAllAsRead()}
                className="h-7 px-2 text-[11px] text-zinc-300 hover:text-white"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                <span>Mark all read</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onClose}
              className="h-7 w-7 text-zinc-400 hover:text-zinc-100"
              aria-label="Close mailbox"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Body */}
        <div className="scrollbar-none flex-1 overflow-y-auto px-5 py-4">
          {error !== null && (
            <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {isOwner ? (
            /* ================= OWNER INBOX VIEW ================= */
            loading && messages.length === 0 ? (
              <div className="py-10 text-center font-mono text-xs text-zinc-500">
                Loading visitor notes...
              </div>
            ) : messages.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <div className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-500">
                  <Mail className="h-5 w-5" />
                </div>
                <p className="text-xs font-medium text-zinc-300">No visitor notes yet</p>
                <p className="mt-1 max-w-xs text-[11px] text-zinc-500">
                  When visitors drop a suggestion or greeting into the entrance mailbox, it will appear here in real time.
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {messages.map((item) => {
                  const cat = getCategoryMeta(item.category);
                  const isUnread = !item.is_read;
                  return (
                    <li
                      key={item.id}
                      className={cn(
                        'rounded-xl border p-3.5 transition-colors',
                        isUnread
                          ? 'border-sky-500/35 bg-zinc-900/90'
                          : 'border-zinc-800/80 bg-zinc-900/45',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isUnread && (
                              <span
                                className="h-2 w-2 shrink-0 rounded-full bg-sky-400"
                                title="Unread"
                              />
                            )}
                            <span className="truncate text-xs font-semibold text-zinc-100">
                              {item.sender_name}
                            </span>
                            <span
                              className={cn(
                                'inline-flex items-center rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none',
                                cat.badgeClass,
                              )}
                            >
                              {cat.label}
                            </span>
                            <span className="font-mono text-[10px] text-zinc-500">
                              {formatRelativeTime(item.created_at)}
                            </span>
                          </div>
                          {item.sender_email !== null && (
                            <p className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                              {item.sender_email}
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {isUnread && (
                            <button
                              type="button"
                              onClick={() => void onMarkAsRead(item.id)}
                              title="Mark as read"
                              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-zinc-800 bg-zinc-950 text-zinc-400 transition-colors hover:border-emerald-500/40 hover:text-emerald-300"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void onDeleteMessage(item.id)}
                            title="Delete note"
                            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-zinc-800 bg-zinc-950 text-zinc-400 transition-colors hover:border-red-500/40 hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-200">
                        {item.message}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            /* ================= VISITOR COMPOSE VIEW ================= */
            <div className="space-y-5">
              <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3.5">
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor="mailbox-sender-name"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      Your name
                    </label>
                    {quota !== null && (
                      <span
                        className={cn(
                          'inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px]',
                          quota.remaining === 0
                            ? 'border-red-500/40 bg-red-500/10 text-red-300'
                            : quota.remaining === 1
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                              : 'border-zinc-800 bg-zinc-900/90 text-zinc-400',
                        )}
                      >
                        {quota.remaining}/{quota.daily_limit} left today
                      </span>
                    )}
                  </div>
                  <input
                    id="mailbox-sender-name"
                    type="text"
                    maxLength={MAX_NAME_CHARS}
                    required
                    disabled={isDailyLimitReached}
                    value={senderName}
                    onChange={(event) => setSenderName(event.target.value)}
                    placeholder="Visitor name"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900/90 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500/60 focus:outline-none disabled:opacity-50"
                  />
                </div>

                <div>
                  <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                    Category
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {CATEGORIES.map((item) => {
                      const isActive = category === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => setCategory(item.key)}
                          className={cn(
                            'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors',
                            isActive
                              ? item.pillActiveClass
                              : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                          )}
                        >
                          {item.key === 'suggestion' ? (
                            <MessageSquarePlus className="h-3 w-3" />
                          ) : item.key === 'idea' ? (
                            <Lightbulb className="h-3 w-3" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          <span>{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label
                      htmlFor="mailbox-message-input"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      Message
                    </label>
                    <span
                      className={cn(
                        'font-mono text-[10px]',
                        messageText.length > MAX_MESSAGE_CHARS - 40
                          ? 'text-amber-400'
                          : 'text-zinc-500',
                      )}
                    >
                      {messageText.length}/{MAX_MESSAGE_CHARS}
                    </span>
                  </div>
                  <textarea
                    id="mailbox-message-input"
                    rows={4}
                    maxLength={MAX_MESSAGE_CHARS}
                    required
                    disabled={isDailyLimitReached}
                    value={messageText}
                    onChange={(event) => {
                      setMessageText(event.target.value);
                      if (sentConfirmation) {
                        setSentConfirmation(false);
                      }
                    }}
                    placeholder="Drop a suggestion, feature idea, or say hello to the team..."
                    className="w-full resize-none rounded-lg border border-zinc-800 bg-zinc-900/90 px-3 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500/60 focus:outline-none disabled:opacity-50"
                  />
                </div>

                {isDailyLimitReached && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    Daily limit reached ({quota?.daily_limit ?? 5}/{quota?.daily_limit ?? 5}). Try
                    again tomorrow.
                  </div>
                )}

                {submitError !== null && (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                    {submitError}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="min-h-[20px]">
                    {sentConfirmation && (
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400">
                        <Check className="h-3.5 w-3.5" />
                        <span>Sent! Delivered to owner mailbox.</span>
                      </span>
                    )}
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      submitting ||
                      isDailyLimitReached ||
                      senderName.trim().length === 0 ||
                      messageText.trim().length === 0
                    }
                    className="h-8 gap-1.5 bg-sky-500 px-3.5 text-xs font-medium text-zinc-950 hover:bg-sky-400"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{submitting ? 'Sending...' : 'Send Note'}</span>
                  </Button>
                </div>
              </form>

              {/* Visitor's own previously sent notes */}
              {messages.length > 0 && (
                <div className="border-t border-zinc-800/80 pt-4">
                  <h3 className="mb-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    Your sent notes ({messages.length})
                  </h3>
                  <ul className="space-y-2">
                    {messages.map((item) => {
                      const cat = getCategoryMeta(item.category);
                      return (
                        <li
                          key={item.id}
                          className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={cn(
                                'inline-flex items-center rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none',
                                cat.badgeClass,
                              )}
                            >
                              {cat.label}
                            </span>
                            <span className="font-mono text-[10px] text-zinc-500">
                              {formatRelativeTime(item.created_at)}
                            </span>
                          </div>
                          <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-300">
                            {item.message}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
