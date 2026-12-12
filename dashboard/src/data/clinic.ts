import { Temporal } from '@js-temporal/polyfill';
import type { ClinicClient } from './supabase';
import type { AppointmentRow, ClinicPeriod, Correction, FollowUpArgs, PhoneCorrection, Rejection, TransitionArgs, TreatmentApprovalArgs, VisitRecord } from './types';

const appointmentColumns = `id,patient_id,service_id,starts_at,ends_at,status,
  patient:clinic_patients!clinic_appointments_patient_id_fkey(id,name),
  service:clinic_services!clinic_appointments_service_id_fkey(id,name,kind)`;

export type ClinicDay = { timezone: string; date: string; fromUtc: string; toUtc: string; label: string };

type ErrorKind = 'authorization' | 'stale' | 'request-conflict' | 'summary' | 'configuration' | 'unavailable' | 'slot' | 'follow-up' | 'treatment' | 'invalid-phone' | 'check-in-window' | 'active-visit';

export class ClinicError extends Error {
  constructor(readonly kind: ErrorKind) {
    super(kind);
  }
}

function checkResponse(error: { code: string; message: string } | null, status: number) {
  if (!error) return;
  if (status === 401 || status === 403 || error.code === '42501') throw new ClinicError('authorization');
  if (error.code === '23P01') throw new ClinicError('slot');
  if (error.code === '22023') {
    if (['invalid_appointment_transition', 'unavailability_preview_stale', 'visit_summary_revision_changed',
      'active_unavailability_required', 'appointment_has_not_started', 'cancellation_reason_required',
      'patient_not_found'].includes(error.message)) throw new ClinicError('stale');
    if (error.message === 'invalid_contact_phone') throw new ClinicError('invalid-phone');
    if (error.message === 'check_in_outside_window') throw new ClinicError('check-in-window');
    if (error.message === 'another_visit_in_progress') throw new ClinicError('active-visit');
    if (error.message === 'idempotency_key_conflict') throw new ClinicError('request-conflict');
    if (error.message === 'medical_summary_required') throw new ClinicError('summary');
    if (['completed_source_appointment_required', 'service_unavailable', 'invalid_appointment_start',
      'invalid_availability_arguments'].includes(error.message)) throw new ClinicError('follow-up');
    if (['pending_treatment_request_required', 'original_treatment_slot_required', 'different_treatment_slot_required',
      'patient_agreement_required'].includes(error.message)) throw new ClinicError('treatment');
  }
  if (error.code === '55000' && error.message === 'clinic_settings_required') throw new ClinicError('configuration');
  throw new ClinicError('unavailable');
}

export function clinicDay(timezone: string, now = new Date(), selectedDate?: string): ClinicDay {
  try {
    const date = selectedDate === undefined
      ? Temporal.Instant.from(now.toISOString()).toZonedDateTimeISO(timezone).toPlainDate()
      : Temporal.PlainDate.from(selectedDate);
    const start = date.toZonedDateTime(timezone).toInstant();
    return {
      timezone,
      date: date.toString(),
      fromUtc: start.toString(),
      toUtc: date.add({ days: 1 }).toZonedDateTime(timezone).toInstant().toString(),
      label: clinicDate(timezone, start.toString()),
    };
  } catch {
    throw new ClinicError('configuration');
  }
}

export function clinicDate(timezone: string, timestamp: string, locale = 'en') {
  return new Intl.DateTimeFormat(locale, { timeZone: timezone, dateStyle: 'full' }).format(new Date(timestamp));
}

export function appointmentCheckIn(startsAt: string, now = Date.now()): {
  kind: 'other-day' | 'early' | 'open' | 'late';
  nextAt?: number;
} {
  const start = Date.parse(startsAt);
  const clinicToday = clinicDay('Africa/Cairo', new Date(now));
  const appointmentDay = clinicDay('Africa/Cairo', new Date(start));
  const opens = start - 60 * 60_000;
  if (clinicToday.date !== appointmentDay.date) {
    return { kind: 'other-day', nextAt: start > now ? Math.max(opens, Date.parse(appointmentDay.fromUtc)) : undefined };
  }
  if (now < opens) return { kind: 'early', nextAt: opens };
  if (now <= start) return { kind: 'open', nextAt: start + 1 };
  return { kind: 'late', nextAt: Date.parse(clinicToday.toUtc) };
}

