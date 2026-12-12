import { useLocale } from '../locale';
import { useEffect, useState, type FormEvent } from 'react';
import { clinicDay, ClinicError, clinicTime, readFollowUpServices, readFollowUpSlots } from '../data/clinic';
import type { ClinicClient } from '../data/supabase';

export function FollowUpForm({ client, timezone, revision, locked, onConfirm, onAccessError }: {
  client: ClinicClient;
  timezone: string;
  revision: number;
  locked: boolean;
  onConfirm: (serviceId: string, startsAt: string) => void;
  onAccessError: () => void;
}) {
  const { t, locale, number } = useLocale();
  const [open, setOpen] = useState(false);
  const [service, setService] = useState('');
  const [date, setDate] = useState('');
  const [selected, setSelected] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [services, setServices] = useState<Awaited<ReturnType<typeof readFollowUpServices>>>();
  const [slots, setSlots] = useState<{ service: string; date: string; revision: number; values: string[] }>();
  const [catalogError, setCatalogError] = useState(false);
  const [slotsError, setSlotsError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const today = clinicDay(timezone).date;
  const currentSlots = date >= today && slots?.service === service && slots.date === date && slots.revision === revision
    ? slots.values : undefined;
  const canConfirm = !locked && agreed && currentSlots?.includes(selected);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setCatalogError(false);
    readFollowUpServices(client, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setServices(rows);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setCatalogError(true);
      if (error instanceof ClinicError && error.kind === 'authorization') onAccessError();
    });
    return () => controller.abort();
  }, [client, open, attempt, onAccessError]);

  useEffect(() => {
    if (!open || !service || !date || date < today) return;
    const controller = new AbortController();
    setSlotsError(false);
    setSlots(undefined);
    setSelected('');
    setAgreed(false);
    readFollowUpSlots(client, service, date, controller.signal).then((values) => {
      if (!controller.signal.aborted) setSlots({ service, date, revision, values });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setSlotsError(true);
      if (error instanceof ClinicError && error.kind === 'authorization') onAccessError();
    });
    return () => controller.abort();
  }, [client, service, date, today, revision, open, attempt, onAccessError]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canConfirm) return;
    onConfirm(service, selected);
  }

  if (!open) return <button className="primary" disabled={locked}
    onClick={() => { setOpen(true); setDate(today); }}>{t("Book follow-up")}</button>;
  return <form className="visit-form" onSubmit={submit}>
    <h3>{t("Book follow-up")}</h3>
    {catalogError ? <p role="alert">{t("Services could not be loaded.")}</p> : !services ? <p role="status">{t("Loading services…")}</p>
      : !services.length ? <p>{t("No active services.")}</p> : <>
        <label htmlFor="follow-up-service">{t("Service")}</label>
        <select id="follow-up-service" required value={service} disabled={locked}
          onChange={(event) => { setService(event.target.value); setSelected(''); setAgreed(false); }}>
          <option value="">{t("Choose a service")}</option>
          {services.map((row) => <option key={row.id} value={row.id} dir="auto">{row.name} ({t('{count} min', { count: number(row.duration_minutes) })})</option>)}
        </select>
        <label htmlFor="follow-up-date">{t("Date in")} <bdi dir="ltr">{timezone}</bdi></label>
        <input id="follow-up-date" type="date" min={today} required value={date} disabled={locked}
          onChange={(event) => { setDate(event.target.value); setSelected(''); setAgreed(false); }} />
      </>}
    {service && date >= today && (slotsError ? <p role="alert">{t("Available times could not be loaded.")}</p>
      : !currentSlots ? <p role="status">{t("Loading available times…")}</p>
        : !currentSlots.length ? <p>{t("No appointments available on this date.")}</p> : <>
          <label htmlFor="follow-up-time">{t("Available time")}</label>
          <select id="follow-up-time" required value={selected} disabled={locked}
            onChange={(event) => { setSelected(event.target.value); setAgreed(false); }}>
            <option value="">{t("Choose a time")}</option>
            {currentSlots.map((slot) => <option key={slot} value={slot}>
              {clinicTime(timezone, slot, locale)} ({new Intl.DateTimeFormat(locale, {
                timeZone: timezone, timeZoneName: 'shortOffset', hour: 'numeric',
              }).formatToParts(new Date(slot)).find((part) => part.type === 'timeZoneName')?.value})
            </option>)}
          </select>
          <label className="follow-up-agreement">
            <input type="checkbox" checked={agreed} disabled={locked || !selected}
              onChange={(event) => setAgreed(event.target.checked)} />
            {t("The patient agreed to the selected service and appointment time.")}
          </label>
        </>)}
    {(catalogError || slotsError) && <button className="secondary" type="button" disabled={locked}
      onClick={() => setAttempt((value) => value + 1)}>{t("Retry loading options")}</button>}
    <button className="primary" disabled={!canConfirm}>{t("Confirm follow-up")}</button>
  </form>;
}
