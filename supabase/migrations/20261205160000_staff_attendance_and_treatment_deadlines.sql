-- Keep the check deterministic for boundary tests and hide it from API callers.
create function dental_clinic.check_in_allowed(p_start timestamptz, p_now timestamptz)
returns boolean language sql stable set search_path = '' as $$
    select (p_start at time zone 'Africa/Cairo')::date = (p_now at time zone 'Africa/Cairo')::date
       and p_now >= p_start - interval '60 minutes'
$$;
revoke all on function dental_clinic.check_in_allowed(timestamptz,timestamptz)
    from public,anon,authenticated,service_role;

create or replace function dental_clinic.transition_appointment_with_reason(p_key uuid, p_appt uuid, p_status text, p_summary text, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
    actor_role text := dental_clinic.staff_role();
    appt public.clinic_appointments%rowtype;
    previous uuid;
    at_time timestamptz;
begin
    if p_status in ('checked_in', 'cancelled', 'no_show') then
        if actor_role is distinct from 'receptionist' then
            raise exception using errcode = '42501', message = 'receptionist_required';
        end if;
    elsif p_status in ('in_progress', 'completed') then
        if actor_role is distinct from 'doctor' then
            raise exception using errcode = '42501', message = 'doctor_required';
        end if;
    else
        raise exception using errcode = '22023', message = 'invalid_appointment_transition';
    end if;
    if p_status = 'completed' and (p_summary is null or p_summary collate pg_catalog."default" !~ '[^[:space:]]') then
        raise exception using errcode = '22023', message = 'medical_summary_required';
    elsif p_status <> 'completed' and p_summary is not null then
        raise exception using errcode = '22023', message = 'summary_only_on_completion';
    end if;
    previous := dental_clinic.begin_operation('transition_appointment', p_key, case when p_reason is null then jsonb_build_array(p_appt,p_status,p_summary) else jsonb_build_array(p_appt,p_status,p_summary,p_reason) end);
    if previous is not null then
        return previous;
    end if;
    if p_status='cancelled' and (p_reason is null or length(p_reason)>500 or p_reason !~ '[^[:space:]]') then
        raise exception using errcode='22023',message='cancellation_reason_required';
    elsif p_status<>'cancelled' and p_reason is not null then
        raise exception using errcode='22023',message='reason_only_on_cancellation';
    end if;
    at_time := dental_clinic.lock_schedule();
    select * into appt from public.clinic_appointments where id = p_appt for update;
    if not found or not (
        (appt.status = 'confirmed' and p_status in ('checked_in', 'cancelled', 'no_show')) or
        (appt.status = 'checked_in' and p_status = 'in_progress') or
        (appt.status = 'in_progress' and p_status = 'completed')
    ) then
        raise exception using errcode = '22023', message = 'invalid_appointment_transition';
    end if;
    if p_status = 'checked_in' and not dental_clinic.check_in_allowed(appt.starts_at, at_time) then
        raise exception using errcode = '22023', message = 'check_in_outside_window';
    end if;
    -- Only guard new starts. Staff can still complete any existing active visit.
    if p_status = 'in_progress' and exists (
        select 1 from public.clinic_appointments where status = 'in_progress'
    ) then
        raise exception using errcode = '22023', message = 'another_visit_in_progress';
    end if;
    if p_status='no_show' and at_time<=appt.starts_at then
        raise exception using errcode='22023',message='appointment_has_not_started';
    end if;
    if p_status = 'completed' then
        insert into public.clinic_visit_records(appointment_id, doctor_id, medical_summary, completed_at)
            values (p_appt, auth.uid(), p_summary, at_time);
    elsif p_status in ('cancelled', 'no_show') then
        update dental_clinic.chair_claims set released_at = at_time where appointment_id = p_appt and released_at is null;
        if p_status = 'cancelled' then
            perform dental_clinic.queue_notification(p_appt, appt.patient_id, 'appointment_cancelled');
        end if;
    end if;
    update public.clinic_appointments set status=p_status,cancellation_reason=case when p_status='cancelled' then p_reason else cancellation_reason end where id=p_appt;
    return dental_clinic.finish_operation('transition_appointment', p_key, p_appt);
end
$$;

create or replace function dental_clinic.confirm_treatment_approval(
    p_key uuid, p_request uuid, p_start timestamptz, p_alternative boolean, p_patient_agreed boolean
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
    request_row public.clinic_treatment_requests%rowtype;
    fingerprint jsonb := jsonb_build_array(p_request, extract(epoch from p_start));
    appointment uuid;
    at_time timestamptz;
    slot tstzrange;
begin
    if dental_clinic.staff_role() is distinct from 'receptionist' then
        raise exception using errcode = '42501', message = 'receptionist_required';
    end if;
    if p_alternative then
        if p_patient_agreed is not true then
            raise exception using errcode = '22023', message = 'patient_agreement_required';
        end if;
        fingerprint := fingerprint || jsonb_build_array('agreed_alternative');
    end if;

    -- Use the same namespace for both paths and retain the original fingerprint.
    appointment := dental_clinic.begin_operation('approve_treatment', p_key, fingerprint);
    if appointment is not null then
        return appointment;
    end if;

    at_time := dental_clinic.lock_schedule();
    perform dental_clinic.release_expired_holds(at_time);
    select * into request_row from public.clinic_treatment_requests where id = p_request for update;
    if not found or request_row.status <> 'pending_approval' or request_row.created_at <= at_time - interval '24 hours' then
        raise exception using errcode = '22023', message = 'pending_treatment_request_required';
    end if;
    if request_row.requested_start is null then
        raise exception using errcode = '22023', message = 'original_treatment_slot_required';
    end if;
    if p_alternative then
        if p_start is not distinct from request_row.requested_start then
            raise exception using errcode = '22023', message = 'different_treatment_slot_required';
        end if;
        if not exists (
            select 1 from public.clinic_patients
            where id = request_row.patient_id and dental_clinic.normalize_phone(contact_phone) is not null
        ) then
            raise exception using errcode = '22023', message = 'invalid_contact_phone';
        end if;
    elsif p_start is distinct from request_row.requested_start then
        raise exception using errcode = '22023', message = 'original_treatment_slot_required';
    end if;

    perform dental_clinic.check_booking_obligation(request_row.patient_id,'treatment',at_time,p_request);
    slot := dental_clinic.require_slot(p_start, dental_clinic.service_duration(request_row.service_id, 'treatment'),
        at_time, p_request);
    -- Transfer the original hold only after validation, within the same transaction.
    update dental_clinic.chair_claims set released_at = at_time
        where treatment_request_id = p_request and released_at is null;
    appointment := dental_clinic.reserve_appointment(request_row.patient_id, request_row.service_id, p_request, slot);
    update public.clinic_treatment_requests set status = 'approved', approved_at = at_time, approved_by = auth.uid()
        where id = p_request;
    return dental_clinic.finish_operation('approve_treatment', p_key, appointment);
end
$$;

create or replace function dental_clinic.telegram_ui_records(
    p_patient uuid,p_zone text,p_now timestamptz,p_page integer,p_history boolean
) returns table(message text,buttons jsonb) language sql stable set search_path = '' as $$
  with records as (
    select a.id,a.starts_at stamp,s.name,false is_request,
      case a.status when 'confirmed' then 'مؤكد' when 'checked_in' then 'تم تسجيل الوصول'
        when 'in_progress' then 'الزيارة جارية' when 'completed' then 'مكتمل'
        when 'cancelled' then 'ملغي' when 'no_show' then 'لم يحضر' end label,
      case when not p_history and s.kind='examination' and a.source_appointment_id is null
        then 'xm:' || replace(a.id::text,'-','') || ':' || a.schedule_revision end manage
    from public.clinic_appointments a join public.clinic_services s on s.id=a.service_id
    where a.patient_id=p_patient and p_history=(a.status in ('completed','cancelled','no_show'))
    union all
    select r.id,r.requested_start,s.name,true,
      case r.display_status when 'pending_approval' then 'في انتظار تأكيد الاستقبال'
        when 'rejected' then 'الطلب مرفوض' when 'expired' then 'انتهت مهلة الطلب'
        when 'approved' then 'تمت الموافقة على الطلب' end,null
    from (
      select request.*, case
        when request.status = 'pending_approval' and request.created_at <= p_now - interval '24 hours'
          then 'expired'
        else request.status end as display_status
      from public.clinic_treatment_requests request
      where request.patient_id = p_patient
    ) r join public.clinic_services s on s.id=r.service_id
    where (
      (not p_history and r.display_status='pending_approval') or
      (p_history and (r.display_status in ('rejected','expired') or (r.display_status='approved' and not exists (
        select 1 from public.clinic_appointments a where a.treatment_request_id=r.id and a.patient_id=p_patient)))))
  ), numbered as (
    select *,row_number() over (order by
      case when not p_history then is_request end,
      case when not p_history then stamp end asc nulls last,
      case when p_history then stamp end desc nulls last,id) number
    from records where p_history or not is_request
  ), visible as (
    select * from numbered where number between p_page*6+1 and p_page*6+6
    union all
    select *,0::bigint from records where not p_history and is_request
  ), lines as (
    select is_request,string_agg('• ' || dental_clinic.telegram_escape(left(name,100)) || ' · ' ||
      coalesce(dental_clinic.telegram_when(stamp,p_zone),'الوقت غير محدد') || E'\n  ' || label,
      E'\n' order by number,stamp,id) line
    from visible group by is_request
  ), pagination as (
    select
      case when p_page>0 then jsonb_build_array(dental_clinic.telegram_button('السابق',
        (case when p_history then 'history:' else 'bookings:' end) || (p_page-1))) else '[]'::jsonb end
      || case when exists(select 1 from numbered where number>p_page*6+6) then
        jsonb_build_array(dental_clinic.telegram_button('عرض المزيد',
          (case when p_history then 'history:' else 'bookings:' end) || (p_page+1))) else '[]'::jsonb end buttons
  )
  select concat_ws(E'\n\n',
    case when p_history then '<b>السجل السابق</b>' else '<b>📋 حجوزاتي وطلباتي</b>' end,
    (case when p_history then E'<b>المواعيد السابقة</b>\n' else E'<b>المواعيد القائمة والقادمة</b>\n' end) ||
      coalesce((select line from lines where not is_request),'مفيش مواعيد في الصفحة دي.'),
    (case when p_history then E'<b>طلبات العلاج السابقة</b>\n' else E'<b>طلبات العلاج المعلقة</b>\n' end) ||
      coalesce((select line from lines where is_request),'مفيش طلبات في الصفحة دي.')),
    coalesce((select jsonb_agg(jsonb_build_array(dental_clinic.telegram_button(
      'إدارة كشف ' || dental_clinic.telegram_date_label((stamp at time zone p_zone)::date),manage)) order by number)
      from visible where manage is not null),'[]'::jsonb)
    || case when jsonb_array_length(p.buttons)>0 then jsonb_build_array(p.buttons) else '[]'::jsonb end
    || dental_clinic.telegram_navigation(case when p_history then 'الحجوزات والطلبات الحالية' else 'عرض السجل السابق' end,
      case when p_history then 'bookings' else 'history' end)
  from pagination p
$$;
