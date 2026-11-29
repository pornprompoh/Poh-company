import type { VisitorMailboxCategory, VisitorMailboxMessage } from '@poh-company/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (companyId === undefined || companyId.length === 0) {
      setMessages([]);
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

      setMessages(sortDescByCreatedAt(parsed));
      setLoading(false);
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
  }, [companyId]);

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
        return { ok: false, error: insertError.message };
      }

      const created = parseMailboxRow(data);
      if (created !== null) {
        setMessages((prev) => {
          if (prev.some((item) => item.id === created.id)) {
            return prev;
          }
          return sortDescByCreatedAt([created, ...prev]);
        });
      }

      return { ok: true, error: null };
    },
    [companyId, userEmail],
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
    loading,
    error,
    sendMessage,
    markAsRead,
    markAllAsRead,
    deleteMessage,
  };
}
