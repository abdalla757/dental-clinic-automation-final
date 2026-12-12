import { useLocale } from '../locale';
import { useEffect, useState } from 'react';
import {
  ClinicError, clinicDate, clinicTime, isPatientSearchTerm, patientHistoryPageSize,
  patientSearchLimit, patientSearchMaxLength, readPatientHistory, searchPatients,
} from '../data/clinic';
import type { ClinicClient } from '../data/supabase';
import { statusLabels } from './AppointmentDetail';
import { useScopedRefresh } from '../data/useScopedRefresh';

type Patient = Awaited<ReturnType<typeof searchPatients>>[number];
type History = Awaited<ReturnType<typeof readPatientHistory>>;
type ReadState<Row> = { kind: 'loading' | 'error' } | { kind: 'ready'; rows: Row[] };

export function PatientLookup({ client, timezone, revision, onAccessError, onOpenAppointment }: {
  client: ClinicClient;
  timezone?: string;
  revision: number;
  onAccessError: () => void;
  onOpenAppointment: (id: string) => void;
}) {
  const { t } = useLocale();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState<{ term: string }>();
  const [result, setResult] = useState<ReadState<Patient>>({ kind: 'loading' });
  const [patient, setPatient] = useState<Patient>();
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!search) return;
    const controller = new AbortController();
    searchPatients(client, search.term, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setResult({ kind: 'ready', rows });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setResult({ kind: 'error' });
      if (error instanceof ClinicError && error.kind === 'authorization') onAccessError();
    });
    return () => controller.abort();
  }, [client, search, onAccessError]);

  return <section className="panel patient-lookup" aria-labelledby="patient-search-title">
    <header className="panel-heading"><h2 id="patient-search-title">{t("Find a patient")}</h2></header>
    <div className="patient-lookup-body">
      <form className="patient-search" onSubmit={(event) => {
        event.preventDefault();
        const term = input.trim();
        if (!isPatientSearchTerm(term)) {
          setInvalid(true);
          return;
        }
        setInvalid(false);
        setPatient(undefined);
        setResult({ kind: 'loading' });
        setSearch({ term });
      }}>
        <label htmlFor="patient-search">{t("Patient name or ID")}</label>
        <input id="patient-search" type="search" dir="auto" maxLength={patientSearchMaxLength} value={input}
          autoComplete="off" aria-invalid={invalid} aria-describedby={invalid ? 'patient-search-invalid' : undefined}
          onChange={(event) => {
            setInput(event.currentTarget.value);
            setInvalid(false);
            setSearch(undefined);
            setPatient(undefined);
          }} />
        <button className="secondary">{t("Search")}</button>
      </form>
      {invalid && <p className="feedback warning" id="patient-search-invalid" role="alert">
        {t("Enter at least two characters using letters, numbers, spaces, periods, apostrophes, or hyphens.")}
      </p>}
      {search && (result.kind === 'loading' ? <p role="status">{t("Searching for patients…")}</p>
        : result.kind === 'error' ? <p className="feedback warning" role="alert">{t("Patient search failed. Try again.")}</p>
        : result.kind === 'ready' && (result.rows.length === 0 ? <p role="status">{t("No matching patients.")}</p> : <>
          <ul className="patient-matches" aria-label={t("Patient matches")}>
            {result.rows.slice(0, patientSearchLimit).map((person) => <li key={person.id}>
              <button className="secondary" aria-pressed={person.id === patient?.id} onClick={() => setPatient(person)}>
                <bdi>{person.name}</bdi> <span className="service">{t("ID ending in")} <bdi dir="ltr">{person.id.slice(-8)}</bdi></span>
              </button>
            </li>)}
          </ul>
          {result.rows.length > patientSearchLimit && <p>{t("More patients match. Refine the name or search by ID.")}</p>}
        </>))}
      {patient && timezone && <PatientHistory key={patient.id} client={client} timezone={timezone} revision={revision}
        patient={patient} onAccessError={onAccessError} onOpenAppointment={onOpenAppointment} />}
    </div>
  </section>;
}

function PatientHistory({ client, timezone, patient, revision, onAccessError, onOpenAppointment }: {
  client: ClinicClient;
  timezone: string;
  patient: Patient;
  revision: number;
  onAccessError: () => void;
  onOpenAppointment: (id: string) => void;
}) {
  const { t, locale } = useLocale();
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<ReadState<History[number]>>({ kind: 'loading' });
  const [refreshFailed, setRefreshFailed] = useState(false);

  useScopedRefresh(client, `${patient.id}:${offset}:${retry}:${revision}`, async (signal) => {
    try {
      const rows = await readPatientHistory(client, patient.id, offset, signal);
      if (signal.aborted) return;
      setResult({ kind: 'ready', rows });
      setRefreshFailed(false);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ClinicError && error.kind === 'authorization') {
        setResult({ kind: 'error' });
        onAccessError();
      } else {
        setResult((previous) => previous.kind === 'ready' ? previous : { kind: 'error' });
        setRefreshFailed(true);
      }
    }
  });

  function showPage(nextOffset: number) {
    setResult({ kind: 'loading' });
    setRefreshFailed(false);
    setOffset(nextOffset);
  }

  return <section className="patient-history" aria-labelledby="patient-history-title" aria-busy={result.kind === 'loading'}>
    <h3 id="patient-history-title">{t("Appointment history for")} <bdi>{patient.name}</bdi></h3>
    {refreshFailed && result.kind === 'ready' &&
      <p className="feedback warning" role="alert">{t("Appointment history could not be loaded.")}</p>}
    {result.kind === 'loading' ? <p role="status">{t("Loading appointment history…")}</p>
      : result.kind === 'error' ? <div className="button-row">
        <p className="feedback warning" role="alert">{t("Appointment history could not be loaded.")}</p>
        <button className="secondary" onClick={() => setRetry((count) => count + 1)}>{t("Retry history")}</button>
      </div> : result.kind === 'ready' && <>
        {result.rows.length === 0 ? <p>{t("No appointments on this page.")}</p> : <div className="table-scroll"><table>
          <thead><tr><th scope="col">{t("Date and time")}</th><th scope="col">{t("Service")}</th><th scope="col">{t("Status")}</th></tr></thead>
          <tbody>{result.rows.slice(0, patientHistoryPageSize).map((appointment) => <tr key={appointment.id}>
            <td><a href={'#/appointments/' + appointment.id} onClick={(event) => {
              if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
                onOpenAppointment(appointment.id);
              }
            }}>{clinicDate(timezone, appointment.starts_at, locale)} · {clinicTime(timezone, appointment.starts_at, locale)}</a></td>
            <td><bdi>{appointment.service?.name ?? t("Unavailable")}</bdi></td>
            <td><span className="badge" data-status={appointment.status}>{t(statusLabels[appointment.status])}</span></td>
          </tr>)}</tbody>
        </table></div>}
        {(offset > 0 || result.rows.length > patientHistoryPageSize) && <div className="button-row">
          <button className="secondary" disabled={offset === 0}
            onClick={() => showPage(offset - patientHistoryPageSize)}>{t("Previous page")}</button>
          <button className="secondary" disabled={result.rows.length <= patientHistoryPageSize}
            onClick={() => showPage(offset + patientHistoryPageSize)}>{t("Next page")}</button>
        </div>}
      </>}
  </section>;
}
