import { expect, test, type Page } from '@playwright/test';
import { arabicMessages, languagePreferenceKey, translate } from '../src/messages';
import type { AppointmentStatus, FollowUpArgs, LinkedExceptionCase, PendingTreatmentRequest, StaffRole, TransitionArgs, TreatmentApprovalArgs, UnavailabilityPreview } from '../src/data/types';

const appointmentId = 'aaaaaaaa-1111-4000-8000-000000000001';
const date = '2026-03-08T17:00:00Z';
const detailUrl = '/#/appointments/' + appointmentId;
const followUpId = 'aaaaaaaa-1111-4000-8000-000000000002';
const followUpSlot = '2026-03-09T14:30:00Z';
const laterFollowUpSlot = '2026-03-09T15:30:00Z';
const agreementLabel = 'The patient agreed to the selected service and appointment time.';
const ar = (key: keyof typeof arabicMessages) => translate('ar', key);
const overdueStart = '2026-03-07T14:00:00Z';
const directoryPatient = { id: 'ba000000-0000-4000-8000-000000000001', name: 'Synthetic Directory Patient' };
const sameNamePatient = { ...directoryPatient, id: 'ba000000-0000-4000-8000-000000000002' };
const treatmentRequestId = 'aaaaaaaa-2222-4000-8000-000000000001';
const alternativeTreatmentSlot = '2026-03-23T14:30:00Z';
const accounts = {
  receptionist: '10000000-0000-4000-8000-000000000001',
  doctor: '10000000-0000-4000-8000-000000000002',
  inactive: '10000000-0000-4000-8000-000000000003',
  unassigned: '10000000-0000-4000-8000-000000000004',
};
type Account = keyof typeof accounts;

function token(account: Account) {
  const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: accounts[account], role: 'authenticated', exp: 2100000000,
  })).toString('base64url');
  return [header, payload, 'synthetic'].join('.');
}

async function simulateApi(page: Page, initial: AppointmentStatus = 'confirmed', english = true) {
  if (english) {
    await page.addInitScript(key => { localStorage.setItem(key, 'en'); }, languagePreferenceKey);
  }
  const state = {
    status: initial as AppointmentStatus,
    patientName: 'Synthetic Patient',
    summary: initial === 'completed' ? 'Synthetic stored summary' : '',
    fault: null as 'timeout' | 'lost-response' | 'stale' | 'expired' | 'active-visit' | null,
    expired: false,
    mutations: [] as TransitionArgs[],
    visitReads: [] as Account[],
    summaryRevision: 0,
    corrections: [] as unknown[],
    lostCorrection: false,
    lostClosure: false,
    phone: '',
    lostPhone: false,
    phoneChanges: [] as unknown[],
    closures: [] as unknown[],
    closureStale: false,
    impact: {token:'synthetic-impact',requests:[],appointments:[]} as UnavailabilityPreview,
    exceptionCases: [] as LinkedExceptionCase[],
    scheduleQueries: [] as URLSearchParams[],
    overdueQueries: [] as URLSearchParams[],
    examStart: '2026-03-08T14:00:00Z',
    delaySettings: undefined as (() => Promise<void>) | undefined,
    delaySchedule: undefined as ((bounds: string[]) => Promise<void>) | undefined,
    patientQueries: [] as URLSearchParams[],
    historyQueries: [] as URLSearchParams[],
    patientMatches: [directoryPatient, sameNamePatient],
    delayPatientSearch: undefined as ((query: string | null) => Promise<void>) | undefined,
    delayPatientHistory: undefined as ((patient: string | null) => Promise<void>) | undefined,
    failHistory: false,
    historyRows: [
      { id: followUpId, starts_at: followUpSlot, status: 'confirmed', service: { name: 'Synthetic treatment' } },
      { id: appointmentId, starts_at: overdueStart, status: 'completed', service: { name: 'Synthetic examination' } },
    ],
    followUps: [] as FollowUpArgs[],
    followUpFault: null as 'lost-response' | 'slot' | null,
    followUpCommitted: false,
    treatmentRequests: [] as PendingTreatmentRequest[],
    treatmentDecisions: [] as { args: TreatmentApprovalArgs; alternative: boolean; agreed?: boolean }[],
    treatmentRejections: [] as unknown[],
    treatmentFault: null as 'lost-response' | 'slot' | 'invalid-phone' | null,
  };
  await page.clock.setFixedTime(new Date(date));
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === 'http://127.0.0.1:4179') return route.continue();
    if (url.origin !== 'http://127.0.0.1:54321') return route.abort();

    const origin = { 'Access-Control-Allow-Origin': 'http://127.0.0.1:4179' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      ...origin,
      'Access-Control-Allow-Headers': request.headers()['access-control-request-headers'] ?? '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    } });
    const reply = (json: unknown, status = 200) => route.fulfill({ json, status, headers: origin });
    const users = Object.keys(accounts) as Account[];
    const account = users.find((item) => request.headers().authorization === 'Bearer ' + token(item));
    const user = (who: Account) => ({
      id: accounts[who], email: who + '@example.invalid', aud: 'authenticated', role: 'authenticated',
      app_metadata: {}, user_metadata: { role: 'doctor' }, created_at: date,
    });

    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const body = request.postDataJSON();
      const who = users.find((item) => body.email === item + '@example.invalid');
      if (!who || body.password !== 'synthetic-password') {
        return reply({ code: 'invalid_credentials', message: 'Invalid credentials' }, 400);
      }
      state.expired = false;
      return reply({
        user: user(who), access_token: token(who), refresh_token: 'synthetic-' + who,
        expires_in: 3600, expires_at: 2100000000, token_type: 'bearer',
      });
    }
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: origin });
    if (!account || state.expired) return reply({ code: 'bad_jwt', message: 'Invalid session' }, 401);
    if (url.pathname === '/auth/v1/user') return reply(user(account));
    if (url.pathname === '/rest/v1/clinic_staff') {
      return reply(account === 'doctor' || account === 'receptionist'
        ? [{ user_id: accounts[account], role: account, active: true }] : []);
    }
    if (url.pathname === '/rest/v1/clinic_settings') {
      await state.delaySettings?.();
      return reply([{ timezone: 'America/New_York' }]);
    }
    if (url.pathname === '/rest/v1/clinic_patients') {
      if (url.searchParams.get('select') === 'id,name') {
        expect(['doctor', 'receptionist']).toContain(account);
        state.patientQueries.push(url.searchParams);
        const filter = url.searchParams.get('name');
        await state.delayPatientSearch?.(filter);
        return reply(state.patientMatches.filter((patient) => filter
          ? patient.name.toLowerCase().includes(filter.slice(7, -1).toLowerCase())
          : url.searchParams.get('id') === 'eq.' + patient.id).slice(0, Number(url.searchParams.get('limit'))));
      }
      expect(account).toBe('receptionist');
      return reply([{ contact_phone: state.phone || null }]);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_correct_patient_phone') {
      expect(account).toBe('receptionist');
      const args = request.postDataJSON();
      state.phoneChanges.push(args);
      state.phone = args.p_phone;
      if (state.lostPhone) { state.lostPhone = false; return route.abort(); }
      return reply('synthetic-patient');
    }
    if (url.pathname === '/rest/v1/clinic_appointments') {
      if (url.searchParams.has('patient_id')) {
        expect(['doctor', 'receptionist']).toContain(account);
        state.historyQueries.push(url.searchParams);
        const patient = url.searchParams.get('patient_id');
        await state.delayPatientHistory?.(patient);
        if (state.failHistory) return reply({ message: 'Synthetic query failure' }, 500);
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        return reply(patient === 'eq.' + directoryPatient.id ? state.historyRows.slice(offset, offset + limit) : []);
      }
      const bounds = url.searchParams.getAll('starts_at');
      const overdue = url.searchParams.get('status') === 'eq.confirmed';
      if (overdue) {
        expect(account).toBe('receptionist');
        state.overdueQueries.push(url.searchParams);
      } else if (bounds.length) {
        state.scheduleQueries.push(url.searchParams);
        await state.delaySchedule?.(bounds);
      }
      if (url.searchParams.get('id') === 'eq.' + followUpId) return reply(state.followUpCommitted ? [{
        id: followUpId, patient_id: 'synthetic-patient', service_id: 'synthetic-treatment', status: 'confirmed',
        patient: { id: 'synthetic-patient', name: state.patientName },
        service: { id: 'synthetic-treatment', name: 'Agreed treatment', kind: 'treatment' },
        starts_at: followUpSlot, ends_at: '2026-03-09T15:30:00Z',
      }] : []);
      if (overdue && state.status !== 'confirmed') return reply([]);
      if (bounds.some((bound) => bound.startsWith('gte.') && Date.parse(state.examStart) < Date.parse(bound.slice(4))
          || bound.startsWith('lt.') && Date.parse(state.examStart) >= Date.parse(bound.slice(3)))) return reply([]);
      return reply([{
        id: appointmentId, patient_id: 'synthetic-patient', service_id: 'synthetic-exam', status: state.status,
        patient: { id: 'synthetic-patient', name: state.patientName },
        service: { id: 'synthetic-exam', name: 'Examination', kind: 'examination' },
        starts_at: state.examStart, ends_at: new Date(Date.parse(state.examStart) + 30 * 60_000).toISOString(),
      }]);
    }
    if (url.pathname === '/rest/v1/clinic_visit_records') {
      state.visitReads.push(account);
      return reply((account === 'doctor' || account === 'receptionist') && state.status === 'completed'
        ? [{ appointment_id: appointmentId, doctor_id: accounts.doctor, medical_summary: state.summary, completed_at: date, revision: state.summaryRevision }]
        : []);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_correct_visit_summary') {
      expect(account).toBe('doctor');
      const args = request.postDataJSON();
      if (state.corrections.length) expect(args).toEqual(state.corrections[0]);
      else {
        expect(args.p_expected_revision).toBe(state.summaryRevision);
        state.summaryRevision++;
        state.summary = args.p_summary;
      }
      state.corrections.push(args);
      if (state.lostCorrection) {
        state.lostCorrection = false;
        return route.abort();
      }
      return reply(appointmentId);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_exception_cases_v2') {
      expect(account).toBe('receptionist');
      return reply(state.exceptionCases);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_active_unavailability') {
      expect(account).toBe('receptionist');
      return reply([]);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_preview_unavailability') {
      expect(account).toBe('receptionist');
      return reply(state.impact);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_apply_unavailability') {
      expect(account).toBe('receptionist');
      const args = request.postDataJSON();
      expect(args.p_token).toBe('synthetic-impact');
      state.closures.push(args);
      if (state.closureStale) return reply({code:'22023',message:'unavailability_preview_stale'},400);
      if (state.lostClosure) {
        state.lostClosure = false;
        return route.abort();
      }
      return reply('synthetic-block');
    }
    if (url.pathname === '/rest/v1/clinic_services') {
      expect(url.searchParams.get('active')).toBe('eq.true');
      return reply([{ id: 'synthetic-treatment', name: 'Agreed treatment', duration_minutes: 60 },
        { id: 'synthetic-other', name: 'Other treatment', duration_minutes: 30 }]);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_available_slots') {
      const args = request.postDataJSON();
      return reply(args.p_day === '2026-03-09' ? [followUpSlot, laterFollowUpSlot] : []);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_book_follow_up') {
      expect(account).toBe('receptionist');
      state.followUps.push(request.postDataJSON() as FollowUpArgs);
      const fault = state.followUpFault;
      state.followUpFault = null;
      if (fault === 'slot') return reply({ code: '23P01', message: 'slot_unavailable' }, 400);
      state.followUpCommitted = true;
      if (fault === 'lost-response') return route.abort();
      return reply(followUpId);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_pending_treatment_requests') {
      expect(account).toBe('receptionist');
      return reply(state.treatmentRequests);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_reject_treatment') {
      expect(account).toBe('receptionist');
      state.treatmentRejections.push(request.postDataJSON());
      state.treatmentRequests = [];
      if (state.treatmentFault === 'lost-response') {
        state.treatmentFault = null;
        return route.abort();
      }
      return reply(treatmentRequestId);
    }
    if (url.pathname === '/rest/v1/rpc/clinic_treatment_alternative_slots') {
      expect(account).toBe('receptionist');
      const args = request.postDataJSON();
      expect(args.p_treatment_request_id).toBe(treatmentRequestId);
      return reply(args.p_day === '2026-03-23' ? [alternativeTreatmentSlot] : []);
    }
    if (['/rest/v1/rpc/clinic_approve_treatment','/rest/v1/rpc/clinic_approve_treatment_alternative'].includes(url.pathname)) {
      expect(account).toBe('receptionist');
      const { p_patient_agreed: agreed, ...args } = request.postDataJSON();
      state.treatmentDecisions.push({ args, alternative: url.pathname.endsWith('_alternative'), agreed });
      const fault = state.treatmentFault;
      state.treatmentFault = null;
      if (fault === 'slot') return reply({code:'23P01',message:'slot_unavailable'},400);
      if (fault === 'invalid-phone') return reply({code:'22023',message:'invalid_contact_phone'},400);
      state.treatmentRequests = [];
      if (fault === 'lost-response') return route.abort();
      return reply(followUpId);
    }
    if (['/rest/v1/rpc/clinic_transition_appointment','/rest/v1/rpc/clinic_record_appointment_exception'].includes(url.pathname)) {
      const args = request.postDataJSON() as TransitionArgs;
      state.mutations.push(args);
      const fault = state.fault;
      state.fault = null;
      if (fault === 'timeout') return route.abort();
      if (fault === 'expired') {
        state.expired = true;
        return reply({ code: 'PGRST301', message: 'JWT expired' }, 401);
      }
      if (fault === 'stale') {
        state.status = 'checked_in';
        return reply({ code: '22023', message: 'invalid_appointment_transition' }, 400);
      }
      if (fault === 'active-visit') {
        return reply({ code: '22023', message: 'another_visit_in_progress' }, 400);
      }
      state.status = args.p_status;
      if (args.p_status === 'completed') state.summary = args.p_medical_summary;
      if (fault === 'lost-response') return route.abort();
      return reply(appointmentId);
    }
    return reply({ message: 'Unexpected synthetic endpoint' }, 404);
  });
  return state;
}

