import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './types';
import { createOperatorMonitoring } from './operatorMonitoring';

export type ClinicClient = SupabaseClient<Database>;
export const sessionKey = 'dental-clinic-staff-session';
const operatorMonitors = new WeakMap<ClinicClient, ReturnType<typeof createOperatorMonitoring>>();
export const operatorMonitoring = (client: ClinicClient) => operatorMonitors.get(client);

export function createClinicClient(url: string | undefined, key: string | undefined): ClinicClient | null {
  if (!url || !key?.startsWith('sb_publishable_')) return null;

  try {
    const endpoint = new URL(url);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) return null;

    const monitoring = createOperatorMonitoring(endpoint.origin);
    const client = createClient<Database>(endpoint.origin, key, {
      db: { schema: 'public' },
      auth: {
        storage: window.sessionStorage,
        storageKey: sessionKey,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
      global: {
        fetch: monitoring.fetch,
      },
    });
    monitoring.bind(async (p_operation, p_reason) => {
      const { error } = await client.rpc('clinic_report_dashboard_fault', { p_operation, p_reason });
      return !error;
    });
    operatorMonitors.set(client, monitoring);
    return client;
  } catch {
    return null;
  }
}
