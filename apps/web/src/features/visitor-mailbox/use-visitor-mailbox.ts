import type {
  VisitorMailboxCategory,
  VisitorMailboxMessage,
  VisitorMailboxQuota,
} from '@poh-company/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

const DEFAULT_DAILY_LIMIT = 5;
const COOLDOWN_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

export interface SendMailboxMessageInput {
  readonly senderName: string;
  readonly category: VisitorMailboxCategory;
  readonly message: string;
}

export interface SendMailboxMessageResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface UseVisitorMailboxOptions {
  readonly companyId: string | undefined;
  readonly userEmail?: string | null;
  readonly isOwner: boolean;
}

export interface UseVisitorMailboxResult {
  readonly messages: readonly VisitorMailboxMessage[];
  readonly unreadCount: number;
  readonly quota: VisitorMailboxQuota | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly sendMessage: (input: SendMailboxMessageInput) => Promise<SendMailboxMessageResult>;
  readonly markAsRead: (messageId: string) => Promise<void>;
  readonly markAllAsRead: () => Promise<void>;
  readonly deleteMessage: (messageId: string) => Promise<void>;
}

const VALID_CATEGORIES: ReadonlySet<string> = new Set(['suggestion', 'idea', 'greeting']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseMailboxRow(raw: unknown): VisitorMailboxMessage | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.id !== 'string' ||
    typeof raw.company_id !== 'string' ||
    typeof raw.sender_user_id !== 'string' ||
    typeof raw.sender_name !== 'string' ||
    typeof raw.message !== 'string' ||
    typeof raw.created_at !== 'string'
  ) {
    return null;
  }

  const rawCategory = typeof raw.category === 'string' ? raw.category : 'suggestion';
  const category: VisitorMailboxCategory = VALID_CATEGORIES.has(rawCategory)
    ? (rawCategory as VisitorMailboxCategory)
    : 'suggestion';

  return {
    id: raw.id,
    company_id: raw.company_id,
    sender_user_id: raw.sender_user_id,
    sender_name: raw.sender_name,
    sender_email: typeof raw.sender_email === 'string' ? raw.sender_email : null,
    category,
    message: raw.message,
    is_read: raw.is_read === true,
    created_at: raw.created_at,
  };
}

function sortDescByCreatedAt(items: readonly VisitorMailboxMessage[]): VisitorMailboxMessage[] {
  return [...items].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function deriveDefaultSenderName(email: string | null | undefined): string {
  if (typeof email !== 'string' || email.trim().length === 0) {
    return 'Visitor';
  }
  const prefix = email.split('@')[0]?.trim() ?? '';
  if (prefix.length === 0) {
    return 'Visitor';
  }
  return prefix.slice(0, 60);
}

function parseMailboxQuotaRow(raw: unknown): VisitorMailboxQuota | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!isRecord(row)) {
    return null;
  }
  const dailyLimit =
    typeof row.daily_limit === 'number' && Number.isFinite(row.daily_limit)
      ? row.daily_limit
      : DEFAULT_DAILY_LIMIT;
  const usedLast24h =
    typeof row.used_last_24h === 'number' && Number.isFinite(row.used_last_24h)
      ? row.used_last_24h
      : 0;
  const remaining =
    typeof row.remaining === 'number' && Number.isFinite(row.remaining)
      ? Math.max(0, row.remaining)
      : Math.max(0, dailyLimit - usedLast24h);

  return {
    daily_limit: dailyLimit,
    used_last_24h: usedLast24h,
    remaining,
    next_available_at: typeof row.next_available_at === 'string' ? row.next_available_at : null,
  };
}

