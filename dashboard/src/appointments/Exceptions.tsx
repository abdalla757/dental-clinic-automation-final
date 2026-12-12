import { useLocale, type MessageKey } from '../locale';
import { useRef, useState, type FormEvent } from 'react';
import { clinicDateTime, ClinicError, clinicResult, previewUnavailability, readExceptions } from '../data/clinic';
import type { ClinicClient } from '../data/supabase';
import type { ClinicPeriod, LinkedExceptionCase, Unavailability, UnavailabilityPreview } from '../data/types';
import { TreatmentRequestQueue } from './TreatmentRequestQueue';
import { statusLabels } from './AppointmentDetail';
import { useScopedRefresh } from '../data/useScopedRefresh';

type Preview = { period: ClinicPeriod; impact: UnavailabilityPreview };
type Action = { id: string; block: string } | { id: string; preview: Preview; reason: string };
const exceptionStatuses: Partial<Record<string, MessageKey>> = {
  ...statusLabels, failed: 'Delivery failed', uncertain: 'Delivery uncertain', expired: 'Request expired',
  rejected: 'Request rejected', approved: 'Request approved', pending_approval: 'Pending approval',
};
const notificationReasons: Partial<Record<string, MessageKey>> = {
  appointment_confirmed: 'appointment confirmed', appointment_cancelled: 'appointment cancelled',
  appointment_reminder: 'appointment reminder', treatment_rejected: 'treatment rejected',
  treatment_expired: 'treatment expired', treatment_hold_released: 'treatment hold released',
};

