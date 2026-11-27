import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SupabaseAdminClient = SupabaseClient;

export function createSupabaseAdmin(
  supabaseUrl: string,
  serviceRoleKey: string,
): SupabaseAdminClient {
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
