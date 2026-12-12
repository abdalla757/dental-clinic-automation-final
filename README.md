# Dental Clinic Automation

Academic MVP for a single-dentist, single-chair clinic. Patients register and manage bookings in Telegram. Receptionists and the dentist operate an Arabic-first staff dashboard with right-to-left layout and an English switch.

## Architecture

```text
Telegram -> protected n8n ingress -> durable Supabase receipt
                                       |
                               n8n processing and delivery -> Telegram
                                       |
Doctor and reception dashboard -> Supabase Auth, RLS and PostgreSQL RPCs
                                       |
                    Approved clinic facts -> administrative assistant
```

Supabase is the source of truth. Booking and treatment approval reserve the chair atomically and use idempotency keys. Treatment requests are distinct from confirmed visits. Staff permissions are enforced by database policy and RPCs. Telegram message delivery is recorded separately from booking outcomes.

The package contains the full React/TypeScript dashboard, 24 ordered migrations, and ten inactive n8n definitions: ingress, worker, six keyboard delivery subworkflows, error handler, and administrative assistant. The assistant uses Mistral Nemo through OpenRouter. Its prompt, output constraints, and validation are in [the assistant workflow](workflows/telegram-assistant-worker.json). It answers administrative questions from doctor-published facts and uses a deterministic fallback. It does not make booking decisions or provide medical advice.

## Local setup

1. Provision a disposable Supabase project or local Supabase stack. Apply [all 24 migrations](supabase/migrations) in filename order using the migration runner. Create synthetic Auth users and assign active doctor and reception roles in clinic staff. Configure a clinic schedule and eligible services for synthetic testing.
2. Use Node.js 24. In `dashboard/`, copy `.env.example` to `.env.local`. Set the target Supabase URL and publishable key. The dashboard uses the signed-in staff account and RLS. Keep service-role and database credentials out of the browser environment.

   ```sh
   cd dashboard
   npm ci
   npm run typecheck
   npm run build
   npm run dev
   ```

3. Use n8n 2.48.8 for the supplied exports. Import the ten workflow JSON files inactive and keep the original workflow IDs where available. If the instance changes the IDs, remap the worker's six Execute Workflow references and each workflow's Error Workflow setting. The [binding matrix](workflows/credential-bindings.example.json) is documentation and should not be imported. Bind private Telegram, restricted PostgreSQL, local collector header, and OpenRouter credentials in n8n. Keep the separate assistant database role scoped to the assistant RPCs.
4. Verify the configured bot and webhook in a disposable environment. Use HTTPS and authenticated ingress, keep the raw origin private, and run one effective worker. Publish the clinic knowledge through an active doctor's authenticated RPC session before enabling the assistant. The exports retain references to the optional local diagnostics collector. Configure its private endpoint and Header Auth for monitoring acceptance. Leave operator dispatch off until its destination is reviewed. Start with synthetic identities and keep the assistant off until its credentials, approved facts and provider privacy controls are in place.

## Verified scope

| Surface | Evidence and limits |
| --- | --- |
| Real Telegram and protected dashboard | A restricted production exam booking was confirmed through the real bot, appeared under My Appointments, and appeared in the live dashboard. The last recorded production runtime subsequently stopped and the webhook route returned HTTP 502. This submission does not assert current production availability. |
| Integrated academic demonstration | Existing isolated evidence covers treatment approval, staff views, visit and linked follow-up, a synthetic operator alert and an assistant response. Telegram and model delivery used emulators. |
| Database | The isolated rehearsal verified the 24-version migration ledger, preserved existing privileges and booking data, and checked the new monitoring permissions. |
| AI provider | One separately recorded synthetic OpenRouter smoke request passed. The assistant was not activated or verified through the production Telegram bot. No live end-to-end claim is made for the assistant or private operator alerts. |

See [verification evidence](evidence/) and the [academic submission ZIP](Dental-Clinic-Academic-Submission.zip). The ZIP is a public-safe copy of the source and selected evidence. The screenshots are historical interface captures using synthetic fixtures.

[Doctor dashboard in Arabic](screenshots/doctor-arabic-desktop.png) · [Reception dashboard on mobile](screenshots/reception-arabic-mobile.png)
