-- Approved copy-only changes. Preserve routine identity, permissions and all untouched branches.
-- Fail before committing if an expected literal is missing or no longer unique.
do $migration$
declare
    edit record;
    definition text;
begin
    for edit in select * from (values
        ('telegram_ui_menu()', '✨ اسأل مساعد العيادة', 'أسئلة سريعة'),
        ('telegram_ui_help(text,text)',
         $old$<b>✨ مساعد العيادة الذكي</b>\n\nأهلاً بيك في مساعد عيادة دكتور أحمد عدلو للأسنان.\nتقدر تعرف معلومات عن العيادة والخدمات وطريقة الحجز ومتابعة مواعيدك.\n\nالمحادثة الذكية هتكون متاحة قريبًا. تقدر تستخدم الأسئلة السريعة حاليًا.$old$,
         $new$<b>أسئلة سريعة</b>\n\nاختار سؤالك من الأزرار.$new$),
        ('telegram_process_one(dental_clinic.telegram_settings)',
         $old$'المحادثة الذكية هتكون متاحة قريبًا. تقدر تستخدم الأسئلة السريعة حاليًا.',$old$,
         $new$E'<b>أسئلة سريعة</b>\n\nاختار سؤالك من الأزرار.',$new$),
        ('telegram_process_one(dental_clinic.telegram_settings)',
         $old$'استخدم الأسئلة السريعة أو اختار بدء محادثة مع المساعد.')$old$,
         $new$E'<b>✨ مساعد العيادة الذكي</b>\n\nأهلاً بيك في مساعد عيادة دكتور أحمد عدلو للأسنان.\nتقدر تعرف معلومات عن العيادة والخدمات وطريقة الحجز ومتابعة مواعيدك.\n\nاستخدم الأسئلة السريعة أو اختار بدء محادثة مع المساعد.')$new$),
        ('telegram_process_booking(dental_clinic.telegram_settings)',
         'طلبك لسه في انتظار تأكيد الاستقبال. الحجز المؤقت مدته 10 دقايق، والطلب بيفضل للمراجعة بعد انتهاء الحجز المؤقت.',
         'طلبك في انتظار تأكيد الاستقبال. بنحتفظ بالوقت مؤقتًا لمدة ١٠ دقايق. لو الحجز المؤقت انتهى، طلبك يفضل عند الاستقبال للمراجعة لحد ٢٤ ساعة من وقت إرساله.'),
        ('telegram_process_booking(dental_clinic.telegram_settings)',
         $old$reply := 'استخدم أزرار الشاشة الحالية عشان تكمّل.';$old$,
         $new$reply := case when active_booking then 'كمّل من أزرار آخر رسالة فيها اختيارات الحجز. لو عايز تخرج من الخطوات دي، اضغط الزر اللي تحت.'
                              else 'استخدم أزرار الشاشة الحالية عشان تكمّل.' end;$new$),
        ('materialize_notice(uuid,timestamptz)', 'طلب العلاج لم يتم تأكيده', 'الاستقبال ما وافقش على طلب العلاج'),
        ('materialize_notice(uuid,timestamptz)',
         $old$تم تحرير الحجز المؤقت</b>\n\nطلب العلاج لسه في انتظار مراجعة الاستقبال.$old$,
         $new$انتهى الحجز المؤقت للوقت</b>\n\nطلب العلاج لسه عند الاستقبال للمراجعة.$new$)
    ) as changes(signature, original, revised)
    loop
        definition := pg_catalog.pg_get_functiondef(('dental_clinic.' || edit.signature)::regprocedure);
        if array_length(string_to_array(definition, edit.original), 1) is distinct from 2 then
            raise exception 'Unexpected Telegram template in %', edit.signature;
        end if;
        execute replace(definition, edit.original, edit.revised);
    end loop;
end
$migration$;
