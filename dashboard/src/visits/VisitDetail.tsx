import { useLocale, type MessageKey } from '../locale';
import { useRef, useState, type FormEvent } from 'react';
import { ClinicError, correctVisit, readVisit } from '../data/clinic';
import type { ClinicClient } from '../data/supabase';
import type { AppointmentRow, Correction, Transition, VisitRecord } from '../data/types';
import { useScopedRefresh } from '../data/useScopedRefresh';

type Props = {
  client: ClinicClient;
  appointment: AppointmentRow;
  doctorId?: string;
  locked: boolean;
  revision: number;
  onSubmit: (change: Transition) => void;
  onAccessError: () => void;
};

export function VisitDetail({ client, appointment, doctorId, locked, revision, onSubmit, onAccessError }: Props) {
  const { t } = useLocale();
  const [summary, setSummary] = useState('');
  const [blank, setBlank] = useState(false);
  const [record, setRecord] = useState<VisitRecord | null>();
  const [recordError, setRecordError] = useState(false);
  const [edit, setEdit] = useState<{ summary: string; revision: number }>();
  const [pending, setPending] = useState<Correction>();
  const [saveMessage, setSaveMessage] = useState<MessageKey | ''>('');
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  useScopedRefresh(client, appointment.status === 'completed' && `${appointment.id}:${revision}:${refresh}`, async (signal) => {
    try {
      const result = await readVisit(client, appointment.id, signal);
      if (signal.aborted) return;
      setRecord(result);
      setRecordError(false);
    } catch (error) {
      if (signal.aborted) return;
      setRecordError(true);
      if (error instanceof ClinicError && error.kind === 'authorization') {
        setRecord(undefined);
        onAccessError();
      }
    }
  });

  async function saveCorrection(args: Correction) {
    if (locked || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setPending(args);
    setSaveMessage('');
    try {
      await correctVisit(client, args);
      setPending(undefined);
      setEdit(undefined);
      setSaveMessage('Medical summary corrected.');
      setRefresh((value) => value + 1);
    } catch (error) {
      const kind = error instanceof ClinicError ? error.kind : 'unavailable';
      if (kind === 'authorization') onAccessError();
      if (kind !== 'unavailable') {
        setPending(undefined);
        setEdit(undefined);
        setRefresh((value) => value + 1);
      }
      setSaveMessage(kind === 'unavailable' ? 'The result is unconfirmed. Retry the same correction.' : 'The correction could not be applied. Review the current summary.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    if (!summary.trim()) {
      setBlank(true);
      return;
    }
    onSubmit({ p_status: 'completed', p_medical_summary: summary });
  }

  if (appointment.status === 'checked_in') return <div className="visit-workspace">
    <button className="primary" disabled={locked}
      onClick={() => onSubmit({ p_status: 'in_progress', p_medical_summary: null })}>{t("Start visit")}</button>
  </div>;
  if (appointment.status === 'in_progress') return <form className="visit-form visit-workspace" onSubmit={complete}>
    <label htmlFor="medical-summary">{t("Medical summary")}</label>
    <textarea id="medical-summary" dir="auto" rows={6} value={summary} disabled={locked} required
      aria-invalid={blank} aria-describedby={blank ? 'summary-error' : undefined}
      onChange={(event) => { setSummary(event.target.value); setBlank(false); }} />
    {blank && <p id="summary-error" role="alert" className="feedback warning">{t("Enter a nonblank medical summary.")}</p>}
    <button className="primary" disabled={locked}>{t("Complete visit")}</button>
  </form>;
  if (appointment.status === 'completed') return <section className="visit-summary visit-workspace" aria-labelledby="visit-summary-title">
    <h3 id="visit-summary-title">{t("Medical summary")}</h3>
    {recordError && <p className="feedback warning" role="alert">{t("The medical summary could not be loaded.")}</p>}
    {record === undefined ? (!recordError && <p role="status">{t("Loading summary…")}</p>)
      : record ? <p className="summary-text" dir="auto">{record.medical_summary}</p> : <p>{t("No visit record available.")}</p>}
    {record && doctorId === record.doctor_id && (edit === undefined
      ? <button className="secondary" disabled={locked} onClick={() => {
        setSaveMessage('');
        setEdit({ summary: record.medical_summary, revision: record.revision });
      }}>{t("Correct medical summary")}</button>
      : <form className="visit-form" onSubmit={(event) => {
        event.preventDefault();
        if (!pending && edit.summary.trim()) void saveCorrection({ p_request_id: crypto.randomUUID(),
          p_appointment_id: appointment.id, p_expected_revision: edit.revision, p_summary: edit.summary });
      }}>
        <label htmlFor="correct-summary">{t("Corrected summary")}</label>
        <textarea id="correct-summary" dir="auto" value={edit.summary} onChange={(event) => setEdit({ ...edit, summary: event.target.value })} disabled={locked || Boolean(pending)} required />
        <button className="primary" disabled={locked || recordError || saving || Boolean(pending) || !edit.summary.trim()}>{t("Save correction")}</button>
        <button className="secondary" type="button" disabled={Boolean(pending)} onClick={() => setEdit(undefined)}>{t("Discard draft")}</button>
      </form>)}
    {pending && !saving && <button className="secondary" disabled={locked} onClick={() => void saveCorrection(pending)}>{t("Retry same correction")}</button>}
    {saveMessage && <p role="status">{t(saveMessage)}</p>}
  </section>;
  return null;
}