export function clinicTime(timezone: string, timestamp: string, locale = 'en') {
  return new Intl.DateTimeFormat(locale, { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(timestamp));
}

export async function readSchedule(client: ClinicClient, signal: AbortSignal, selectedDate?: string) {
  const settings = await client.from('clinic_settings').select('timezone').eq('singleton', true)
    .abortSignal(signal).maybeSingle();
  checkResponse(settings.error, settings.status);
  if (!settings.data?.timezone) throw new ClinicError('configuration');
  const now = new Date();
  const today = clinicDay(settings.data.timezone, now);
  const day = selectedDate === undefined ? today : clinicDay(today.timezone, now, selectedDate);
  const result = await client.from('clinic_appointments').select(appointmentColumns)
    .gte('starts_at', day.fromUtc).lt('starts_at', day.toUtc)
    .order('starts_at').order('id').abortSignal(signal);
  checkResponse(result.error, result.status);
  if (!result.data) throw new ClinicError('unavailable');
  const appointments: AppointmentRow[] = result.data;
  return { day, today, appointments };
}

export async function readOverdueAppointments(client: ClinicClient, signal: AbortSignal) {
  const result = await client.from('clinic_appointments').select(appointmentColumns)
    .eq('status', 'confirmed').lt('starts_at', new Date().toISOString())
    .order('starts_at').order('id').abortSignal(signal);
  checkResponse(result.error, result.status);
  if (!result.data) throw new ClinicError('unavailable');
  const appointments: AppointmentRow[] = result.data;
  return appointments;
}

export async function readAppointment(client: ClinicClient, id: string, signal?: AbortSignal): Promise<AppointmentRow | null> {
  const query = client.from('clinic_appointments').select(appointmentColumns).eq('id', id);
  const result = await (signal ? query.abortSignal(signal) : query).maybeSingle();
  checkResponse(result.error, result.status);
  return result.data;
}

export const patientSearchMaxLength = 80;
export const patientSearchLimit = 20;
export const patientHistoryPageSize = 20;

const patientIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const patientNamePattern = /^[\p{L}\p{M}\p{N} .'’\u2010-\u2015-]+$/u;

export function isPatientSearchTerm(term: string) {
  return term.length >= 2 && term.length <= patientSearchMaxLength && patientNamePattern.test(term);
}

export async function searchPatients(client: ClinicClient, term: string, signal: AbortSignal) {
  if (!isPatientSearchTerm(term)) throw new ClinicError('unavailable');
  const query = client.from('clinic_patients').select('id,name');
  return clinicResult(await (patientIdPattern.test(term) ? query.eq('id', term) : query.ilike('name', '%' + term + '%'))
    .order('name').order('id').limit(patientSearchLimit + 1).abortSignal(signal));
}

export async function readPatientHistory(client: ClinicClient, patientId: string, offset: number, signal: AbortSignal) {
  return clinicResult(await client.from('clinic_appointments')
    .select('id,starts_at,status,service:clinic_services!clinic_appointments_service_id_fkey(name)')
    .eq('patient_id', patientId).order('starts_at', { ascending: false }).order('id', { ascending: false })
    .range(offset, offset + patientHistoryPageSize).abortSignal(signal));
}

export async function readVisit(client: ClinicClient, id: string, signal: AbortSignal): Promise<VisitRecord | null> {
  const result = await client.from('clinic_visit_records').select('appointment_id,doctor_id,medical_summary,completed_at,revision')
    .eq('appointment_id', id).abortSignal(signal).maybeSingle();
  checkResponse(result.error, result.status);
  return result.data;
}

export function clinicDateTime(timezone: string, value: string) {
  return Temporal.PlainDateTime.from(value).toZonedDateTime(timezone, { disambiguation: 'reject' }).toInstant().toString();
}

export function clinicResult<T>(result: { data: T | null; error: { code: string; message: string } | null; status: number }): T {
  checkResponse(result.error, result.status);
  if (result.data === null) throw new ClinicError('unavailable');
  return result.data;
}

export async function readExceptions(client: ClinicClient, offset: number, signal: AbortSignal) {
  return clinicResult(await client.rpc('clinic_exception_cases_v2', { p_offset: offset }).abortSignal(signal));
}

export async function previewUnavailability(client: ClinicClient, period: ClinicPeriod) {
  return clinicResult(await client.rpc('clinic_preview_unavailability', period));
}

export async function correctVisit(client: ClinicClient, args: Correction) {
  if (clinicResult(await client.rpc('clinic_correct_visit_summary', args)) !== args.p_appointment_id) throw new ClinicError('unavailable');
}

export async function rejectTreatment(client: ClinicClient, args: Rejection) {
  if (clinicResult(await client.rpc('clinic_reject_treatment', args)) !== args.p_treatment_request_id) throw new ClinicError('unavailable');
}

export async function changeAppointment(client: ClinicClient, args: TransitionArgs) {
  const result = await (args.p_status === 'cancelled' || args.p_status === 'no_show'
    ? client.rpc('clinic_record_appointment_exception', args)
    : client.rpc('clinic_transition_appointment', args));
  checkResponse(result.error, result.status);
  if (result.data !== args.p_appointment_id) throw new ClinicError('unavailable');
}

export async function readPatientPhone(client: ClinicClient, patient: string, signal: AbortSignal) {
  const result = await client.from('clinic_patients').select('contact_phone').eq('id', patient).abortSignal(signal).maybeSingle();
  checkResponse(result.error, result.status);
  return result.data?.contact_phone ?? '';
}

export async function correctPatientPhone(client: ClinicClient, args: PhoneCorrection) {
  if (clinicResult(await client.rpc('clinic_correct_patient_phone', args)) !== args.p_patient_id) throw new ClinicError('unavailable');
}

export async function readFollowUpServices(client: ClinicClient, signal: AbortSignal) {
  const result = await client.from('clinic_services').select('id,name,duration_minutes')
    .eq('active', true).order('name').order('id').abortSignal(signal);
  checkResponse(result.error, result.status);
  return result.data ?? [];
}

export async function readFollowUpSlots(client: ClinicClient, service: string, date: string, signal: AbortSignal) {
  const result = await client.rpc('clinic_available_slots', {
    p_service_id: service, p_day: date, p_step_minutes: 15,
  }).abortSignal(signal);
  checkResponse(result.error, result.status);
  return result.data ?? [];
}

export async function bookFollowUp(client: ClinicClient, args: FollowUpArgs) {
  const result = await client.rpc('clinic_book_follow_up', args);
  checkResponse(result.error, result.status);
  if (typeof result.data !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.data)) {
    throw new ClinicError('unavailable');
  }
  return result.data;
}

export async function readPendingTreatment(client: ClinicClient, offset: number, signal: AbortSignal) {
  const result = await client.rpc('clinic_pending_treatment_requests', { p_offset: offset }).abortSignal(signal);
  checkResponse(result.error, result.status);
  return result.data ?? [];
}

export async function readTreatmentAlternatives(client: ClinicClient, requestId: string, date: string, signal: AbortSignal) {
  const result = await client.rpc('clinic_treatment_alternative_slots', {
    p_treatment_request_id: requestId, p_day: date, p_step_minutes: 15,
  }).abortSignal(signal);
  checkResponse(result.error, result.status);
  return result.data ?? [];
}

export async function approveTreatment(client: ClinicClient, args: TreatmentApprovalArgs, alternative: boolean) {
  const result = alternative
    ? await client.rpc('clinic_approve_treatment_alternative', { ...args, p_patient_agreed: true })
    : await client.rpc('clinic_approve_treatment', args);
  checkResponse(result.error, result.status);
  if (typeof result.data !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.data)) {
    throw new ClinicError('unavailable');
  }
  return result.data;
}
