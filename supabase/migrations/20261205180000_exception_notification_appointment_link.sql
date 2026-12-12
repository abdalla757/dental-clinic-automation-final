-- Keep the existing eight-column RPC available to existing consumers.
create function public.clinic_exception_cases_v2(p_offset integer default 0)
returns table(
    kind text,id uuid,name text,phone text,service text,starts_at timestamptz,
    status text,reason text,appointment_id uuid
)
language sql stable security invoker set search_path='' as $$
    select cases.kind,cases.id,cases.name,cases.phone,cases.service,cases.starts_at,cases.status,cases.reason,
        appointment.id
    from public.clinic_exception_cases(p_offset) with ordinality as cases
    left join public.clinic_notifications as notice
        on cases.kind='notification' and notice.id=cases.id and notice.state in ('failed','uncertain')
    left join public.clinic_appointments as appointment on appointment.id=notice.appointment_id
    order by cases.ordinality
$$;

revoke all on function public.clinic_exception_cases_v2(integer) from public,anon,authenticated,service_role;
grant execute on function public.clinic_exception_cases_v2(integer) to authenticated;
