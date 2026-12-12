import { useLocale, type MessageKey } from '../locale';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  approveTreatment, clinicDay, ClinicError, readPendingTreatment, readTreatmentAlternatives, rejectTreatment,
} from '../data/clinic';
import type { ClinicClient } from '../data/supabase';
import { PatientPhone } from './PatientPhone';
import type { PendingTreatmentRequest, Rejection, TreatmentApprovalArgs } from '../data/types';
import { useScopedRefresh } from '../data/useScopedRefresh';

const pageSize = 25;
const decisionWindowMs = 24 * 60 * 60_000;
type Decision = { args: TreatmentApprovalArgs; alternative: boolean } | { rejection: Rejection };

function localTime(timezone: string, value: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'long',
  }).format(new Date(value));
}

export function TreatmentRequestQueue({ client, timezone, refreshSchedule, onAccessError }: {
  client: ClinicClient;
  timezone: string;
  refreshSchedule: () => void;
  onAccessError: () => void;
}) {
  const { t, locale, number } = useLocale();
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [decisionRevision, setDecisionRevision] = useState(0);
  const [rows, setRows] = useState<PendingTreatmentRequest[]>();
  const [selected, setSelected] = useState<PendingTreatmentRequest>();
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<MessageKey | ''>('');
  const [confirmed, setConfirmed] = useState<string>();
  const intent = useRef<Decision | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      intent.current = null;
    };
  }, []);

  useScopedRefresh(client, `${offset}:${revision}`, async (signal) => {
    try {
      const data = await readPendingTreatment(client, offset, signal);
      if (signal.aborted) return;
      if (!data.length && offset > 0) {
        setRows(undefined);
        setOffset(Math.max(0, offset - pageSize));
        return;
      }
      setRows(data);
      setSelected((previous) => data.find((row) => row.id === previous?.id) ?? previous);
      setLoadError(false);
    } catch (error) {
      if (signal.aborted) return;
      setLoadError(true);
      if (error instanceof ClinicError && error.kind === 'authorization') {
        setRows(undefined);
        setSelected(undefined);
        onAccessError();
      }
    }
  });

  function retain(approval: Decision | null) {
    intent.current = approval;
    setPending(approval);
  }

  async function execute(approval: Decision) {
    if (!mounted.current || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    setConfirmed(undefined);
    try {
      const appointment = 'rejection' in approval
        ? await rejectTreatment(client, approval.rejection)
        : await approveTreatment(client, approval.args, approval.alternative);
      if (!mounted.current) return;
      retain(null);
      setConfirmed(appointment ?? undefined);
      setMessage('rejection' in approval ? 'Treatment request rejected.' : 'Treatment appointment confirmed.');
      setSelected(undefined);
      refresh();
      refreshSchedule();
    } catch (error) {
      if (!mounted.current) return;
      const kind = error instanceof ClinicError ? error.kind : 'unavailable';
      if (kind === 'unavailable' || kind === 'configuration') {
        setMessage('rejection' in approval ? 'The decision could not be confirmed. Retry the same rejection.' : 'The decision could not be confirmed. Retry the same treatment approval.');
      } else {
        retain(null);
        if (kind === 'authorization') onAccessError();
        if (kind === 'invalid-phone') {
          setMessage('Record a valid patient phone before confirming an alternative appointment.');
        } else if (kind === 'slot' || kind === 'follow-up') {
          setMessage('This time or service is no longer available. Review the pending request and agree another time.');
        } else {
          setMessage('This decision could not be applied. Review the current request.');
        }
        setDecisionRevision((value) => value + 1);
        refresh();
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function submit(requestId: string, startsAt: string, alternative: boolean) {
    if (intent.current || inFlight.current) return;
    const approval = { args: {
      p_request_id: crypto.randomUUID(), p_treatment_request_id: requestId, p_starts_at: startsAt,
    }, alternative };
    retain(approval);
    void execute(approval);
  }

  function changePage(next: number) {
    setOffset(next);
    setRows(undefined);
    setSelected(undefined);
  }

  const request = selected;
  const requestOnPage = rows?.slice(0, pageSize).some((row) => row.id === request?.id);
  const decisionLocked = loadError || !requestOnPage || Boolean(pending) || busy;
  return <section className={rows?.length && !loadError ? 'panel treatment-queue attention-panel' : 'panel treatment-queue'}
    aria-labelledby="treatment-queue-title">
    <header className="panel-heading">
      <h2 id="treatment-queue-title">{t("Pending treatment requests")}</h2>
      <button type="button" className="secondary" onClick={refresh}>{t("Refresh requests")}</button>
    </header>
    <div className="treatment-queue-content">
      {message && <p role="status">{t(message)} {confirmed &&
        <a href={'#/appointments/' + confirmed}>{t("Open confirmed appointment")}</a>}</p>}
      {busy && <p role="status">{t("Confirming treatment appointment…")}</p>}
      {pending && !busy && <button type="button" className="secondary"
        onClick={() => { if (intent.current) void execute(intent.current); }}>{'rejection' in pending ? t("Retry same rejection") : t("Retry same treatment approval")}</button>}
      {loadError && <p role="alert">{t("Treatment requests could not be loaded.")}</p>}
      {!rows ? (!loadError && <p role="status">{t("Loading treatment requests…")}</p>)
          : !rows.length ? <p>{t("No pending treatment requests.")}</p> : <>
            <div className="table-scroll treatment-table"><table role="table">
              <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">{t("Patient")}</th><th scope="col" role="columnheader">{t("Treatment")}</th>
                <th scope="col" role="columnheader">{t("Requested time")}</th><th scope="col" role="columnheader">{t("Received")}</th>
                <th scope="col" role="columnheader">{t("Slot hold")}</th><th scope="col" role="columnheader">{t("Decision deadline")}</th>
                <th scope="col" role="columnheader">{t("Request status")}</th></tr></thead>
              <tbody role="rowgroup">{rows.slice(0, pageSize).map((row) => {
                const deadline = new Date(Date.parse(row.created_at) + decisionWindowMs).toISOString();
                return <tr key={row.id} role="row">
                <td role="cell" className="request-patient"><button className="text-button" type="button" aria-expanded={selected?.id === row.id}
                  onClick={() => setSelected(selected?.id === row.id ? undefined : row)}><bdi>{row.patient_name}</bdi></button></td>
                <td role="cell"><span className="request-field-label" aria-hidden="true">{t("Treatment")}</span>
                  <bdi>{row.service_name}</bdi> ({t('{count} min', { count: number(row.duration_minutes) })})</td>
                <td role="cell"><span className="request-field-label" aria-hidden="true">{t("Requested time")}</span>
                  {row.requested_start ? localTime(timezone, row.requested_start, locale) : t("Unavailable")}</td>
                <td role="cell"><span className="request-field-label" aria-hidden="true">{t("Received")}</span>
                  {localTime(timezone, row.created_at, locale)}</td>
                <td role="cell"><span className="request-field-label" aria-hidden="true">{t("Slot hold")}</span>
                  {row.hold_expires_at ? <>
                    <span className={row.hold_active ? undefined : 'hold-expired'}>{row.hold_active ? t("Active until") : t("Expired at")}</span>
                    {' '}{localTime(timezone, row.hold_expires_at, locale)}</>
                  : t("No hold recorded")}</td>
                <td role="cell"><span className="request-field-label" aria-hidden="true">{t("Decision deadline")}</span>
                  {Date.parse(deadline) <= Date.now() && <><span className="hold-expired">{t("Elapsed")}</span>{' '}</>}
                  <time dateTime={deadline}>{localTime(timezone, deadline, locale)}</time></td>
                <td role="cell"><span className="request-field-label" aria-hidden="true">{t("Request status")}</span>
                  <span className="badge" data-status="pending_approval">{t("Pending approval")}</span></td>
              </tr>;})}</tbody>
            </table></div>
            {(offset > 0 || rows.length > pageSize) && <div className="button-row">
              <button type="button" className="secondary" disabled={offset === 0}
                onClick={() => changePage(Math.max(0, offset - pageSize))}>{t("Previous requests")}</button>
              <button type="button" className="secondary" disabled={rows.length <= pageSize}
                onClick={() => changePage(offset + pageSize)}>{t("Next requests")}</button>
            </div>}
          </>}
      {request && !requestOnPage && <div className="button-row">
        <p role="status">{t("This request is no longer on this page. Its actions are paused.")}</p>
        <button type="button" className="secondary" onClick={() => setSelected(undefined)}>{t("Close")}</button>
      </div>}
      {request && <TreatmentDecision key={request.id} client={client} request={request} timezone={timezone} revision={decisionRevision}
        locked={decisionLocked} onConfirm={(time, alternative) => { if (!decisionLocked) submit(request.id, time, alternative); }}
        onAccessError={onAccessError} />}
      {request?.patient_id && <PatientPhone key={request.id + ':phone'} client={client} patient={request.patient_id}
        locked={decisionLocked} onAccessError={onAccessError} onSaved={refresh} />}
      {request && <form className="visit-form" key={request.id + ':reject'} onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get('reason')).trim();
        if (!reason || decisionLocked || intent.current || inFlight.current) return;
        const decision = { rejection: { p_request_id: crypto.randomUUID(), p_treatment_request_id: request.id, p_reason: reason } };
        retain(decision);
        void execute(decision);
      }}>
        <label>{t("Internal rejection reason")} <input name="reason" dir="auto" required maxLength={500} disabled={decisionLocked} /></label>
        <button className="secondary" disabled={decisionLocked}>{t("Reject treatment request")}</button>
      </form>}
    </div>
  </section>;
}

