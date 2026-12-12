-- Sanitized, best-effort telemetry. This runs independently of clinical RPCs.
create table dental_clinic.operator_dashboard_faults (
    reference uuid primary key default gen_random_uuid(),
    component text not null check (component in ('doctor_dashboard','reception_dashboard')),
    operation text not null check (operation in (
        'dashboard_render','staff_session','read_schedule','read_visit','read_patient',
        'read_exceptions','read_treatment','read_availability','change_appointment',
        'book_follow_up','approve_treatment','reject_treatment','correct_visit','correct_phone',
        'manage_unavailability'
    )),
    reason text not null check (reason in ('transport_unavailable','server_failure','render_failure')),
    bucket timestamptz not null,
    claimed boolean not null default false,
    unique(component,operation,reason,bucket)
);
alter table dental_clinic.operator_dashboard_faults enable row level security;
revoke all on dental_clinic.operator_dashboard_faults from public, anon, authenticated, service_role, clinic_telegram_worker;
create index operator_dashboard_faults_pending on dental_clinic.operator_dashboard_faults(bucket) where not claimed;

create function public.clinic_report_dashboard_fault(p_operation text, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
    staff text := dental_clinic.staff_role();
begin
    if staff is null or staff not in ('doctor','receptionist') then
        raise exception using errcode='42501',message='active_staff_required';
    end if;
    if p_operation is null or p_reason is null or p_operation not in (
        'dashboard_render','staff_session','read_schedule','read_visit','read_patient',
        'read_exceptions','read_treatment','read_availability','change_appointment',
        'book_follow_up','approve_treatment','reject_treatment','correct_visit','correct_phone','manage_unavailability'
    ) or p_reason not in ('transport_unavailable','server_failure','render_failure')
      or (p_operation = 'dashboard_render') is distinct from (p_reason = 'render_failure') then
        raise exception using errcode='22023',message='invalid_dashboard_fault';
    end if;
    if (staff='doctor' and p_operation in ('read_exceptions','read_treatment','book_follow_up','approve_treatment',
        'reject_treatment','correct_phone','manage_unavailability')) or (staff='receptionist' and p_operation='correct_visit') then
        raise exception using errcode='42501',message='dashboard_operation_denied';
    end if;
    insert into dental_clinic.operator_dashboard_faults(component,operation,reason,bucket)
        values (case staff when 'doctor' then 'doctor_dashboard' else 'reception_dashboard' end,
            p_operation,p_reason,date_bin(interval '10 minutes',statement_timestamp(),timestamptz '2000-01-01 UTC'))
        on conflict (component,operation,reason,bucket) do nothing;
    return found;
end
$$;
revoke all on function public.clinic_report_dashboard_fault(text,text) from public, anon, authenticated, service_role, clinic_telegram_worker;
grant execute on function public.clinic_report_dashboard_fault(text,text) to authenticated;

-- Keep reports eligible until a durable local receipt acknowledges them.
create function dental_clinic.clinic_claim_operator_dashboard_faults()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    batch jsonb;
begin
    if not exists (
        select 1 from dental_clinic.telegram_settings s
        join dental_clinic.telegram_integrations i on i.user_id=s.integration_id
        where s.database_login=session_user and i.active
    ) then
        raise exception using errcode='42501',message='active_monitor_reader_required';
    end if;
    delete from dental_clinic.operator_dashboard_faults where bucket < statement_timestamp()-interval '7 days';
    select coalesce(jsonb_agg(to_jsonb(batch_row)), '[]'::jsonb) into batch from (
        select f.reference,f.component,f.operation,f.reason from dental_clinic.operator_dashboard_faults f
        where not f.claimed order by f.bucket,f.reference limit 12
    ) batch_row;
    return batch;
end
$$;
revoke all on function dental_clinic.clinic_claim_operator_dashboard_faults() from public, anon, authenticated, service_role, clinic_telegram_worker;
grant execute on function dental_clinic.clinic_claim_operator_dashboard_faults() to clinic_telegram_worker;

create function dental_clinic.clinic_ack_operator_dashboard_faults(p_refs uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare
    changed integer;
begin
    if not exists (
        select 1 from dental_clinic.telegram_settings s
        join dental_clinic.telegram_integrations i on i.user_id=s.integration_id
        where s.database_login=session_user and i.active
    ) then
        raise exception using errcode='42501',message='active_monitor_reader_required';
    end if;
    if p_refs is null or cardinality(p_refs)>12 then
        raise exception using errcode='22023',message='invalid_monitor_ack';
    end if;
    update dental_clinic.operator_dashboard_faults set claimed=true where not claimed and reference=any(p_refs);
    get diagnostics changed = row_count;
    return changed;
end
$$;
revoke all on function dental_clinic.clinic_ack_operator_dashboard_faults(uuid[]) from public, anon, authenticated, service_role, clinic_telegram_worker;
grant execute on function dental_clinic.clinic_ack_operator_dashboard_faults(uuid[]) to clinic_telegram_worker;