function deriveLocalQuotaFallback(messages: readonly VisitorMailboxMessage[]): VisitorMailboxQuota {
  const nowMs = Date.now();
  const recentTimestamps = messages
    .map((item) => Date.parse(item.created_at))
    .filter((ts) => Number.isFinite(ts) && nowMs - ts < DAY_MS);

  const used = recentTimestamps.length;
  const remaining = Math.max(0, DEFAULT_DAILY_LIMIT - used);
  let nextAvailableAt: string | null = null;

  if (remaining === 0 && recentTimestamps.length > 0) {
    const oldest = Math.min(...recentTimestamps);
    nextAvailableAt = new Date(oldest + DAY_MS).toISOString();
  } else if (recentTimestamps.length > 0) {
    const latest = Math.max(...recentTimestamps);
    if (latest + COOLDOWN_MS > nowMs) {
      nextAvailableAt = new Date(latest + COOLDOWN_MS).toISOString();
    }
  }

  return {
    daily_limit: DEFAULT_DAILY_LIMIT,
    used_last_24h: used,
    remaining,
    next_available_at: nextAvailableAt,
  };
}

export function formatMailboxInsertError(rawMessage: string): string {
  const upper = rawMessage.toUpperCase();
  if (upper.includes('MAILBOX_DAILY_LIMIT_EXCEEDED')) {
    return 'Daily limit reached (5/5 notes in 24 hours). Please try again tomorrow.';
  }
  if (upper.includes('MAILBOX_COOLDOWN_ACTIVE')) {
    return 'Please wait 15 seconds before sending another note.';
  }
  return rawMessage;
}

/**
 * Realtime hook for `public.visitor_mailbox`.
 * - Owner receives all company visitor messages, live unread count, mark read, and delete.
 * - Visitor sees only their own sent notes (enforced by Supabase RLS) and can submit new notes.
 */
