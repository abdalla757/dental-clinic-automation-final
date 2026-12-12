import { LanguageSwitch, useLocale, type MessageKey } from './locale';
import { Component, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AppointmentDetail, statusLabels } from './appointments/AppointmentDetail';
import { useAppointmentAction } from './appointments/useAppointmentAction';
import { useFollowUpBooking } from './appointments/useFollowUpBooking';
import { Exceptions } from './appointments/Exceptions';
import { PatientLookup } from './appointments/PatientLookup';
import { useStaff } from './auth/useStaff';
import { ClinicError, clinicDate, clinicTime, readOverdueAppointments, readSchedule } from './data/clinic';
import { operatorMonitoring, type ClinicClient } from './data/supabase';
import type { AppointmentRow, StaffIdentity } from './data/types';
import { useScopedRefresh } from './data/useScopedRefresh';

function Brand() {
  const { t } = useLocale();
  return <div className="brand"><span className="brand-mark" aria-hidden="true">+</span><span>{t("Dental Clinic")}</span></div>;
}

export function App({ client }: { client: ClinicClient | null }) {
  const { t } = useLocale();
  if (!client) return <main className="login-layout">
    <section className="panel login"><div className="login-heading"><Brand /><LanguageSwitch /></div><h1>{t("Dashboard setup")}</h1>
      <p>{t("Set the Supabase project URL and a publishable key in the dashboard environment.")}</p></section>
  </main>;
  return <StaffApp client={client} />;
}

function StaffApp({ client }: { client: ClinicClient }) {
  const { t } = useLocale();
  const { access, signOut, recheck } = useStaff(client);
  const identity = access.kind === 'ready' ? access.staff.id + ':' + access.staff.role : null;
  if (access.kind === 'ready') return <StaffRenderBoundary key={identity!} client={client}
    fallback={<main className="login-layout"><p role="alert">{t("Access check unavailable")}</p>
      <button onClick={() => window.location.reload()}>{t("Retry access check")}</button></main>}>
    <Dashboard client={client} staff={access.staff} signOut={() => void signOut()} recheck={recheck} />
  </StaffRenderBoundary>;
  return <main className="login-layout">
    <section className="panel login">
      <div className="login-heading"><Brand /><LanguageSwitch /></div>
      {access.kind === 'signed-out' ? <StaffLogin client={client} />
        : access.kind === 'checking' ? <><h1>{t("Staff dashboard")}</h1><p role="status">{t("Checking access…")}</p></>
        : <>
          <h1>{access.kind === 'denied' ? t("Staff access required") : t("Access check unavailable")}</h1>
          <p role="alert">{access.kind === 'denied'
            ? t("This account has no active clinic staff assignment.")
            : t("The staff assignment could not be verified.")}</p>
          <div className="button-row">
            {access.kind === 'unavailable' && <button className="primary" onClick={recheck}>{t("Retry access check")}</button>}
            <button className="secondary" onClick={() => void signOut()}>{t("Sign out")}</button>
          </div>
        </>}
    </section>
  </main>;
}