async function signIn(page: Page, account: Account) {
  await page.getByLabel('Email').fill(account + '@example.invalid');
  await page.getByLabel('Password').fill('synthetic-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function signInArabic(page: Page, account: Account) {
  await page.getByLabel(ar('Email'), { exact: true }).fill(account + '@example.invalid');
  await page.getByLabel(ar('Password'), { exact: true }).fill('synthetic-password');
  await page.getByRole('button', { name: ar('Sign in'), exact: true }).click();
}

async function openPatient(page: Page, role: StaffRole) {
  await page.goto('/');
  await signIn(page, role);
  await page.getByRole('region', { name: 'Clinic schedule' }).getByRole('link', { name: 'Synthetic Patient' }).click();
  return page.getByRole('region', { name: 'Appointment details' });
}

async function pickFollowUp(page: Page) {
  const detail = await openPatient(page, 'receptionist');
  await detail.getByRole('button', { name: 'Book follow-up' }).click();
  await detail.getByLabel('Service').selectOption('synthetic-treatment');
  await detail.getByLabel('Date in America/New_York').fill('2026-03-09');
  await detail.getByLabel('Available time').selectOption(followUpSlot);
  return detail;
}

async function openTreatmentQueue(page: Page, contactPhone: string | null = null) {
  const api = await simulateApi(page);
  api.treatmentRequests = [{
    id: treatmentRequestId, patient_name: 'Synthetic Treatment Patient', contact_phone: contactPhone,
    service_name: 'Synthetic cleaning', duration_minutes: 30, requested_start: followUpSlot,
    created_at: date, status: 'pending_approval', hold_expires_at: '2026-03-08T17:10:00Z', hold_active: false,
  }];
  await page.goto('/');
  await signIn(page, 'receptionist');
  const queue = page.getByRole('region', { name: 'Pending treatment requests' });
  await queue.getByRole('button', { name: 'Synthetic Treatment Patient' }).click();
  return { api, queue };
}

test('reception can confirm the expired original slot and retry a lost reply with the same approval', async ({ page }) => {
  const { api, queue } = await openTreatmentQueue(page, '+1 202 555 0142');
  await expect(queue.getByRole('cell', { name: /Expired at/ })).toBeVisible();
  await expect(queue.getByText('Contact phone +1 202 555 0142')).toBeVisible();
  api.treatmentFault = 'lost-response';
  await queue.getByRole('button', { name: 'Confirm original appointment' }).click();
  await queue.getByRole('button', { name: 'Refresh requests' }).click();
  await expect(queue.getByText('No pending treatment requests.')).toBeVisible();
  await queue.getByRole('button', { name: 'Retry same treatment approval' }).click();
  await expect(queue.getByText('Treatment appointment confirmed.')).toBeVisible();
  expect(api.treatmentDecisions).toHaveLength(2);
  expect(api.treatmentDecisions[0].args.p_starts_at).toBe(followUpSlot);
  expect(api.treatmentDecisions[1]).toEqual(api.treatmentDecisions[0]);
});

test('an alternative in a later week requires phone agreement and a slot conflict leaves the request pending', async ({ page }) => {
  const { api, queue } = await openTreatmentQueue(page, '+1 202 555 0142');
  await expect(queue.getByText(/Keep the request pending if the patient cannot be reached/)).toBeVisible();
  await queue.getByRole('button', { name: 'Choose alternative appointment' }).click();
  await queue.getByLabel('Alternative date in America/New_York').fill('2026-03-23');
  await queue.getByLabel('Alternative time', { exact: true }).selectOption(alternativeTreatmentSlot);
  const confirm = queue.getByRole('button', { name: 'Confirm agreed alternative' });
  await expect(confirm).toBeDisabled();
  expect(api.treatmentDecisions).toHaveLength(0);
  await queue.getByRole('checkbox', { name: /patient agreed/ }).check();
  api.treatmentFault = 'slot';
  await confirm.click();
  await expect(queue.getByText(/time or service is no longer available/)).toBeVisible();
  await expect(queue.getByRole('cell', { name: 'Pending approval' })).toBeVisible();
  expect(api.treatmentDecisions[0]).toMatchObject({ alternative:true, agreed:true,
    args:{p_treatment_request_id:treatmentRequestId,p_starts_at:alternativeTreatmentSlot} });
});

test('a missing contact leaves the request pending and disables alternative approval', async ({ page }) => {
  const { api, queue } = await openTreatmentQueue(page);
  await expect(queue.getByText('No authorized contact phone is recorded.')).toBeVisible();
  await expect(queue.getByRole('button', { name: 'Choose alternative appointment' })).toBeDisabled();
  await expect(queue.getByRole('cell', { name: 'Pending approval' })).toBeVisible();
  expect(api.treatmentDecisions).toEqual([]);
});

test('a receptionist rejection requires an internal reason and replays the exact decision after a lost reply', async ({ page }) => {
  const {api, queue} = await openTreatmentQueue(page);
  const reject = queue.getByRole('button',{name:'Reject treatment request'});
  await reject.click();
  expect(api.treatmentRejections).toHaveLength(0);
  await queue.getByLabel('Internal rejection reason').fill('Synthetic reason for staff');
  api.treatmentFault = 'lost-response';
  await reject.click();
  await queue.getByRole('button',{name:'Retry same rejection'}).click();
  await expect(queue.getByText('Treatment request rejected.')).toBeVisible();
  expect(api.treatmentRejections).toHaveLength(2);
  expect(api.treatmentRejections[0]).toMatchObject({
    p_treatment_request_id:treatmentRequestId,p_reason:'Synthetic reason for staff',
  });
  expect(api.treatmentRejections[1]).toEqual(api.treatmentRejections[0]);
});

test('doctors have no treatment decision queue', async ({ page }) => {
  await simulateApi(page);
  await page.goto('/');
  await signIn(page, 'doctor');
  await expect(page.getByRole('heading', { name: 'Today’s appointments' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Pending treatment requests' })).toHaveCount(0);
});

test('reception confirms an agreed follow-up and retries a lost committed response exactly', async ({ page }) => {
  const api = await simulateApi(page, 'completed');
  const detail = await pickFollowUp(page);
  await detail.getByRole('checkbox', { name: agreementLabel }).check();
  api.followUpFault = 'lost-response';
  await detail.getByRole('button', { name: 'Confirm follow-up' }).click();
  await expect(page.getByText('The booking result could not be confirmed.')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Confirm follow-up' })).toBeDisabled();
  await page.getByRole('link', { name: 'Close appointment details' }).click();
  await page.getByRole('button', { name: 'Retry same follow-up request' }).click();
  await page.getByRole('link', { name: 'Open follow-up appointment' }).click();
  await expect(page.getByRole('region', { name: 'Appointment details' }).getByText('Agreed treatment')).toBeVisible();
  expect(api.followUps).toHaveLength(2);
  expect(api.followUps[0]).toEqual({
    p_request_id: expect.stringMatching(/^[\da-f-]{36}$/i), p_source_appointment_id: appointmentId,
    p_service_id: 'synthetic-treatment', p_starts_at: followUpSlot,
  });
  expect(api.followUps[1]).toEqual(api.followUps[0]);
  expect(api.visitReads).toContain('receptionist');
});

test('a contested follow-up refreshes slots and does not reuse its request key', async ({ page }) => {
  const api = await simulateApi(page, 'completed');
  const detail = await pickFollowUp(page);
  await detail.getByRole('checkbox', { name: agreementLabel }).check();
  api.followUpFault = 'slot';
  await detail.getByRole('button', { name: 'Confirm follow-up' }).click();
  await expect(page.getByText('That time is no longer available. Choose another slot.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry same follow-up request' })).toHaveCount(0);
  await detail.getByLabel('Available time').selectOption(followUpSlot);
  const agreement = detail.getByRole('checkbox', { name: agreementLabel });
  await expect(agreement).not.toBeChecked();
  await expect(detail.getByRole('button', { name: 'Confirm follow-up' })).toBeDisabled();
  await agreement.check();
  await detail.getByRole('button', { name: 'Confirm follow-up' }).click();
  await expect(page.getByText('Follow-up confirmed.')).toBeVisible();
  expect(api.followUps).toHaveLength(2);
  expect(api.followUps[0].p_request_id).not.toEqual(api.followUps[1].p_request_id);
});

test('follow-up agreement gates form submission and resets across selections and source', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await simulateApi(page, 'completed');
  const detail = await pickFollowUp(page);
  const agreement = detail.getByRole('checkbox', { name: agreementLabel });
  const confirm = detail.getByRole('button', { name: 'Confirm follow-up' });
  const time = detail.getByLabel('Available time');
  await expect(agreement).not.toBeChecked();
  expect(await agreement.evaluate(el => el.closest('label')?.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(confirm).toBeDisabled();
  await confirm.evaluate(button => (button as HTMLButtonElement).form?.requestSubmit());
  expect(api.followUps).toEqual([]);
  await agreement.focus();
  await page.keyboard.press('Space');
  await expect(agreement).toBeChecked();
  await expect(confirm).toBeEnabled();
  await time.selectOption(laterFollowUpSlot);
  await expect(agreement).not.toBeChecked();
  await agreement.check();
  await detail.getByLabel('Service', { exact: true }).selectOption('synthetic-other');
  await time.selectOption(followUpSlot);
  await expect(agreement).not.toBeChecked();
  await agreement.check();
  await detail.getByLabel('Date in America/New_York').fill('2026-03-10');
  await expect(detail.getByText('No appointments available on this date.')).toBeVisible();
  await detail.getByLabel('Date in America/New_York').fill('2026-03-09');
  await time.selectOption(followUpSlot);
  await expect(agreement).not.toBeChecked();
  await agreement.check();
  await page.evaluate(id => { location.hash = '#/appointments/' + id; }, 'aaaaaaaa-1111-4000-8000-000000000003');
  await expect(detail.getByRole('button', { name: 'Book follow-up' })).toBeVisible();
  expect(api.followUps).toEqual([]);
});

test('doctor cannot use receptionist follow-up controls from a completed appointment', async ({ page }) => {
  const api = await simulateApi(page, 'completed');
  const detail = await openPatient(page, 'doctor');
  await expect(detail.getByText('Synthetic stored summary')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Book follow-up' })).toHaveCount(0);
  expect(api.followUps).toEqual([]);
});

test('doctor can navigate to a future date, ignore a stale response and return to Today', async ({ page }) => {
  const api = await simulateApi(page);
  await page.goto('/');
  await signIn(page, 'doctor');
  const schedule = page.getByRole('region', { name: 'Clinic schedule' });
  const picker = page.getByLabel('Schedule date');
  await expect(schedule.getByRole('link', { name: 'Synthetic Patient' })).toBeVisible();
  await expect(picker).toHaveValue('2026-03-08');
  let releasePast!: () => void;
  const pastGate = new Promise<void>((resolve) => { releasePast = resolve; });
  api.delaySchedule = async (bounds) => {
    if (bounds[0]?.startsWith('gte.2026-03-07')) await pastGate;
  };
  api.examStart = followUpSlot;
  try {
    await picker.fill('2026-03-07');
    await expect.poll(() => api.scheduleQueries.some((query) =>
      query.getAll('starts_at').includes('gte.2026-03-07T05:00:00Z'))).toBe(true);
    await expect(schedule.getByRole('link', { name: 'Synthetic Patient' })).toHaveCount(0);
    await picker.fill('2026-03-09');
    await expect(schedule.getByRole('link', { name: 'Synthetic Patient' })).toBeVisible();
    expect(api.scheduleQueries.at(-1)?.getAll('starts_at')).toEqual(['gte.2026-03-09T04:00:00Z', 'lt.2026-03-10T04:00:00Z']);
  } finally {
    releasePast();
  }
  await schedule.getByRole('link', { name: 'Synthetic Patient' }).click();
  await expect(page.getByRole('region', { name: 'Appointment details' })).toContainText('Monday, March 9, 2026');
  await expect(page.getByRole('heading', { name: 'Overdue confirmed appointments' })).toHaveCount(0);
  expect(api.overdueQueries).toHaveLength(0);
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(picker).toHaveValue('2026-03-08');
  await expect(schedule.getByText('No appointments today.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Appointment details' })).toContainText('Monday, March 9, 2026');
});

for (const role of ['doctor', 'receptionist'] as const) {
  test(role + ' can search patients and read a summary only after opening a completed visit', async ({ page }) => {
    const api = await simulateApi(page, 'completed');
    api.examStart = overdueStart;
    await page.goto('/');
    await signIn(page, role);
    const lookup = page.getByRole('region', { name: 'Find a patient' });
    await lookup.getByLabel('Patient name or ID').fill('Directory');
    await lookup.getByRole('button', { name: 'Search', exact: true }).click();
    const matches = lookup.getByRole('list', { name: 'Patient matches' });
    await expect(matches.getByRole('button')).toHaveCount(2);
    expect(api.patientQueries[0]?.get('limit')).toBe('21');
    await matches.getByRole('button', { name: /00000001/ }).click();
    const history = lookup.getByRole('region', { name: /Appointment history/ });
    await expect(history.getByRole('row', { name: /Synthetic treatment Confirmed/ })).toBeVisible();
    await expect(history.getByRole('row', { name: /Synthetic examination Completed/ })).toBeVisible();
    expect(api.historyQueries[0]?.get('patient_id')).toBe('eq.' + directoryPatient.id);
    expect(api.historyQueries[0]?.get('select')).toBe('id,starts_at,status,service:clinic_services!clinic_appointments_service_id_fkey(name)');
    expect(api.visitReads).toEqual([]);
    await history.getByRole('row', { name: /Completed/ }).getByRole('link').click();
    const detail = page.getByRole('region', { name: 'Appointment details' });
    await expect(detail.getByRole('heading', { name: 'Appointment details' })).toBeFocused();
    await expect(detail.getByText('Synthetic stored summary')).toBeVisible();
    expect(api.visitReads).toEqual([role]);
    await expect(detail.getByRole('button', { name: 'Correct medical summary' })).toHaveCount(role === 'doctor' ? 1 : 0);
  });
}

test('patient lookup bounds requests, rejects wildcards and drops stale results', async ({ page }) => {
  const api = await simulateApi(page);
  await page.goto('/');
  await signIn(page, 'receptionist');
  const lookup = page.getByRole('region', { name: 'Find a patient' });
  const input = lookup.getByLabel('Patient name or ID');
  const search = lookup.getByRole('button', { name: 'Search', exact: true });
  await input.fill('%_*\\');
  await search.click();
  await expect(lookup.getByRole('alert')).toContainText('Enter at least two characters');
  expect(api.patientQueries).toHaveLength(0);
  let releaseSearch!: () => void;
  const pendingSearch = new Promise<void>((resolve) => { releaseSearch = resolve; });
  api.delayPatientSearch = async (query) => { if (query === 'ilike.%Directory%') await pendingSearch; };
  try {
    await input.fill('Directory');
    await search.click();
    await expect(lookup.getByText('Searching for patients…')).toBeVisible();
    await expect.poll(() => api.patientQueries.length).toBe(1);
    await input.fill('Unmatched');
    await search.click();
    await expect(lookup.getByText('No matching patients.')).toBeVisible();
  } finally {
    releaseSearch();
  }
  await input.fill('Directory');
  await search.click();
  let releaseHistory!: () => void;
  const pendingHistory = new Promise<void>((resolve) => { releaseHistory = resolve; });
  api.delayPatientHistory = async (patient) => {
    if (patient === 'eq.' + directoryPatient.id) await pendingHistory;
  };
  try {
    await lookup.getByRole('button', { name: /00000001/ }).click();
    await expect(lookup.getByText('Loading appointment history…')).toBeVisible();
    await expect.poll(() => api.historyQueries.length).toBe(1);
    await lookup.getByRole('button', { name: /00000002/ }).click();
    await expect(lookup.getByText('No appointments on this page.')).toBeVisible();
  } finally {
    releaseHistory();
  }
  await expect(lookup.getByText('No appointments on this page.')).toBeVisible();
  await input.fill(directoryPatient.id);
  api.failHistory = true;
  await search.click();
  await lookup.getByRole('button', { name: /00000001/ }).click();
  await expect(lookup.getByRole('alert')).toContainText('Appointment history could not be loaded.');
  expect(api.patientQueries.at(-1)?.get('id')).toBe('eq.' + directoryPatient.id);
  api.failHistory = false;
  api.historyRows = Array.from({ length: 21 }, (_, index) => ({
    id: 'ac000000-0000-4000-8000-' + index.toString().padStart(12, '0'),
    starts_at: followUpSlot, status: 'confirmed', service: { name: 'Synthetic history item ' + index },
  }));
  await lookup.getByRole('button', { name: 'Retry history' }).click();
  await lookup.getByRole('button', { name: 'Next page' }).click();
  await expect(lookup.getByText('Synthetic history item 20', { exact: true })).toBeVisible();
  await expect(lookup.getByText('Synthetic history item 0', { exact: true })).toHaveCount(0);
  expect(api.historyQueries.at(-1)?.get('offset')).toBe('20');
  expect(api.historyQueries.at(-1)?.get('limit')).toBe('21');
  expect(api.visitReads).toEqual([]);
});

test('reception finds a historical appointment, follows its direct link and resolves it from Overdue', async ({ page }) => {
  const api = await simulateApi(page);
  api.examStart = overdueStart;
  await page.goto(detailUrl);
  await signIn(page, 'receptionist');
  const overdue = page.getByRole('region', { name: 'Overdue confirmed appointments' });
  const detail = page.getByRole('region', { name: 'Appointment details' });
  await expect(detail).toContainText('Saturday, March 7, 2026');
  await expect(overdue.getByRole('link', { name: 'Synthetic Patient' })).toBeVisible();
  expect(api.overdueQueries[0].get('status')).toBe('eq.confirmed');
  expect(api.overdueQueries[0].get('starts_at')).toBe('lt.2026-03-08T17:00:00.000Z');
  await page.getByLabel('Schedule date').fill('2026-03-07');
  const schedule = page.getByRole('region', { name: 'Clinic schedule' });
  await expect(schedule.getByRole('link', { name: 'Synthetic Patient' })).toBeVisible();
  await detail.getByRole('link', { name: 'Close appointment details' }).click();
  await overdue.getByRole('link', { name: 'Synthetic Patient' }).click();
  await detail.getByRole('button', { name: 'Mark no show' }).click();
  await expect(overdue.getByText('No overdue confirmed appointments.')).toBeVisible();
  await expect(schedule.getByText('No show', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Schedule date')).toHaveValue('2026-03-07');
  expect(api.mutations.map(({ p_status }) => p_status)).toEqual(['no_show']);
});

test('reception schedule uses a DST-safe range and can check in', async ({ page }) => {
  const api = await simulateApi(page);
  const detail = await openPatient(page, 'receptionist');
  await expect(detail.getByText('10:00 – 10:30')).toBeVisible();
  const query = api.scheduleQueries[0];
  expect(query.getAll('starts_at')).toEqual(['gte.2026-03-08T05:00:00Z', 'lt.2026-03-09T04:00:00Z']);
  expect(query.get('select')).not.toMatch(/medical_summary|contact_phone/);
  expect(query.get('order')).toBe('starts_at.asc,id.asc');
  await expect(detail.getByRole('button', { name: 'Cancel appointment' })).toBeVisible();
  await expect(detail.getByText('The scheduled start has passed. Check-in is still allowed today.')).toBeVisible();
  await detail.getByRole('button', { name: 'Check in' }).click();
  await expect(detail.getByText('Checked in', { exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: /cancel|no.show/i })).toHaveCount(0);
  expect(api.mutations).toEqual([{
    p_request_id: expect.stringMatching(/^[a-f0-9-]{36}$/), p_appointment_id: appointmentId,
    p_status: 'checked_in', p_medical_summary: null,
  }]);
  expect(api.visitReads).toEqual([]);
});

test('check-in requires the Cairo day even within 60 minutes of a midnight appointment', async ({ page }) => {
  const api = await simulateApi(page);
  api.examStart = '2026-03-08T22:15:00Z';
  await page.clock.setFixedTime(new Date('2026-03-08T22:00:00Z'));
  const detail = await openPatient(page, 'receptionist');
  const checkIn = detail.getByRole('button', { name: 'Check in' });
  await expect(checkIn).toBeEnabled();
  await page.clock.setFixedTime(new Date('2026-03-08T21:59:59Z'));
  await page.reload();
  await expect(checkIn).toBeDisabled();
  await expect(detail.getByText('Check-in is only available on the appointment date in Cairo.')).toBeVisible();
  expect(api.mutations).toEqual([]);
});

test('check-in opens at exactly 60 minutes before the appointment', async ({ page }) => {
  const api = await simulateApi(page);
  await page.clock.setFixedTime(new Date('2026-03-08T12:59:59Z'));
  const detail = await openPatient(page, 'receptionist');
  const checkIn = detail.getByRole('button', { name: 'Check in' });
  await expect(checkIn).toBeDisabled();
  await expect(detail.getByText('Check-in opens 60 minutes before the appointment.')).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-03-08T13:00:00Z'));
  await page.reload();
  await expect(checkIn).toBeEnabled();
  expect(api.mutations).toEqual([]);
});

test('doctor sees how to resolve a parallel visit conflict', async ({ page }) => {
  const api = await simulateApi(page, 'checked_in');
  const detail = await openPatient(page, 'doctor');
  api.fault = 'active-visit';
  await detail.getByRole('button', { name: 'Start visit' }).click();
  await expect(page.getByText('A visit is already in progress. Complete it before starting another visit.')).toBeVisible();
  await expect(detail.getByText('Checked in', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry same request' })).toHaveCount(0);
});

test('reception records private cancellation reason and can mark no show after start', async ({ page }) => {
  const api = await simulateApi(page);
  const detail = await openPatient(page,'receptionist');
  await expect(detail.getByRole('button',{name:'Mark no show'})).toBeVisible();
  await detail.getByRole('button',{name:'Cancel appointment'}).click();
  expect(api.mutations).toHaveLength(0);
  await detail.getByLabel('Internal cancellation reason').fill('Synthetic cancellation reason');
  await detail.getByRole('button',{name:'Cancel appointment'}).click();
  await expect(detail.getByText('Cancelled',{exact:true})).toBeVisible();
  expect(api.mutations[0]).toMatchObject({p_status:'cancelled',p_reason:'Synthetic cancellation reason'});
});

test('reception can retry an uncertain phone correction with the same payload', async ({ page }) => {
  const api = await simulateApi(page);
  const detail = await openPatient(page,'receptionist');
  await detail.getByRole('button',{name:'Edit patient phone'}).click();
  await detail.getByLabel('Patient contact phone').fill('+12025550142');
  api.lostPhone = true;
  await detail.getByRole('button',{name:'Save phone'}).click();
  await detail.getByRole('button',{name:'Retry same phone correction'}).click();
  await expect(detail.getByText('Patient phone saved.')).toBeVisible();
  expect(api.phoneChanges).toHaveLength(2);
  expect(api.phoneChanges[1]).toEqual(api.phoneChanges[0]);
});

test('doctor starts and completes a visit with the original nonblank summary', async ({ page }) => {
  const api = await simulateApi(page, 'checked_in');
  const detail = await openPatient(page, 'doctor');
  await expect(page.getByRole('row', { name: /Synthetic Patient/ })).toHaveClass('arrival');
  await detail.getByRole('button', { name: 'Start visit' }).click();
  const summary = detail.getByRole('textbox', { name: 'Medical summary' });
  await expect(summary).toBeVisible();
  await summary.fill(' \t\n ');
  await detail.getByRole('button', { name: 'Complete visit' }).click();
  await expect(detail.getByRole('alert')).toHaveText('Enter a nonblank medical summary.');
  expect(api.mutations).toHaveLength(1);
  const raw = '  Synthetic summary.\n\tKeep formatting.  ';
  await summary.fill(raw);
  await detail.getByRole('button', { name: 'Complete visit' }).click();
  await expect(detail.getByRole('heading', { name: 'Medical summary' })).toBeVisible();
  expect(api.mutations.map((item) => item.p_status)).toEqual(['in_progress', 'completed']);
  expect(api.mutations[1]).toMatchObject({ p_medical_summary: raw });
  await expect(detail.getByText('Synthetic summary.', { exact: false })).toBeVisible();
  expect(api.visitReads).toEqual(['doctor']);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('Synthetic summary');
  expect(page.url()).not.toContain('Synthetic');
});

test('an unconfirmed failure keeps the draft and retries the same UUID and payload', async ({ page }) => {
  const api = await simulateApi(page, 'in_progress');
  const detail = await openPatient(page, 'doctor');
  const summary = detail.getByRole('textbox', { name: 'Medical summary' });
  const raw = '  Synthetic retry summary.  ';
  await summary.fill(raw);
  api.fault = 'timeout';
  await detail.getByRole('button', { name: 'Complete visit' }).click();
  const retry = page.getByRole('button', { name: 'Retry same request' });
  await expect(retry).toBeVisible();
  await expect(summary).toHaveValue(raw);
  await expect(detail.getByRole('button', { name: 'Complete visit' })).toBeDisabled();
  await retry.click();
  await expect(detail.getByRole('heading', { name: 'Medical summary' })).toBeVisible();
  expect(api.mutations).toHaveLength(2);
  expect(api.mutations[1]).toEqual(api.mutations[0]);
});

test('automatic detail refresh preserves doctor drafts and pending request IDs', async ({ page }) => {
  const api = await simulateApi(page, 'in_progress');
  const detail = await openPatient(page, 'doctor');
  const draft = detail.getByRole('textbox', { name: 'Medical summary' });
  await draft.fill('Unsent synthetic summary');
  await draft.focus();
  api.patientName = 'Updated synthetic patient';
  await expect(detail.getByRole('heading', { name: api.patientName })).toBeVisible({ timeout: 5000 });
  await expect(draft).toHaveValue('Unsent synthetic summary');
  await expect(draft).toBeFocused();
  expect(api.mutations).toEqual([]);
  expect(api.visitReads).toEqual([]);
  api.fault = 'timeout';
  await detail.getByRole('button', { name: 'Complete visit', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Retry same request' });
  await expect(retry).toBeVisible();
  api.patientName = 'Second synthetic patient update';
  await expect(detail.getByRole('heading', { name: api.patientName })).toBeVisible({ timeout: 5000 });
  await expect(draft).toHaveValue('Unsent synthetic summary');
  expect(api.mutations).toHaveLength(1);
  await retry.click();
  await expect(detail.getByText('Unsent synthetic summary', { exact: true })).toBeVisible();
  expect(api.mutations).toHaveLength(2);
  expect(api.mutations[1]).toEqual(api.mutations[0]);
});

test('automatic schedule reads wait for a slow read and recover after it finishes', async ({ page }) => {
  await page.clock.install({ time: new Date(date) });
  const api = await simulateApi(page);
  await page.goto('/');
  await signIn(page, 'doctor');
  await expect(page.getByRole('link', { name: 'Synthetic Patient' })).toBeVisible();
  let releaseRead!: () => void;
  const slowRead = new Promise<void>((resolve) => { releaseRead = resolve; });
  api.delaySchedule = () => slowRead;
  try {
    await page.clock.fastForward(3100);
    await expect.poll(() => api.scheduleQueries.length).toBe(2);
    await page.clock.fastForward(3500);
    expect(api.scheduleQueries).toHaveLength(2);
  } finally {
    api.delaySchedule = undefined;
    releaseRead();
  }
  api.status = 'cancelled';
  await expect(page.getByRole('row', { name: /Synthetic Patient/ }).getByText('Cancelled')).toBeVisible();
  expect(api.mutations).toEqual([]);
});

test('automatic schedule reads pause while hidden and reconcile on visibility change', async ({ page }) => {
  await page.clock.install({ time: new Date(date) });
  const api = await simulateApi(page);
  await page.goto('/');
  await signIn(page, 'doctor');
  await expect(page.getByRole('link', { name: 'Synthetic Patient' })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const requests = api.scheduleQueries.length;
  api.status = 'cancelled';
  await page.clock.fastForward(7000);
  expect(api.scheduleQueries).toHaveLength(requests);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('row', { name: /Synthetic Patient/ }).getByText('Cancelled')).toBeVisible();
  expect(api.scheduleQueries).toHaveLength(requests + 1);
});

for (const role of ['doctor', 'receptionist'] as const) {
  for (const english of [true, false]) {
    test(`mobile workspace tabs stay reachable while loading for ${role} in ${english ? 'English' : 'Arabic'}`, async ({ page }) => {
      const api = await simulateApi(page, 'confirmed', english);
      await page.setViewportSize({ width: 390, height: 844 });
      let releaseSettings!: () => void;
      const settings = new Promise<void>((resolve) => { releaseSettings = resolve; });
      api.delaySettings = () => settings;
      const label = (key: keyof typeof arabicMessages) => english ? key : ar(key);
      try {
        await page.goto('/');
        await (english ? signIn : signInArabic)(page, role);
        const nav = page.getByRole('navigation', { name: label('Staff workspace') });
        const tabs = [
          ['Schedule', 'Clinic schedule'], ['Patients', 'Find a patient'],
          ...(role === 'receptionist' ? [
            ['Overdue', 'Overdue confirmed appointments'],
            ['Treatment requests', 'Pending treatment requests'], ['Exceptions', 'Exceptions'],
          ] as const : []),
        ] as const;
        await expect(nav.getByRole('button')).toHaveCount(tabs.length);
        for (const [tab, title] of [...tabs].reverse()) {
          const button = nav.getByRole('button', { name: label(tab), exact: true });
          await button.focus();
          await page.keyboard.press('Enter');
          const heading = page.getByRole('heading', { name: label(title), exact: true });
          await expect(heading).toBeFocused();
          await expect(button).toHaveAttribute('aria-current', 'location');
          const top = await nav.evaluate((node) => node.getBoundingClientRect().top);
          expect(top).toBeGreaterThanOrEqual(0);
        }
        expect(api.scheduleQueries).toEqual([]);
      } finally {
        releaseSettings();
      }
      await expect(page.getByRole('region', { name: label('Clinic schedule') })).toHaveAttribute('aria-busy', 'false');
      const last = role === 'receptionist' ? 'Exceptions' : 'Patients';
      const target = role === 'receptionist' ? 'Exceptions' : 'Find a patient';
      const nav = page.getByRole('navigation', { name: label('Staff workspace') });
      await nav.getByRole('button', { name: label(last), exact: true }).click();
      await expect(page.getByRole('heading', { name: label(target), exact: true })).toBeFocused();
      await expect(nav).toBeInViewport();
      await nav.getByRole('button', { name: label('Schedule'), exact: true }).click();
      await expect(page.getByRole('heading', { name: label('Clinic schedule') })).toBeFocused();
    });
  }
}

test('a lost committed response reconciles through a read without resending', async ({ page }) => {
  const api = await simulateApi(page);
  const detail = await openPatient(page, 'receptionist');
  api.fault = 'lost-response';
  await detail.getByRole('button', { name: 'Check in' }).click();
  await expect(detail.getByText('Checked in', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry same request' })).toHaveCount(0);
  expect(api.mutations).toHaveLength(1);
});

test('a stale transition refreshes committed status and does not retry', async ({ page }) => {
  const api = await simulateApi(page);
  const detail = await openPatient(page, 'receptionist');
  api.fault = 'stale';
  await detail.getByRole('button', { name: 'Check in' }).click();
  await expect(page.getByText(/request conflicts/)).toBeVisible();
  await expect(detail.getByText('Checked in', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry same request' })).toHaveCount(0);
});

for (const account of ['inactive', 'unassigned'] as const) {
  test('a signed-out direct link and ' + account + ' account cannot open appointment data', async ({ page }) => {
    const api = await simulateApi(page);
    await page.goto(detailUrl);
    await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
    await signIn(page, account);
    await expect(page.getByRole('heading', { name: 'Staff access required' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Appointment details' })).toHaveCount(0);
    expect(api.scheduleQueries).toEqual([]);
    expect(api.visitReads).toEqual([]);
  });
}

test('logout clears the summary until an authorized receptionist starts a new session', async ({ page }) => {
  const api = await simulateApi(page, 'completed');
  await page.goto(detailUrl);
  await signIn(page, 'doctor');
  await expect(page.getByText('Synthetic stored summary')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Synthetic stored summary')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
  await expect(page.getByText('Synthetic stored summary')).toHaveCount(0);
  await signIn(page, 'receptionist');
  await expect(page.getByText('Synthetic Patient').last()).toBeVisible();
  await expect(page.getByText('Synthetic stored summary')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Correct medical summary' })).toHaveCount(0);
  expect(api.visitReads).toEqual(['doctor', 'doctor', 'receptionist']);
});

test('doctor retries an uncertain correction with the same revision, payload and request ID', async ({ page }) => {
  const api = await simulateApi(page, 'completed');
  const detail = await openPatient(page, 'doctor');
  await detail.getByRole('button', { name: 'Correct medical summary' }).click();
  await detail.getByLabel('Corrected summary').fill('Synthetic revised summary');
  api.lostCorrection = true;
  await detail.getByRole('button', { name: 'Save correction' }).click();
  await expect(detail.getByLabel('Corrected summary')).toHaveValue('Synthetic revised summary');
  await detail.getByRole('button', { name: 'Retry same correction' }).click();
  await expect(detail.getByText('Synthetic revised summary', { exact: true })).toBeVisible();
  expect(api.corrections).toHaveLength(2);
  expect(api.corrections[1]).toEqual(api.corrections[0]);
});

test('reception previews unavailability inside Exceptions and retries the exact closure', async ({ page }) => {
  const api = await simulateApi(page);
  await page.goto('/');
  await signIn(page, 'receptionist');
  const section = page.getByRole('region', {name: 'Exceptions'});
  await section.getByLabel('Starts', {exact:true}).fill('2026-03-10T09:00');
  await section.getByLabel('Ends', {exact:true}).fill('2026-03-10T12:00');
  await section.getByRole('button', {name:'Preview impact'}).click();
  const impact = section.locator('#unavailability-impact');
  await expect(impact.getByText('Confirmed appointments to cancel: 0')).toBeVisible();
  await expect(impact.getByText('Checked-in and in-progress visits that stay protected: 0')).toBeVisible();
  await expect(impact.getByText(/^Holds to release: 0/)).toBeVisible();
  await section.getByLabel('Internal reason').fill('Synthetic reason');
  api.lostClosure = true;
  await section.getByRole('button', {name:'Confirm unavailability and block bookings'}).click();
  await section.getByRole('button', {name:'Retry same action'}).click();
  await expect(section.getByText('Unavailability saved. Review affected patients.')).toBeVisible();
  expect(api.closures).toHaveLength(2);
  expect(api.closures[1]).toEqual(api.closures[0]);
});

test('unavailability preview separates protected visits and closures and clears a stale confirmation', async ({ page }) => {
  const api = await simulateApi(page);
  const protectedVisit = {id:followUpId,start:followUpSlot,name:'Protected fixture',phone:null,status:'checked_in' as const};
  api.impact.appointments = [protectedVisit];
  await page.goto('/');
  await signIn(page,'receptionist');
  const section = page.getByRole('region',{name:'Exceptions'});
  const impact = section.locator('#unavailability-impact');
  await section.getByLabel('Starts',{exact:true}).fill('2026-03-10T09:00');
  await section.getByLabel('Ends',{exact:true}).fill('2026-03-10T12:00');
  await section.getByRole('button',{name:'Preview impact'}).click();
  await expect(impact.getByText('Confirmed appointments to cancel: 0')).toBeVisible();
  await expect(impact.getByText('Checked-in and in-progress visits that stay protected: 1')).toBeVisible();
  api.impact.appointments.push({ ...protectedVisit,id:appointmentId,status:'confirmed' });
  api.impact.requests.push({ id:treatmentRequestId,start:followUpSlot,name:'Held fixture',phone:null});
  await section.getByRole('button',{name:'Preview impact'}).click();
  await expect(impact.getByText('Confirmed appointments to cancel: 1')).toBeVisible();
  await expect(impact.getByText(/^Holds to release: 1/)).toBeVisible();
  await expect(impact.getByText('New bookings will be blocked during this period.')).toBeVisible();
  await expect(impact.getByText('Reopening restores availability. Cancelled appointments stay cancelled.')).toBeVisible();
  const confirm = section.getByRole('button',{name:'Confirm unavailability and block bookings'});
  await expect(confirm).toHaveAccessibleDescription(/New bookings will be blocked/);
  await section.getByLabel('Internal reason').fill('Synthetic reason');
  api.closureStale = true;
  await confirm.click();
  await expect(section.getByText('The schedule changed. Review a fresh preview.')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(api.closures).toHaveLength(1);
});

test('manual follow-up links the appointment ID only when a notice has an appointment', async ({page}) => {
  const api = await simulateApi(page);
  api.exceptionCases = [
    {kind:'notification',id:treatmentRequestId,name:'Appointment notice',phone:null,service:'Exam',starts_at:date,status:'failed',reason:'appointment_cancelled',appointment_id:appointmentId},
    {kind:'notification',id:followUpId,name:'Request notice',phone:null,service:'Treatment',starts_at:null,status:'uncertain',reason:'treatment_expired',appointment_id:null},
  ];
  await page.goto('/');
  await signIn(page,'receptionist');
  const section = page.getByRole('region',{name:'Exceptions'});
  const link = section.getByRole('link',{name:'Appointment notice'});
  await expect(link).toHaveAttribute('href',detailUrl.slice(1));
  await expect(section.getByText('Request notice',{exact:false})).toBeVisible();
  await expect(section.getByRole('link',{name:'Request notice'})).toHaveCount(0);
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region',{name:'Appointment details'}).getByText('Synthetic Patient')).toBeVisible();
});

test('request deadline uses 24 elapsed hours and is independent of the slot hold', async ({page}) => {
  const api = await simulateApi(page);
  const row: PendingTreatmentRequest = {
    id:treatmentRequestId,patient_name:'Deadline fixture',contact_phone:null,service_name:'Synthetic cleaning',duration_minutes:30,
    requested_start:followUpSlot,created_at:'2026-03-07T17:01:00Z',status:'pending_approval',hold_expires_at:'2026-03-08T17:10:00Z',hold_active:true,
  };
  api.treatmentRequests = [row];
  await page.goto('/');
  await signIn(page,'receptionist');
  const queue = page.getByRole('region',{name:'Pending treatment requests'});
  const deadline = queue.locator('time');
  await expect(deadline).toHaveAttribute('datetime','2026-03-08T17:01:00.000Z');
  await expect(deadline).toContainText('1:01:00 PM');
  await expect(queue.getByText('Active until')).toBeVisible();
  await expect(queue.getByText('Elapsed',{exact:true})).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2026-03-08T17:01:00Z'));
  api.treatmentRequests = [{...row,hold_active:false}];
  await queue.getByRole('button',{name:'Refresh requests'}).click();
  await expect(queue.getByText('Expired at')).toBeVisible();
  await expect(queue.getByText('Elapsed',{exact:true})).toBeVisible();
  await expect(queue.getByText('Pending approval',{exact:true})).toBeVisible();
});

test('an expired session clears the draft and never replays under another account', async ({ page }) => {
  const api = await simulateApi(page, 'in_progress');
  const detail = await openPatient(page, 'doctor');
  await detail.getByRole('textbox', { name: 'Medical summary' }).fill('Synthetic draft before expiry');
  api.fault = 'expired';
  await detail.getByRole('button', { name: 'Complete visit' }).click();
  await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
  await signIn(page, 'receptionist');
  await expect(page.getByRole('heading', { name: 'Appointment details' })).toBeVisible();
  await expect(page.getByText('Synthetic draft before expiry')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry same request' })).toHaveCount(0);
  expect(api.mutations).toHaveLength(1);
});

test('at 390 px treatment request cards keep full words, fields and keyboard actions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await simulateApi(page);
  const patientName = 'Synthetic Alexandra Jacqueline Montenegro';
  api.treatmentRequests = [{
    id: treatmentRequestId, patient_id: 'synthetic-patient', patient_name: patientName,
    contact_phone: '+1 202 555 0142', service_name: 'Synthetic cleaning', duration_minutes: 30,
    requested_start: followUpSlot, created_at: date, status: 'pending_approval',
    hold_expires_at: '2026-03-08T17:10:00Z', hold_active: false,
  }];
  await page.goto(detailUrl);
  await signIn(page, 'receptionist');
  const layoutFits = await page.locator('.topbar-content').evaluate(header => {
    const brand = header.querySelector('.brand')!.getBoundingClientRect();
    const menu = header.querySelector('.staff-menu')!.getBoundingClientRect();
    return brand.bottom <= menu.top || brand.right <= menu.left || menu.right <= brand.left;
  });
  expect(layoutFits).toBe(true);
  expect(await page.locator('.schedule td.time').first().evaluate(cell => getComputedStyle(cell).whiteSpace)).toBe('nowrap');
  const navigation = page.getByRole('navigation', { name: 'Staff workspace' });
  const treatmentLink = navigation.getByRole('button', { name: 'Treatment requests' });
  await expect(navigation.getByRole('button', { name: 'Schedule' })).toHaveAttribute('aria-current', 'location');
  await treatmentLink.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(treatmentLink).toBeFocused();
  expect(await treatmentLink.evaluate((button) => getComputedStyle(button).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(treatmentLink).toHaveAttribute('aria-current', 'location');
  await expect(navigation.locator('[aria-current="location"]')).toHaveCount(1);
  expect(await treatmentLink.evaluate((button) => getComputedStyle(button).textDecorationLine)).toBe('underline');
  const queue = page.getByRole('region', { name: 'Pending treatment requests' });
  await expect(queue.getByRole('heading')).toBeFocused();
  expect(new URL(page.url()).hash).toBe(detailUrl.slice(1));
  const row = queue.getByRole('row', { name: new RegExp(patientName) });
  const patient = row.getByRole('button', { name: patientName });
  await expect(patient).toBeVisible();
  const layout = await patient.evaluate((element) => {
    const text = element.querySelector('bdi')?.firstChild;
    if (!(text instanceof Text)) throw new Error('Patient name text is missing');
    const range = document.createRange();
    const words = Array.from(text.data.matchAll(/\S+/g), (word) => {
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      return [...range.getClientRects()].map(({ top }) => top);
    });
    return { words, width: element.getBoundingClientRect().width };
  });
  expect(layout.width).toBeGreaterThan(250);
  expect(layout.words.every((rects) => rects.length === 1)).toBe(true);
  expect(new Set(layout.words.flat()).size).toBeLessThan(layout.words.length);
  await expect(row.getByRole('cell')).toHaveCount(7);
  for (const header of ['Patient', 'Treatment', 'Requested time', 'Received', 'Slot hold', 'Decision deadline', 'Request status']) {
    await expect(queue.getByRole('columnheader', { name: header, exact: true })).toHaveCount(1);
  }
  for (const label of ['Treatment', 'Requested time', 'Received', 'Slot hold', 'Decision deadline', 'Request status']) {
    await expect(row.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(row.getByRole('cell', { name: 'Synthetic cleaning (30 min)' })).toBeVisible();
  await expect(row.getByRole('cell', { name: /Mar 9, 2026/ })).toHaveCount(2);
  await expect(row.locator('time')).toBeVisible();
  await expect(row.getByRole('cell', { name: /^Mar 8, 2026/ })).toBeVisible();
  await expect(row.getByRole('cell', { name: /^Expired at.*Mar 8, 2026/ })).toBeVisible();
  await expect(row.getByRole('cell', { name: 'Pending approval' })).toBeVisible();
  await patient.focus();
  await page.keyboard.press('Enter');
  await expect(patient).toHaveAttribute('aria-expanded', 'true');
  const actions = ['Confirm original appointment', 'Choose alternative appointment', 'Edit patient phone', 'Reject treatment request'];
  for (const name of actions) {
    const action = queue.getByRole('button', { name, exact: true });
    await expect(action).toBeVisible();
    await expect(action).toBeEnabled();
  }
  await page.keyboard.press('Tab');
  await expect(queue.getByRole('button', { name: actions[0] })).toBeFocused();
  expect(api.treatmentDecisions).toHaveLength(0);
});

test('the schedule heading reflects historical and future clinic dates and returns to Today', async ({ page }) => {
  await simulateApi(page);
  await page.goto('/');
  await signIn(page, 'doctor');
  const heading = page.getByRole('heading', { level: 1 });
  const picker = page.getByLabel('Schedule date');
  await expect(heading).toHaveText('Today’s appointments');
  await expect(picker).toHaveValue('2026-03-08');
  await picker.fill('2026-03-07');
  await expect(heading).toHaveText('Appointments for Saturday, March 7, 2026');
  await picker.fill('2026-03-09');
  await expect(heading).toHaveText('Appointments for Monday, March 9, 2026');
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(heading).toHaveText('Today’s appointments');
  await expect(picker).toHaveValue('2026-03-08');
});

test('Arabic is the default and the language preference restores English without changing auth', async ({ page }) => {
  await simulateApi(page, 'confirmed', false);
  await page.goto('/');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('lang', 'ar');
  await expect(html).toHaveAttribute('dir', 'rtl');
  await expect(page).toHaveTitle(ar('Dental Clinic · Staff Dashboard'));
  await expect(page.getByRole('heading', { name: ar('Staff sign-in') })).toBeVisible();
  await expect(page.getByLabel(ar('Email'))).toHaveAttribute('dir', 'ltr');
  const language = page.getByRole('button', { name: ar('Switch to English') });
  await language.focus();
  await page.keyboard.press('Enter');
  await expect(html).toHaveAttribute('lang', 'en');
  await expect(html).toHaveAttribute('dir', 'ltr');
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([languagePreferenceKey]);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
});

test('blocked browser preference storage still permits both language switches', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new DOMException('Synthetic storage restriction', 'SecurityError'); },
  }));
  await simulateApi(page, 'confirmed', false);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('button', { name: ar('Switch to English') }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await page.getByRole('button', { name: 'Switch to Arabic' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
});

test('all typed English message keys have Arabic values with matching placeholders', () => {
  for (const [key, value] of Object.entries(arabicMessages)) {
    expect(value).toMatch(/[؀-ۿ]/);
    const placeholders = (text: string) => [...text.matchAll(/{(w+)}/g)].map(match => match[1]).sort();
    expect(placeholders(value)).toEqual(placeholders(key));
    expect(translate('en', key as keyof typeof arabicMessages)).toBe(key);
  }
});

test('switching with a doctor draft and pending completion preserves the target and RPC intent', async ({ page }) => {
  const api = await simulateApi(page, 'in_progress', false);
  api.patientName = 'مريم Ahmed (42)';
  const summary = 'Synthetic note — ملخص تجريبي (42)';
  await page.goto(detailUrl);
  await signInArabic(page, 'doctor');
  const details = page.locator('[aria-labelledby="appointment-title"]');
  await expect(details.locator('h3 bdi').filter({ hasText: api.patientName })).toBeVisible();
  await expect(details.locator('.appointment-reference bdi')).toHaveAttribute('dir', 'ltr');
  await expect(details.getByText(ar('In progress'), { exact: true })).toBeVisible();
  await details.getByLabel(ar('Medical summary'), { exact: true }).fill(summary);
  await expect(details.locator('#medical-summary')).toHaveAttribute('dir', 'auto');
  await page.getByRole('button', { name: ar('Switch to English') }).click();
  await expect(details.getByLabel('Medical summary', { exact: true })).toHaveValue(summary);
  api.fault = 'timeout';
  await details.getByRole('button', { name: 'Complete visit' }).click();
  await expect(page.getByRole('button', { name: 'Retry same request' })).toBeVisible();
  await page.getByRole('button', { name: 'Switch to Arabic' }).click();
  await expect(details.getByLabel(ar('Medical summary'), { exact: true })).toHaveValue(summary);
  expect(new URL(page.url()).hash).toBe(detailUrl.slice(1));
  await page.getByRole('button', { name: ar('Retry same request') }).click();
  await expect(details.getByRole('heading', { name: ar('Medical summary') })).toBeVisible();
  expect(api.mutations).toHaveLength(2);
  expect(api.mutations[1]).toEqual(api.mutations[0]);
  expect(api.mutations[0]).toMatchObject({ p_appointment_id: appointmentId, p_status: 'completed', p_medical_summary: summary });
  await expect(page.getByRole('region', { name: ar('Exceptions') })).toHaveCount(0);
});

test('switching keeps the selected date, patient and follow-up agreement and localizes treatment and exceptions', async ({ page }) => {
  const api = await simulateApi(page, 'completed', false);
  api.treatmentRequests = [{
    id: treatmentRequestId, patient_name: 'ندى Alex', contact_phone: '+1 202 555 0142', service_name: 'Synthetic cleaning',
    duration_minutes: 30, requested_start: followUpSlot, created_at: date, status: 'pending_approval',
    hold_expires_at: '2026-03-08T17:10:00Z', hold_active: false,
  }];
  await page.goto(detailUrl);
  await signInArabic(page, 'receptionist');
  await page.getByLabel(ar('Schedule date')).fill('2026-03-09');
  const lookup = page.locator('[aria-labelledby="patient-search-title"]');
  await lookup.getByLabel(ar('Patient name or ID')).fill(directoryPatient.name);
  await lookup.getByRole('button', { name: ar('Search'), exact: true }).click();
  const patientMatch = lookup.getByRole('button', { name: new RegExp(directoryPatient.id.slice(-8)) });
  await patientMatch.click();
  await expect(patientMatch).toHaveAttribute('aria-pressed', 'true');
  await expect(lookup.locator('#patient-history-title')).toHaveText(ar('Appointment history for') + ' ' + directoryPatient.name);
  const detail = page.locator('[aria-labelledby="appointment-title"]');
  await detail.getByRole('button', { name: ar('Book follow-up') }).click();
  await detail.getByLabel(ar('Service'), { exact: true }).selectOption('synthetic-treatment');
  await detail.getByLabel(new RegExp(ar('Date in'))).fill('2026-03-09');
  await detail.getByLabel(ar('Available time')).selectOption(followUpSlot);
  await detail.getByRole('checkbox', { name: ar(agreementLabel) }).check();
  await page.getByRole('button', { name: ar('Switch to English') }).click();
  await expect(page.getByLabel('Schedule date')).toHaveValue('2026-03-09');
  await expect(patientMatch).toHaveAttribute('aria-pressed', 'true');
  await expect(lookup.locator('#patient-history-title')).toHaveText('Appointment history for ' + directoryPatient.name);
  await expect(detail.getByRole('checkbox', { name: agreementLabel })).toBeChecked();
  expect(new URL(page.url()).hash).toBe(detailUrl.slice(1));
  await detail.getByRole('button', { name: 'Confirm follow-up' }).click();
  await expect(page.getByText('Follow-up confirmed.')).toBeVisible();
  expect(api.followUps[0]).toMatchObject({ p_starts_at: followUpSlot, p_source_appointment_id: appointmentId, p_service_id: 'synthetic-treatment' });
  await page.getByRole('button', { name: 'Switch to Arabic' }).click();
  const queue = page.getByRole('region', { name: ar('Pending treatment requests') });
  await expect(queue.getByRole('columnheader', { name: ar('Decision deadline') })).toBeVisible();
  await expect(queue.locator('time')).toHaveAttribute('datetime', '2026-03-09T17:00:00.000Z');
  const expected = new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'long',
  }).format(new Date('2026-03-09T17:00:00.000Z'));
  await expect(queue.locator('time')).toHaveText(expected);
  await queue.getByRole('button', { name: 'ندى Alex' }).click();
  await expect(queue.locator('bdi[dir="ltr"]').filter({ hasText: '+1 202 555 0142' })).toBeVisible();
  await expect(queue.getByText('Synthetic cleaning', { exact: true })).toBeVisible();
  await queue.getByRole('button', { name: ar('Choose alternative appointment') }).click();
  await queue.getByLabel(new RegExp(ar('Alternative date in'))).fill('2026-03-23');
  await queue.getByLabel(ar('Alternative time'), { exact: true }).selectOption(alternativeTreatmentSlot);
  const confirmTreatment = queue.getByRole('button', { name: ar('Confirm agreed alternative') });
  await expect(confirmTreatment).toBeDisabled();
  await queue.getByRole('checkbox', { name: ar('The patient agreed to this alternative time by phone') }).check();
  api.treatmentFault = 'invalid-phone';
  await confirmTreatment.click();
  await expect(queue.getByText(ar('Record a valid patient phone before confirming an alternative appointment.'))).toBeVisible();
  expect(api.treatmentDecisions[0]).toMatchObject({
    alternative: true, agreed: true, args: { p_treatment_request_id: treatmentRequestId, p_starts_at: alternativeTreatmentSlot },
  });
  await queue.getByRole('button', { name: ar('Confirm original appointment') }).click();
  await expect(queue.getByText(ar('Treatment appointment confirmed.'))).toBeVisible();
  expect(api.treatmentDecisions[1]).toMatchObject({
    alternative: false, args: { p_treatment_request_id: treatmentRequestId, p_starts_at: followUpSlot },
  });
  const exceptions = page.getByRole('region', { name: ar('Exceptions') });
  await exceptions.getByLabel(ar('Starts'), { exact: true }).fill('2026-03-10T09:00');
  await exceptions.getByLabel(ar('Ends'), { exact: true }).fill('2026-03-10T12:00');
  await exceptions.getByRole('button', { name: ar('Preview impact') }).click();
  await expect(exceptions.getByText(ar('New bookings will be blocked during this period.'))).toBeVisible();
  const confirmBlock = exceptions.getByRole('button', { name: ar('Confirm unavailability and block bookings') });
  await expect(confirmBlock).toHaveAccessibleDescription(/سيُمنع/);
  await exceptions.getByLabel(ar('Internal reason'), { exact: true }).fill('سبب تجريبي — Synthetic');
  api.closureStale = true;
  await confirmBlock.click();
  await expect(exceptions.getByText(ar('The schedule changed. Review a fresh preview.'))).toBeVisible();
  expect(api.closures[0]).toMatchObject({
    p_token: 'synthetic-impact', p_reason: 'سبب تجريبي — Synthetic',
    p_start: '2026-03-10T13:00:00Z', p_end: '2026-03-10T16:00:00Z',
  });
});

test('Arabic check-in and competing-visit warnings preserve the original action guards', async ({ page }) => {
  const api = await simulateApi(page, 'confirmed', false);
  api.examStart = '2026-03-08T22:15:00Z';
  await page.clock.setFixedTime(new Date('2026-03-08T21:59:59Z'));
  await page.goto(detailUrl);
  await signInArabic(page, 'receptionist');
  const detail = page.locator('[aria-labelledby="appointment-title"]');
  await expect(detail.getByText(ar('Check-in is only available on the appointment date in Cairo.'))).toBeVisible();
  await expect(detail.getByRole('button', { name: ar('Check in') })).toBeDisabled();
  expect(api.mutations).toEqual([]);
  await page.getByRole('button', { name: ar('Sign out') }).click();
  api.status = 'checked_in';
  await signInArabic(page, 'doctor');
  api.fault = 'active-visit';
  await detail.getByRole('button', { name: ar('Start visit') }).click();
  await expect(page.getByText(ar('A visit is already in progress. Complete it before starting another visit.'))).toBeVisible();
  expect(api.mutations[0]).toMatchObject({ p_status: 'in_progress', p_appointment_id: appointmentId, p_medical_summary: null });
});