export function useVisitorMailbox({
  companyId,
  userEmail,
  isOwner,
}: UseVisitorMailboxOptions): UseVisitorMailboxResult {
  const [messages, setMessages] = useState<VisitorMailboxMessage[]>([]);
  const [quota, setQuota] = useState<VisitorMailboxQuota | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshQuota = useCallback(
    async (fallbackMessages?: readonly VisitorMailboxMessage[]): Promise<void> => {
      if (isOwner) {
        setQuota(null);
        return;
      }

      const supabase = getSupabaseClient();
      const { data, error: rpcError } = await supabase.rpc('get_my_mailbox_quota');
      if (rpcError === null) {
        const parsed = parseMailboxQuotaRow(data);
        if (parsed !== null) {
          setQuota(parsed);
          return;
        }
      }

      if (fallbackMessages !== undefined) {
        setQuota(deriveLocalQuotaFallback(fallbackMessages));
      }
    },
    [isOwner],
  );

  useEffect(() => {
    if (companyId === undefined || companyId.length === 0) {
      setMessages([]);
      setQuota(null);
      setLoading(false);
      setError(null);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;
    setLoading(true);
    setError(null);

    const fetchMessages = async (): Promise<void> => {
      const { data, error: fetchError } = await supabase
        .from('visitor_mailbox')
        .select(
          'id, company_id, sender_user_id, sender_name, sender_email, category, message, is_read, created_at',
        )
        .eq('company_id', companyId)
        .order('created_at', { ascending: false })
        .limit(100);

      if (!active) {
        return;
      }

      if (fetchError !== null) {
        setError(fetchError.message);
        setLoading(false);
        return;
      }

      const parsed = Array.isArray(data)
        ? data
            .map((row: unknown) => parseMailboxRow(row))
            .filter((row): row is VisitorMailboxMessage => row !== null)
        : [];

      const sorted = sortDescByCreatedAt(parsed);
      setMessages(sorted);
      setLoading(false);
      if (!isOwner) {
        void refreshQuota(sorted);
      }
    };

    void fetchMessages();

    const channel = supabase
      .channel(`visitor-mailbox-${companyId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'visitor_mailbox',
          filter: `company_id=eq.${companyId}`,
        },
        (payload) => {
          if (!active) {
            return;
          }

          if (payload.eventType === 'DELETE') {
            const deletedId = isRecord(payload.old) && typeof payload.old.id === 'string'
              ? payload.old.id
              : null;
            if (deletedId !== null) {
              setMessages((prev) => prev.filter((item) => item.id !== deletedId));
            }
            return;
          }

          const nextRow = parseMailboxRow(payload.new);
          if (nextRow === null) {
            return;
          }

          setMessages((prev) => {
            const idx = prev.findIndex((item) => item.id === nextRow.id);
            if (idx >= 0) {
              const updated = [...prev];
              updated[idx] = nextRow;
              return sortDescByCreatedAt(updated);
            }
            return sortDescByCreatedAt([nextRow, ...prev]);
          });
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [companyId, isOwner, refreshQuota]);

  const unreadCount = useMemo<number>(() => {
    if (!isOwner) {
      return 0;
    }
    let count = 0;
    for (const msg of messages) {
      if (!msg.is_read) {
        count += 1;
      }
    }
    return count;
  }, [isOwner, messages]);

  const sendMessage = useCallback(
    async (input: SendMailboxMessageInput): Promise<SendMailboxMessageResult> => {
      if (companyId === undefined || companyId.length === 0) {
        return { ok: false, error: 'Company context is not ready yet.' };
      }

      const trimmedName = input.senderName.trim();
      const trimmedMessage = input.message.trim();

      if (trimmedName.length === 0 || trimmedName.length > 60) {
        return { ok: false, error: 'Display name must be between 1 and 60 characters.' };
      }
      if (trimmedMessage.length === 0 || trimmedMessage.length > 500) {
        return { ok: false, error: 'Message must be between 1 and 500 characters.' };
      }

      const supabase = getSupabaseClient();
      const { data, error: insertError } = await supabase
        .from('visitor_mailbox')
        .insert({
          company_id: companyId,
          sender_name: trimmedName,
          sender_email: userEmail ?? null,
          category: input.category,
          message: trimmedMessage,
        })
        .select(
          'id, company_id, sender_user_id, sender_name, sender_email, category, message, is_read, created_at',
        )
        .single();

      if (insertError !== null) {
        if (!isOwner) {
          void refreshQuota();
        }
        return { ok: false, error: formatMailboxInsertError(insertError.message) };
      }

      const created = parseMailboxRow(data);
      if (created !== null) {
        setMessages((prev) => {
          if (prev.some((item) => item.id === created.id)) {
            return prev;
          }
          const next = sortDescByCreatedAt([created, ...prev]);
          if (!isOwner) {
            void refreshQuota(next);
          }
          return next;
        });
      } else if (!isOwner) {
        void refreshQuota();
      }

      return { ok: true, error: null };
    },
    [companyId, isOwner, refreshQuota, userEmail],
  );

  const markAsRead = useCallback(
    async (messageId: string): Promise<void> => {
      if (!isOwner) {
        return;
      }
      setMessages((prev) =>
        prev.map((item) => (item.id === messageId ? { ...item, is_read: true } : item)),
      );

      const supabase = getSupabaseClient();
      const { error: updateError } = await supabase
        .from('visitor_mailbox')
        .update({ is_read: true })
        .eq('id', messageId);

      if (updateError !== null) {
        setError(updateError.message);
      }
    },
    [isOwner],
  );

  const markAllAsRead = useCallback(async (): Promise<void> => {
    if (!isOwner || companyId === undefined || companyId.length === 0) {
      return;
    }
    setMessages((prev) => prev.map((item) => ({ ...item, is_read: true })));

    const supabase = getSupabaseClient();
    const { error: updateError } = await supabase
      .from('visitor_mailbox')
      .update({ is_read: true })
      .eq('company_id', companyId)
      .eq('is_read', false);

    if (updateError !== null) {
      setError(updateError.message);
    }
  }, [companyId, isOwner]);

  const deleteMessage = useCallback(
    async (messageId: string): Promise<void> => {
      if (!isOwner) {
        return;
      }
      setMessages((prev) => prev.filter((item) => item.id !== messageId));

      const supabase = getSupabaseClient();
      const { error: deleteError } = await supabase
        .from('visitor_mailbox')
        .delete()
        .eq('id', messageId);

      if (deleteError !== null) {
        setError(deleteError.message);
      }
    },
    [isOwner],
  );

  return {
    messages,
    unreadCount,
    quota,
    loading,
    error,
    sendMessage,
    markAsRead,
    markAllAsRead,
    deleteMessage,
  };
}
