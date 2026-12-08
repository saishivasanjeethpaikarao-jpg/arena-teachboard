import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedClient: SupabaseClient | null = null;
let cachedKey = '';

export function getSupabaseClient(
  runtimeUrl?: string | null,
  runtimeAnonKey?: string | null
): SupabaseClient | null {
  const url = runtimeUrl || import.meta.env.VITE_SUPABASE_URL || '';
  const anonKey = runtimeAnonKey || import.meta.env.VITE_SUPABASE_ANON_KEY || '';

  if (!url || !anonKey) return null;

  const key = `${url}::${anonKey}`;
  if (!cachedClient || cachedKey !== key) {
    cachedClient = createClient(url, anonKey, {
      auth: {
        detectSessionInUrl: true,
        persistSession: true,
      },
    });
    cachedKey = key;
  }
  return cachedClient;
}
