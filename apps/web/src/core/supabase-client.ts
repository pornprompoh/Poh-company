import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseEnvStatus {
  readonly isConfigured: boolean;
  readonly missingVars: readonly string[];
  readonly supabaseUrl: string;
}

const rawSupabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
const rawSupabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

const missingVars: string[] = [];
if (rawSupabaseUrl.length === 0) {
  missingVars.push('VITE_SUPABASE_URL');
}
if (rawSupabaseAnonKey.length === 0) {
  missingVars.push('VITE_SUPABASE_ANON_KEY');
}

export const supabaseEnvStatus: SupabaseEnvStatus = {
  isConfigured: missingVars.length === 0,
  missingVars,
  supabaseUrl: rawSupabaseUrl,
};

let clientInstance: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!supabaseEnvStatus.isConfigured) {
    throw new Error(
      `Missing required Vite environment variable(s): ${supabaseEnvStatus.missingVars.join(', ')}`,
    );
  }

  if (clientInstance === null) {
    clientInstance = createClient(rawSupabaseUrl, rawSupabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }

  return clientInstance;
}
