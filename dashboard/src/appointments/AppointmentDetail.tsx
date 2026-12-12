import { useLocale } from '../locale';
import { useEffect, useState } from 'react';
import { appointmentCheckIn, ClinicError, clinicDate, clinicTime, readAppointment } from '../data/clinic';
import type { ClinicClient } from '../data/supabase';
import type { AppointmentRow, StaffRole, Transition } from '../data/types';
import { useScopedRefresh } from '../data/useScopedRefresh';
import { VisitDetail } from '../visits/VisitDetail';
import { FollowUpForm } from './FollowUpForm';
import { PatientPhone } from './PatientPhone';

export const statusLabels = {
  confirmed: 'Confirmed', checked_in: 'Checked in', in_progress: 'In progress',
  completed: 'Completed', cancelled: 'Cancelled', no_show: 'No show',
} as const;

type Props = {
  client: ClinicClient;
  id: string;
  role: StaffRole;
  staffId: string;
  timezone?: string;
  revision: number;
  locked: boolean;
  onSubmit: (appointment: AppointmentRow, change: Transition) => void;
  onBookFollowUp: (sourceId: string, serviceId: string, startsAt: string) => void;
  onAccessError: () => void;
};

export function AppointmentDetail({ client, id, role, staffId, timezone, revision, locked, onSubmit, onBookFollowUp, onAccessError }: Props) {
  const { t, locale } = useLocale();
  const [appointment, setAppointment] = useState<AppointmentRow | null>();
  const [failed, setFailed] = useState(false);
  const [loadedRevision, setLoadedRevision] = useState<number>();
  const [checkInTick, refreshCheckIn] = useState(0);
  const actionsLocked = locked || failed || loadedRevision !== revision;
  const checkIn = role === 'receptionist' && appointment?.status === 'confirmed'
    ? appointmentCheckIn(appointment.starts_at) : undefined;
  const nextCheckInChange = checkIn?.nextAt;

  useEffect(() => {
    if (nextCheckInChange === undefined) return;
    const delay = Math.max(1, Math.min(nextCheckInChange - Date.now(), 24 * 60 * 60_000));
    const timer = window.setTimeout(() => refreshCheckIn((value) => value + 1), delay);
    return () => window.clearTimeout(timer);
  }, [checkInTick, nextCheckInChange]);

  useScopedRefresh(client, `${id}:${revision}`, async (signal) => {
    try {
      const row = await readAppointment(client, id, signal);
      if (signal.aborted) return;
      setAppointment(row);
      setLoadedRevision(revision);
      setFailed(false);
    } catch (error) {
      if (signal.aborted) return;
      setFailed(true);
      if (error instanceof ClinicError && error.kind === 'authorization') {
        setAppointment(undefined);
        onAccessError();
      }
    }
  });

  return <section className={role === 'doctor' ? 'panel detail doctor-detail' : 'panel detail'} aria-labelledby="appointment-title">
    <header className="panel-heading">
      <div><h2 id="appointment-title" tabIndex={-1}>{t("Appointment details")}</h2></div>
      <a className="text-button" href="#/" aria-label={t('Close appointment details')}>{t("Close")}</a>
    </header>
    {failed && <p className="feedback warning" role="alert">{t("Appointment details could not be refreshed.")}</p>}
    {appointment === undefined ? (!failed && <p className="empty" role="status">{t("Loading appointment…")}</p>)
      : appointment === null ? <p className="empty">{t("Appointment unavailable.")}</p>
      : <>
        <div className="patient-detail">
          <div className="patient-detail-heading">
            <h3><bdi>{appointment.patient?.name ?? t("Patient unavailable")}</bdi></h3>
            <span className="badge" data-status={appointment.status}>{t(statusLabels[appointment.status])}</span>
          </div>
          <dl className="facts">
            <div><dt>{t("Service")}</dt><dd><bdi>{appointment.service?.name ?? t("Unavailable")}</bdi></dd></div>
            <div><dt>{t("Date")}</dt><dd>{timezone ? clinicDate(timezone, appointment.starts_at, locale) : t("Timezone unavailable")}</dd></div>
            <div><dt>{t("Time")}</dt><dd>{timezone
              ? [appointment.starts_at, appointment.ends_at].map((time) => clinicTime(timezone, time, locale)).join(' – ')
              : t("Timezone unavailable")}</dd></div>
          </dl>
          <dl className="appointment-reference">
            <dt>{t("Appointment ID")}</dt><dd><bdi dir="ltr">{appointment.id}</bdi></dd>
          </dl>
        </div>
        {checkIn && <div className="visit-form">
          {checkIn.kind === 'late' && <p className="feedback warning" id="check-in-window" role="status">
            {t("The scheduled start has passed. Check-in is still allowed today.")}
          </p>}
          {checkIn.kind === 'early' && <p id="check-in-window">{t("Check-in opens 60 minutes before the appointment.")}</p>}
          {checkIn.kind === 'other-day' && <p id="check-in-window">{t("Check-in is only available on the appointment date in Cairo.")}</p>}
          <button className="primary" aria-describedby={checkIn.kind === 'open' ? undefined : 'check-in-window'}
            disabled={actionsLocked || checkIn.kind === 'early' || checkIn.kind === 'other-day'}
            onClick={() => onSubmit(appointment, { p_status: 'checked_in', p_medical_summary: null })}>{t("Check in")}</button>
        </div>}
        {role === 'receptionist' && appointment.status === 'confirmed' && <form className="visit-form" key={appointment.id}
          onSubmit={(event) => {
            event.preventDefault();
            const reason = String(new FormData(event.currentTarget).get('reason')).trim();
            if (reason && !actionsLocked) onSubmit(appointment, { p_status: 'cancelled', p_reason: reason });
          }}>
          <label>{t("Internal cancellation reason")} <input name="reason" dir="auto" required maxLength={500}
            disabled={actionsLocked} /></label>
          <button className="secondary" disabled={actionsLocked}>{t("Cancel appointment")}</button>
          {Date.parse(appointment.starts_at) < Date.now() && <button type="button" className="secondary"
            disabled={actionsLocked}
            onClick={() => onSubmit(appointment, { p_status: 'no_show' })}>{t("Mark no show")}</button>}
        </form>}
        {role === 'receptionist' && <PatientPhone key={appointment.patient_id} patient={appointment.patient_id}
          client={client} locked={actionsLocked} onAccessError={onAccessError} />}
        {role === 'receptionist' && appointment.status === 'completed' && timezone &&
          <FollowUpForm client={client} timezone={timezone} revision={revision} locked={actionsLocked}
            onConfirm={(service, start) => onBookFollowUp(appointment.id, service, start)} onAccessError={onAccessError} />}
        {(role === 'doctor' || appointment.status === 'completed') && <VisitDetail client={client} appointment={appointment}
          doctorId={role === 'doctor' ? staffId : undefined} locked={actionsLocked}
          revision={revision} onSubmit={(change) => onSubmit(appointment, change)} onAccessError={onAccessError} />}
      </>}
  </section>;
}