export function Exceptions({ client, timezone, revision, refreshSchedule, onAccessError }: {
  client: ClinicClient; timezone: string; revision: number; refreshSchedule: () => void; onAccessError: () => void;
}) {
  const { t, locale, number } = useLocale();
  const [rows, setRows] = useState<LinkedExceptionCase[]>([]);
  const [blocks, setBlocks] = useState<Unavailability[]>([]);
  const [offset, setOffset] = useState(0);
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<MessageKey | ''>('');
  const [loadFailed, setLoadFailed] = useState(false);
  const inFlight = useRef(false);
  const display = (value: string) => new Intl.DateTimeFormat(locale, {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(value));

  useScopedRefresh(client, `${offset}:${revision}`, async (signal) => {
    const [cases, periods] = await Promise.allSettled([
      readExceptions(client, offset, signal),
      client.rpc('clinic_active_unavailability').abortSignal(signal).then(clinicResult),
    ]);
    if (signal.aborted) return;
    const denied = [cases, periods].some((result) => result.status === 'rejected'
      && result.reason instanceof ClinicError && result.reason.kind === 'authorization');
    if (denied) {
      setRows([]);
      setBlocks([]);
      onAccessError();
    } else {
      if (cases.status === 'fulfilled') setRows(cases.value);
      if (periods.status === 'fulfilled') setBlocks(periods.value);
    }
    setLoadFailed(cases.status === 'rejected' || periods.status === 'rejected');
  });

  async function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || pending) return;
    inFlight.current = true;
    setBusy(true);
    setPreview(undefined);
    setMessage('');
    try {
      const fields = new FormData(event.currentTarget);
      const period = {
        p_start: clinicDateTime(timezone, String(fields.get('start'))),
        p_end: clinicDateTime(timezone, String(fields.get('end'))),
      };
      setPreview({ period, impact: await previewUnavailability(client, period) });
    } catch (error) {
      if (error instanceof ClinicError && error.kind === 'authorization') onAccessError();
      setMessage('Preview unavailable. Check the clinic dates and times.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function execute(action: Action) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(action);
    setBusy(true);
    setMessage('');
    try {
      if ('block' in action) clinicResult(await client.rpc('clinic_reopen_unavailability', {
        p_request_id: action.id, p_block_id: action.block,
      }));
      else clinicResult(await client.rpc('clinic_apply_unavailability', {
        ...action.preview.period, p_request_id: action.id, p_reason: action.reason, p_token: action.preview.impact.token,
      }));
      setPending(undefined);
      setPreview(undefined);
      setMessage('block' in action ? 'Period reopened.' : 'Unavailability saved. Review affected patients.');
      refreshSchedule();
    } catch (error) {
      const kind = error instanceof ClinicError ? error.kind : 'unavailable';
      if (kind === 'authorization') onAccessError();
      if (kind !== 'unavailable') {
        setPending(undefined);
        setPreview(undefined);
        refreshSchedule();
      }
      setMessage(kind === 'unavailable' ? 'The result is unconfirmed. Retry the same action.' : 'The schedule changed. Review a fresh preview.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const impact = preview?.impact;
  const cancellations = impact?.appointments.filter((row) => row.status === 'confirmed').length ?? 0;
  const protectedVisits = (impact?.appointments.length ?? 0) - cancellations;
  return <section aria-labelledby="exceptions-title">
    <h2 id="exceptions-title">{t("Exceptions")}</h2>
    <TreatmentRequestQueue client={client} timezone={timezone} refreshSchedule={refreshSchedule} onAccessError={onAccessError} />
    <div className="panel visit-form">
      <h3>{t("Doctor unavailability")}</h3>
      <form onSubmit={inspect} onChange={() => setPreview(undefined)}>
        <fieldset disabled={busy || Boolean(pending)}>
          <legend>{t("Period in")} <bdi dir="ltr">{timezone}</bdi></legend>
          <label>{t("Starts")} <input name="start" type="datetime-local" required /></label>{' '}
          <label>{t("Ends")} <input name="end" type="datetime-local" required /></label>{' '}
          <button className="secondary">{t("Preview impact")}</button>
        </fieldset>
      </form>
      {preview && impact && <form onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get('reason')).trim();
        if (reason) void execute({ id: crypto.randomUUID(), preview, reason });
      }}>
        <div className="feedback warning" id="unavailability-impact" role="status">
          <p>{t("New bookings will be blocked during this period.")}</p>
          <ul>
            <li>{t("Confirmed appointments to cancel:")} {number(cancellations)}</li>
            <li>{t("Checked-in and in-progress visits that stay protected:")} {number(protectedVisits)}</li>
            <li>{t("Holds to release:")} {number(impact.requests.length)}. {t("Those requests stay pending and keep their original deadlines.")}</li>
          </ul>
          <p>{t("Reopening restores availability. Cancelled appointments stay cancelled.")}</p>
        </div>
        <ul>{impact.appointments.map((row) => <li key={row.id}>
          <a href={'#/appointments/' + row.id}><bdi>{row.name}</bdi></a> · {display(row.start)} · {row.phone ? <bdi dir="ltr">{row.phone}</bdi> : t("No phone")} ·{' '}
          {row.status === 'confirmed' ? t("Will cancel") : t("Protected visit")}
          {row.status === 'confirmed' && Date.parse(row.start) <= Date.now() + 7_200_000
            && <strong> · {t("Review manually")}</strong>}
        </li>)}{impact.requests.map((row) => <li key={row.id}>
          <bdi>{row.name}</bdi> · {row.phone ? <bdi dir="ltr">{row.phone}</bdi> : t("No phone")} · {row.start && display(row.start)} · {t("Hold will release, request stays pending")}
        </li>)}</ul>
        <label>{t("Internal reason")} <input name="reason" dir="auto" required maxLength={500} /></label>{' '}
        <button className="primary" aria-describedby="unavailability-impact" disabled={busy || Boolean(pending)}>
          {t("Confirm unavailability and block bookings")}
        </button>
      </form>}
      {blocks.length > 0 && <ul>{blocks.map((block) => <li key={block.id}>
        {display(block.starts_at)} – {display(block.ends_at)} · <bdi>{block.reason}</bdi>{' '}
        <button className="secondary" disabled={busy || Boolean(pending)}
          onClick={() => void execute({ id: crypto.randomUUID(), block: block.id })}>{t("Reopen period")}</button>
      </li>)}</ul>}
      {message && <p role="status">{t(message)}</p>}
      {loadFailed && <p role="alert">{t("Exceptions could not be loaded.")}</p>}
      {pending && !busy && <button className="secondary" onClick={() => void execute(pending)}>{t("Retry same action")}</button>}
      <h3>{t("Manual follow-up")}</h3>
      {rows.length === 0 ? <p>{t("No cases on this page.")}</p> : <ul>{rows.slice(0, 25).map((row) => {
        const appointment = row.kind === 'appointment' ? row.id : row.appointment_id;
        return <li key={row.kind + row.id}>
          {appointment ? <a href={'#/appointments/' + appointment}><bdi>{row.name}</bdi></a> : <bdi>{row.name}</bdi>}
          {' · '}{row.phone ? <bdi dir="ltr">{row.phone}</bdi> : t("No phone")} · <bdi>{row.service}</bdi> · {row.starts_at ? display(row.starts_at) : t("No booked time")} · {t(exceptionStatuses[row.status] ?? 'Status unavailable')}
          {row.reason && <> · {row.kind === 'notification' ? t(notificationReasons[row.reason] ?? 'Notification') : <bdi>{row.reason}</bdi>}</>}
        </li>;
      })}</ul>}
      {offset > 0 && <button className="secondary" onClick={() => { setRows([]); setOffset(offset - 25); }}>{t("Previous cases")}</button>}
      {rows.length > 25 && <button className="secondary" onClick={() => { setRows([]); setOffset(offset + 25); }}>{t("Next cases")}</button>}
    </div>
  </section>;
}