class StaffRenderBoundary extends Component<{ client: ClinicClient; fallback: ReactNode; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {
    operatorMonitoring(this.props.client)?.renderFailure();
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function StaffLogin({ client }: { client: ClinicClient }) {
  const { t } = useLocale();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const values = new FormData(event.currentTarget);
    setPending(true);
    setFailed(false);
    try {
      const { error } = await client.auth.signInWithPassword({
        email: String(values.get('email') ?? '').trim(),
        password: String(values.get('password') ?? ''),
      });
      setFailed(Boolean(error));
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return <>
    <h1>{t("Staff sign-in")}</h1>
    <form className="login-form" onSubmit={login}>
      <label htmlFor="email">{t("Email")}</label>
      <input id="email" name="email" type="email" dir="ltr" autoComplete="username" required />
      <label htmlFor="password">{t("Password")}</label>
      <input id="password" name="password" type="password" dir="ltr" autoComplete="current-password" required />
      {failed && <p className="feedback warning" role="alert">{t("Sign-in failed. Check your credentials and try again.")}</p>}
      <button className="primary" disabled={pending}>{pending ? t("Signing in…") : t("Sign in")}</button>
    </form>
  </>;
}

function selectedAppointment() {
  return window.location.hash.match(/^#\/appointments\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)?.[1];
}

function focusSection(headingId: string) {
  const heading = document.getElementById(headingId);
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  const topbar = document.querySelector('header.topbar');
  const offset = topbar && getComputedStyle(topbar).position === 'sticky' ? topbar.getBoundingClientRect().height : 0;
  window.scrollBy({ top: heading.getBoundingClientRect().top - offset - 16, behavior: 'instant' });
}

type Schedule = Awaited<ReturnType<typeof readSchedule>> & { requestedDate?: string };

const staffSections: { id: string; label: MessageKey; receptionOnly?: boolean }[] = [
  { id: 'schedule-title', label: 'Schedule' },
  { id: 'patient-search-title', label: 'Patients' },
  { id: 'overdue-title', label: 'Overdue', receptionOnly: true },
  { id: 'treatment-queue-title', label: 'Treatment requests', receptionOnly: true },
  { id: 'exceptions-title', label: 'Exceptions', receptionOnly: true },
];

const loadingSections = [
  ['overdue-title', 'Overdue confirmed appointments'],
  ['treatment-queue-title', 'Pending treatment requests'],
  ['exceptions-title', 'Exceptions'],
] as const;

function Dashboard({ client, staff, signOut, recheck }: {
  client: ClinicClient; staff: StaffIdentity; signOut: () => void; recheck: () => void;
}) {
  const { t, locale, number } = useLocale();
  const [selected, setSelected] = useState(selectedAppointment);
  const [historyAppointment, setHistoryAppointment] = useState<string>();
  const [selectedDate, setSelectedDate] = useState<string>();
  const [schedule, setSchedule] = useState<Schedule>();
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<MessageKey | ''>('');
  const [activeSection, setActiveSection] = useState('schedule-title');
  const refresh = () => setRevision((value) => value + 1);
  const action = useAppointmentAction(client, staff, refresh, recheck);
  const followUp = useFollowUpBooking(client, refresh, recheck);
  const displayed = schedule?.requestedDate === selectedDate ? schedule : undefined;
  const scheduleDate = displayed && clinicDate(displayed.day.timezone, displayed.day.fromUtc, locale);
  const timezone = schedule?.day.timezone;
  const isToday = selectedDate === undefined || selectedDate === displayed?.today.date;
  const availableSections = staffSections.filter(({ receptionOnly }) => !receptionOnly || staff.role === 'receptionist');

  function selectDate(value?: string) {
    if (value === selectedDate) return;
    setLoading(true);
    setProblem('');
    setSelectedDate(value);
  }

  useEffect(() => {
    const navigate = () => setSelected(selectedAppointment());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  useEffect(() => {
    if (historyAppointment && historyAppointment === selected) {
      document.getElementById('appointment-title')?.focus();
      setHistoryAppointment(undefined);
    }
  }, [historyAppointment, selected]);

  useScopedRefresh(client, `${selectedDate ?? 'today'}:${revision}`, async (signal) => {
    try {
      const result = await readSchedule(client, signal, selectedDate);
      if (signal.aborted) return;
      setSchedule({ ...result, requestedDate: selectedDate });
      setProblem('');
    } catch (error) {
      if (signal.aborted) return;
      const kind = error instanceof ClinicError ? error.kind : 'unavailable';
      if (kind === 'authorization' || kind === 'configuration') {
        setSchedule(undefined);
        if (kind === 'authorization' || schedule) recheck();
      }
      setProblem(kind === 'authorization' ? 'Schedule access could not be verified.'
        : kind === 'configuration' ? 'The clinic timezone is unavailable.' : 'The schedule could not be refreshed.');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  });

  return <>
    <header className="topbar"><div className="shell topbar-content">
      <Brand />
      <nav className="staff-nav" aria-label={t("Staff workspace")}>
        {availableSections.map(({ id, label }) => <button type="button" key={id}
          aria-current={activeSection === id ? 'location' : undefined}
          onClick={() => focusSection(id)}>{t(label)}</button>)}
      </nav>
      <div className="staff-menu">
        <span className="role-badge">{staff.role === 'doctor' ? t("Doctor") : t("Receptionist")}</span>
        <LanguageSwitch />
        <button className="text-button" onClick={signOut}>{t("Sign out")}</button>
      </div>
    </div></header>
    <main className="shell workspace" onFocusCapture={(event) => {
      for (let section = event.target.closest('section'); section; section = section.parentElement?.closest('section') ?? null) {
        const id = section.getAttribute('aria-labelledby');
        if (id && staffSections.some((item) => item.id === id)) {
          setActiveSection(id);
          break;
        }
      }
    }}>
      <div className="workspace-heading">
        <div><h1>{isToday ? t("Today’s appointments") : scheduleDate ? t('Appointments for {date}', { date: scheduleDate }) : t("Appointments")}</h1>
          {displayed && <p className="date">{isToday && <>{scheduleDate} <span>·</span> </>}<bdi dir="ltr">{displayed.day.timezone}</bdi></p>}</div>
        <div className="schedule-controls">
          <label htmlFor="schedule-date">{t("Schedule date")}</label>
          <input id="schedule-date" type="date" value={selectedDate ?? schedule?.today.date ?? ''}
            onChange={(event) => selectDate(event.currentTarget.value || undefined)} />
          <button className="secondary" disabled={selectedDate === undefined} onClick={() => selectDate()}>{t("Today")}</button>
          <button className="secondary" disabled={loading} onClick={refresh}>{t("Refresh schedule")}</button>
        </div>
      </div>
      {action.notice && <p className="feedback" role="status">{t(action.notice)}</p>}
      {action.pending && !action.busy && <div className="retry">
        <a href={'#/appointments/' + action.pending.args.p_appointment_id}>{t("Open pending appointment")}</a>
        <button className="secondary" onClick={action.retry}>{t("Retry same request")}</button>
      </div>}
      {action.busy && <p className="feedback" role="status">{t("Saving appointment…")}</p>}
      {followUp.notice && <p className="feedback" role="status">{t(followUp.notice)}
        {followUp.booked && <> <a href={'#/appointments/' + followUp.booked}>{t("Open follow-up appointment")}</a></>}
      </p>}
      {followUp.pending && !followUp.busy && <div className="retry">
        <a href={'#/appointments/' + followUp.pending.p_source_appointment_id}>{t("Open source appointment")}</a>
        <button className="secondary" onClick={followUp.retry}>{t("Retry same follow-up request")}</button>
      </div>}
      {followUp.busy && <p className="feedback" role="status">{t("Confirming follow-up…")}</p>}
      <div className={selected ? 'workspace-grid split' : 'workspace-grid overview'}>
        {selected && <AppointmentDetail key={selected} client={client} id={selected} role={staff.role} staffId={staff.id}
          timezone={timezone} revision={revision} locked={action.busy || followUp.busy || Boolean(action.pending || followUp.pending)}
          onSubmit={action.submit} onBookFollowUp={followUp.submit} onAccessError={recheck} />}
        <section className="panel schedule" aria-labelledby="schedule-title" aria-busy={loading}>
          <header className="panel-heading"><h2 id="schedule-title">{t("Clinic schedule")}</h2>
            {displayed && <span className="count">{t('{count} appointments', { count: number(displayed.appointments.length) })}</span>}</header>
          {problem && <p className="feedback warning" role="alert">{t(problem)}</p>}
          {!displayed ? (!problem && <p className="empty" role="status">{t("Loading schedule…")}</p>)
            : displayed.appointments.length === 0 ? <p className="empty">{isToday ? t("No appointments today.") : t("No appointments for this date.")}</p>
            : <div className="table-scroll"><table>
              <thead><tr><th scope="col">{t("Time")}</th><th scope="col">{t("Patient")}</th><th scope="col">{t("Status")}</th></tr></thead>
              <tbody>{displayed.appointments.map((appointment) => <tr key={appointment.id}
                className={staff.role === 'doctor' && appointment.status === 'checked_in' ? 'arrival' : undefined}>
                <td className="time">{clinicTime(displayed.day.timezone, appointment.starts_at, locale)}</td>
                <td><a href={'#/appointments/' + appointment.id} aria-current={appointment.id === selected ? 'page' : undefined}>
                  <bdi>{appointment.patient?.name ?? t("Patient unavailable")}</bdi>
                </a><span className="service"><bdi>{appointment.service?.name}</bdi></span></td>
                <td><span className="badge" data-status={appointment.status}>{t(statusLabels[appointment.status])}</span></td>
              </tr>)}</tbody>
            </table></div>}
        </section>
        <PatientLookup client={client} timezone={timezone} revision={revision}
          onAccessError={recheck} onOpenAppointment={setHistoryAppointment} />
      </div>
      {staff.role === 'receptionist' && timezone && <div className="reception-workspace">
        <OverdueAppointments client={client} timezone={timezone} revision={revision}
          selected={selected} onAccessError={recheck} />
        <Exceptions client={client} timezone={timezone} revision={revision}
          refreshSchedule={refresh} onAccessError={recheck} />
      </div>}
      {staff.role === 'receptionist' && !timezone && <div className="reception-workspace">
        {loadingSections.map(([id, label]) => <section key={id} className="panel" aria-labelledby={id}>
          <header className="panel-heading"><h2 id={id}>{t(label)}</h2></header>
          <p className="empty" role="status">{problem ? t(problem) : t("Loading schedule…")}</p>
        </section>)}
      </div>}
    </main>
  </>;
}

function OverdueAppointments({ client, timezone, revision, selected, onAccessError }: {
  client: ClinicClient; timezone: string; revision: number; selected?: string; onAccessError: () => void;
}) {
  const { t, locale } = useLocale();
  const [appointments, setAppointments] = useState<AppointmentRow[]>();
  const [failed, setFailed] = useState(false);

  useScopedRefresh(client, revision, async (signal) => {
    try {
      const rows = await readOverdueAppointments(client, signal);
      if (signal.aborted) return;
      setAppointments(rows);
      setFailed(false);
    } catch (error) {
      if (signal.aborted) return;
      setFailed(true);
      if (error instanceof ClinicError && error.kind === 'authorization') {
        setAppointments(undefined);
        onAccessError();
      }
    }
  });

  return <section className={appointments?.length ? 'panel overdue attention-panel' : 'panel overdue'}
    aria-labelledby="overdue-title" aria-busy={!appointments && !failed}>
    <header className="panel-heading"><h2 id="overdue-title">{t("Overdue confirmed appointments")}</h2></header>
    {failed && <p className="feedback warning" role="alert">{t("Overdue appointments could not be loaded.")}</p>}
    {!appointments ? (!failed && <p className="empty" role="status">{t("Loading overdue appointments…")}</p>)
      : appointments.length === 0 ? <p className="empty">{t("No overdue confirmed appointments.")}</p>
      : <div className="table-scroll"><table>
        <thead><tr><th scope="col">{t("Appointment date and time")}</th><th scope="col">{t("Patient")}</th></tr></thead>
        <tbody>{appointments.map((appointment) => <tr key={appointment.id}>
          <td className="time">{clinicDate(timezone, appointment.starts_at, locale)} · {clinicTime(timezone, appointment.starts_at, locale)}</td>
          <td><a href={'#/appointments/' + appointment.id} aria-current={appointment.id === selected ? 'page' : undefined}>
            <bdi>{appointment.patient?.name ?? t("Patient unavailable")}</bdi>
          </a><span className="service"><bdi>{appointment.service?.name}</bdi></span></td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}