function TreatmentDecision({ client, request, timezone, revision, locked, onConfirm, onAccessError }: {
  client: ClinicClient;
  request: PendingTreatmentRequest;
  timezone: string;
  revision: number;
  locked: boolean;
  onConfirm: (startsAt: string, alternative: boolean) => void;
  onAccessError: () => void;
}) {
  const { t, locale } = useLocale();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [slots, setSlots] = useState<{ date: string; values: string[] }>();
  const [failed, setFailed] = useState(false);
  const today = clinicDay(timezone).date;

  useEffect(() => {
    if (!open || !date || date < today) return;
    const controller = new AbortController();
    setSlots(undefined);
    setFailed(false);
    setTime('');
    setAgreed(false);
    readTreatmentAlternatives(client, request.id, date, controller.signal).then((values) => {
      if (!controller.signal.aborted) setSlots({ date, values });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setFailed(true);
      if (error instanceof ClinicError && error.kind === 'authorization') onAccessError();
    });
    return () => controller.abort();
  }, [client, request.id, open, date, today, attempt, revision, onAccessError]);

  const available = slots?.date === date ? slots.values : undefined;
  const canApprove = Boolean(request.contact_phone?.trim()) && agreed && available?.includes(time) && !locked;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canApprove) onConfirm(time, true);
  }
  function refreshAlternatives() {
    setTime('');
    setAgreed(false);
    setAttempt((value) => value + 1);
  }

  return <div className="visit-form">
    <h3>{t("Review treatment request for")} <bdi>{request.patient_name}</bdi></h3>
    {request.contact_phone?.trim() ? <p>{t("Contact phone")} <bdi dir="ltr">{request.contact_phone}</bdi></p> : <p>{t("No authorized contact phone is recorded.")}</p>}
    <p>{t("Call the patient before choosing an alternative. Keep the request pending if the patient cannot be reached or has not agreed a time.")}</p>
    {request.requested_start ? <>
      <div className="button-row">
        <button type="button" className="primary" disabled={locked}
          onClick={() => { if (request.requested_start) onConfirm(request.requested_start, false); }}>
          {t("Confirm original appointment")}
        </button>
        <button type="button" className="secondary" disabled={locked || !request.contact_phone?.trim()}
          onClick={() => { setDate(today); setOpen(true); }}>
          {t("Choose alternative appointment")}
        </button>
      </div>
      {open && <form className="visit-form" onSubmit={submit}>
        <label htmlFor="treatment-alternative-date">{t("Alternative date in")} <bdi dir="ltr">{timezone}</bdi></label>
        <input type="date" id="treatment-alternative-date" value={date} min={today} required disabled={locked}
          onChange={(event) => { setDate(event.target.value); setTime(''); setAgreed(false); }} />
        {failed ? <p role="alert">{t("Alternative times could not be loaded.")}</p> : !available ? <p>{t("Loading available times…")}</p>
          : !available.length ? <p>{t("No alternative times are available on this date.")}</p> : <>
            <label htmlFor="treatment-alternative-time">{t("Alternative time")}</label>
            <select id="treatment-alternative-time" required value={time} disabled={locked}
              onChange={(event) => { setTime(event.target.value); setAgreed(false); }}>
              <option value="">{t("Choose a time")}</option>
              {available.map((slot) => <option key={slot} value={slot}>{localTime(timezone, slot, locale)}</option>)}
            </select>
            <label className="follow-up-agreement"><input type="checkbox" checked={agreed} disabled={!time || locked}
              onChange={(event) => setAgreed(event.target.checked)} /> {t("The patient agreed to this alternative time by phone")}</label>
          </>}
        <button type="button" className="secondary" disabled={locked} onClick={refreshAlternatives}>{t("Refresh alternative times")}</button>
        <button type="submit" className="primary" disabled={!canApprove}>{t("Confirm agreed alternative")}</button>
      </form>}
    </> : <p>{t("This older request has no original slot and needs staff review. It remains pending.")}</p>}
  </div>;
}
