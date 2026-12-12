type Fault = 'transport_unavailable' | 'server_failure' | 'render_failure';
type Reporter = (operation: string, reason: Fault) => Promise<boolean>;

const operations: Record<string, string> = {
  'auth/v1/user': 'staff_session',
  'rest/v1/clinic_staff': 'staff_session',
  'rest/v1/clinic_settings': 'read_schedule',
  'rest/v1/clinic_appointments': 'read_schedule',
  'rest/v1/clinic_visit_records': 'read_visit',
  'rest/v1/clinic_patients': 'read_patient',
  'rest/v1/clinic_services': 'read_availability',
  'rest/v1/rpc/clinic_exception_cases_v2': 'read_exceptions',
  'rest/v1/rpc/clinic_available_slots': 'read_availability',
  'rest/v1/rpc/clinic_pending_treatment_requests': 'read_treatment',
  'rest/v1/rpc/clinic_treatment_alternative_slots': 'read_treatment',
  'rest/v1/rpc/clinic_transition_appointment': 'change_appointment',
  'rest/v1/rpc/clinic_record_appointment_exception': 'change_appointment',
  'rest/v1/rpc/clinic_book_follow_up': 'book_follow_up',
  'rest/v1/rpc/clinic_approve_treatment': 'approve_treatment',
  'rest/v1/rpc/clinic_approve_treatment_alternative': 'approve_treatment',
  'rest/v1/rpc/clinic_reject_treatment': 'reject_treatment',
  'rest/v1/rpc/clinic_correct_visit_summary': 'correct_visit',
  'rest/v1/rpc/clinic_correct_patient_phone': 'correct_phone',
  'rest/v1/rpc/clinic_preview_unavailability': 'manage_unavailability',
  'rest/v1/rpc/clinic_active_unavailability': 'read_exceptions',
  'rest/v1/rpc/clinic_apply_unavailability': 'manage_unavailability',
  'rest/v1/rpc/clinic_reopen_unavailability': 'manage_unavailability',
};

export function createOperatorMonitoring(origin: string) {
  const pending = new Map<string, { operation: string; reason: Fault; until: number }>();
  const cooldown = new Map<string, number>();
  let nextFlush = 0;
  let sending = false;
  let active = false;
  let submit: Reporter | undefined;

  function flush() {
    if (!active || !submit || sending || Date.now() < nextFlush) return;
    const now = Date.now();
    for (const [key, item] of pending) if (item.until <= now) pending.delete(key);
    const item = pending.entries().next().value;
    if (!item) return;
    const [key, report] = item;
    sending = true;
    nextFlush = now + 5000;
    void Promise.resolve().then(() => submit!(report.operation, report.reason)).then(ok => {
      if (ok && pending.get(key) === report) pending.delete(key);
    }).catch(() => { /* Best-effort, retry only on a later successful clinic request. */ })
      .finally(() => { sending = false; });
  }

  function record(operation: string, reason: Fault) {
    const now = Date.now();
    const key = operation + '/' + reason;
    if (!active || (cooldown.get(key) ?? 0) > now || pending.has(key) || pending.size >= 12) return;
    cooldown.set(key, now + 10 * 60_000);
    pending.set(key, {operation, reason, until: now + 10 * 60_000});
    flush();
  }

  return {
    bind(reporter: Reporter) { submit = reporter; },
    setActive(ready: boolean) {
      active = ready;
      if (!ready) { pending.clear(); cooldown.clear(); }
    },
    retry: flush,
    renderFailure() { record('dashboard_render', 'render_failure'); },
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      const source = new URL(input instanceof Request ? input.url : input, origin);
      const operation = source.origin === origin && operations[source.pathname.slice(1)];
      const timeout = AbortSignal.timeout(12_000);
      const external = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const signal = external ? AbortSignal.any([external, timeout]) : timeout;
      try {
        const response = await fetch(input, { ...init, signal, cache: 'no-store' });
        if (operation && (response.status >= 500 || (response.status === 404 && source.pathname.startsWith('/rest/v1/rpc/')))) {
          record(operation, 'server_failure');
        }
        if (operation && response.ok) flush();
        return response;
      } catch (error) {
        if (operation && !external?.aborted) record(operation, 'transport_unavailable');
        throw error;
      }
    },
  };
}
