# BookingAgent — Claude Code Guide

## What This Is
Multi-tenant AI voice receptionist SaaS. Small businesses get an AI agent that answers calls and books appointments 24/7. Built under the Bimbly brand (bimblyai.com).

## Vapi template assistant
- Every new shop's assistant is cloned from Vapi assistant f7e41498-1d7b-4297-866f-c070c0bdd92e, named "Bimbly template - do not delete" (TEMPLATE_ASSISTANT_ID in vapiService.js). It has no shop and no phone number. Never delete it, or signups get no AI receptionist
- It was Sams Barbershop's (a test shop, never on Stripe). That shop was deleted 2026-11-29 and its number +16475845925 released; backup in ~/Documents/bimbly-backups/sams-barbershop-2026-11-29.json. scripts/sync-vapi-assistants.js only syncs shops, so it doesn't touch the template

## Tech Stack
- Backend: Node.js 22 (pinned in .node-version, which Render uses; puppeteer 25 needs >=22.12) + Express 5
- Database: Supabase (Postgres)
- Voice AI: Vapi (Custom Tools for structured data extraction)
- SMS: Twilio
- Email: SendGrid
- Calendar: Google Calendar API
- Payments: Stripe (Checkout Sessions, two-tier pricing)
- Hosting: Render (https://bookingagent-gmo2.onrender.com)
- Frontend: React 18, bundled by esbuild when the server starts (server/dashboardBundle.js), served from /dashboard
- CI: GitHub Actions (.github/workflows/test.yml) runs npm test on every push to main and every PR, on the Node version in .node-version. Local Node must be 22+ too (supabase-js needs native WebSocket)

## Key Files
- server/index.js — only wires things together: security headers, CORS, body parsers, routers (in order), dashboard, health, startup. Exports app (tests use supertest); listens only when run directly
- server/webhookRoutes.js — POST /webhook/booking (Vapi tool calls + end-of-call report)
- server/billingRoutes.js — Stripe billing webhook, Connect webhook, handleCheckoutCompleted (provisioning), /billing/checkout|success|cancel. Mounted before express.json() (raw body)
- server/depositRoutes.js, signupRoutes.js (/signup), queueRoutes.js (/q, /line), adminOpsRoutes.js (x-admin-key endpoints); Google OAuth callback is in calendarRoutes.js
- server/jobs.js — background timers (walk-in no-shows every minute, reminders hourly). Each job only changes rows still in the state it expects (reminders are claimed before the text goes out), so two server instances never double-send
- server/log.js — use log.info/warn/error, never console.* in server/: one JSON line per message in production (level, msg, stack)
- server/bookingService.js — extractFromToolCall(), saveBooking(), findBusiness()
- server/calendarService.js — Google Calendar event creation, OAuth flow
- server/notificationService.js — SMS, email, welcome (mentions plan), internal notification, payment failure
- server/billingService.js — createCheckoutSession(businessId, email, plan), cancel, retrieve
- server/signupService.js — createBusiness() with plan support and duplicate email handling
- server/authMiddleware.js — JWT auth; accepts Authorization: Bearer header OR bimbly_session cookie
- server/authRoutes.js — Google OAuth for dashboard login/logout; split-screen login page
- server/dashboardRoutes.js — protected /api/* endpoints for dashboard
- dashboard/index.html — SPA page; the server fills in the bundle's script tag at <!-- dashboard bundle -->
- dashboard/src/NN-name.jsx — dashboard screens, one file per screen. Joined in name order into ONE scope (no imports between them), then bundled with React. Add a screen as a new numbered file; tests/unit/dashboardBundle.test.js builds it
- dashboard/style.css — dashboard design system
- vapi-system-prompt.txt — AI assistant prompt (paste into Vapi manually)

## CORS
- Configured in server/index.js using the `cors` npm package
- Allowed origins: https://bimblyai.com, https://www.bimblyai.com, http://localhost:3000, http://localhost:8080
- credentials: true, methods: GET/POST/PUT/DELETE/OPTIONS, allowedHeaders: Content-Type + Authorization
- Preflight: app.options(/(.*)/, cors(corsOptions)) — regex required for Express 5

## Availability (calls, booking page, dashboard calendar)
- server/availabilityService.js is the single source of truth for "is this time free?": opening hours (Settings → Hours; a day with nothing saved uses 09:00–18:00, same as DEFAULT_HOURS in the dashboard), not in the past, calendar_blocks (blocked time), Google Calendar busy (primary via events.list, skipping events Bimbly created; team members' calendarId via freebusy), and per-team-member bookings ("anyone" bookings still need a free member). computeDay() is pure and unit-tested; Google errors fail open
- Primary Google calendar = owner (team member #1) if any member has their own calendarId; otherwise it blocks the whole shop
- server/callTools.js: replies for the Vapi tools. checkAvailability (args: date YYYY-MM-DD/today/tomorrow, time HH:MM?, service?, preferredBarber?) returns a sentence starting with today's date; bookAppointment re-checks the slot and replies "NOT BOOKED. … closest times …" instead of saving when it's taken (fails open on errors)
- Booking page GET /api/book/:id/availability and POST /api/book/:id (409 if just taken) use the same engine

## Webhook Flow
1. Vapi calls POST /webhook/booking
2. If message.type === "tool-calls" → checkAvailability calls answered from availabilityService; bookAppointment re-checked, then extractFromToolCall() + saveBooking (now stores duration_minutes from the service)
3. If message.type === "end-of-call-report" → regex fallback extractBookingInfo(), skipped when the call used bookAppointment or a booking with that vapi_call_id exists
4. findBusiness() looks up business by phone or assistant ID
5. saveBooking() saves to Supabase bookings table
6. Send SMS to customer, email to owner, create Google Calendar event

## Phone numbers
- Signup (handleCheckoutCompleted): provisionPhoneNumber() buys a Twilio number with voiceUrl https://api.vapi.ai/twilio/inbound_call, createVapiAssistant(), then attachPhoneNumber() registers the number in Vapi (provider twilio) linked to the assistant. Without that last step calls get Twilio error 11200 (HTTP 401) and the caller hears busy
- Fix an existing shop: node scripts/attach-vapi-number.js --business <id> [--dry-run] (or --all)

## Vapi Custom Tools
- checkAvailability: created/found by name via ensureAvailabilityTool() (vapiService.js) and added to every assistant's model.toolIds by createVapiAssistant() and rebuildAndPatchVapiPrompt(). Server URL /webhook/booking
- lookupService: same pattern (ensureServiceTool(); withCallTools() attaches both tools). The prompt's SERVICES section lists names only (formatServices); the assistant calls lookupService(service) for price and length. Reply built by lookupServiceReply() in callTools.js (fuzzy match with synonyms, several matches → lists options such as stylist levels, no match → "We don't offer …")
- bookAppointment is made by code (BOOKING_TOOL in vapiService.js, 5 required fields). The hand-made dashboard tool (LEGACY_BOOKING_TOOL_ID 97f86d72…) arrived empty on 19 of 22 attempts; withCallTools() swaps it out when an assistant is synced, and ensureTool() never picks it
- saveCallerDetails {customerName, customerPhone?, specialRequests?}: the prompt has the AI call it the moment it hears the name; callMemory.rememberCaller() keeps it for the call
- ROOT CAUSE of empty bookAppointment {} (found 2026-11-29): Vapi's default model maxTokens 250 cut the call off mid-arguments (a spoken line + full booking ≈ 262 tokens). withCallTools() sets model.maxTokens ≥ MODEL_MAX_TOKENS (1000) on every new/synced assistant; all 5 assistants synced. Never lower it. The fill-from-call-memory fallback below stays as a safety net
- Empty bookAppointment calls: server/callMemory.js remembers per call the slot checkAvailability last said was free (onAvailable) and the saved caller details; fillFromCall() fills name, note, date/time/service/team member and the caller's number; incompleteBookingMessage(data, known) replies with the exact JSON to resend. Last resort after 3 attempts with only the name missing: saved as "Phone caller (name not given)"
- callMemory is stored in the call_memory table (scripts/migrations/20261129190642_create_call_memory.sql, applied 2026-11-29), so a redeploy mid-call or several Render instances keep it. All its functions are async (await them). The DB is read first on every access; if it errors or takes over 2s, the in-process copy is used, so a DB problem never breaks a call. Rows older than 2h count as empty and are pruned every 10 min. Tests use the in-process copy unless they call _setDb(fakeClient)
- Several services in one visit: names joined with " + " (splitServiceNames() in serviceMenu.js). Durations add up (serviceDuration), service_ids stores each name
- Tool descriptions live in code: scripts/sync-vapi-assistants.js runs syncToolDefinitions() (checkAvailability, lookupService, saveCallerDetails, bookAppointment) before rebuilding prompts. Use --business <id> to roll out one shop at a time
- Spoken numbers: use spokenDuration()/spokenPrice() from vapiHelpers.js in anything the AI says ("one hour and thirty minutes", "sixty-eight dollars"). Never "min"/"mins": TTS reads them literally
- Roll prompt/tool changes out to existing assistants: node scripts/sync-vapi-assistants.js [--dry-run] [--business <id>]
- Dashboard saves keep the prompt current: syncAiPrompt(businessId) in dashboardRoutes.js (rebuildAndPatchVapiPrompt from the saved shop + services; syncs for one shop run one after another so the last reads the latest data). Fired after PUT /api/business (VAPI_PROMPT_FIELDS, incl. timezone) and every service add/edit/delete/replace. The setup wizard ends with POST /api/onboarding/complete (owner only), which awaits a sync and returns { receptionistUpdated }; on a Vapi error it answers 502 and the wizard stays open with a message. The old regex patcher updateVapiAssistant and the unauthenticated POST /onboarding/complete were removed 2026-11-29
- {{currentDateTime}} in vapi-system-prompt.txt is replaced by buildSystemPrompt() with Vapi's {{"now" | date: "...", "<tz>"}} (Vapi has no currentDateTime variable; it rendered blank)
- All tools' Server URL: https://bookingagent-gmo2.onrender.com/webhook/booking. Tool definitions (names, fields, which are required) are in vapiService.js; the old hand-made tool 97f86d72… is never used

## Demo account (Framar Salon)
- demo@bimblyai.com (password sign-in), "Framar Salon", Hair Salon, Pro plan, subscription_status 'active', no Stripe. Menu and prices from framarsalon.com (lengths are estimates), 6 made-up stylists, sample bookings/clients/walk-ins with fictional 555-01xx numbers (reminder_sent true so no texts)
- Sign-in details are locked (server/lockedAccounts.js): no password change in Settings → Account, forgot-password sends nothing, reset links are refused. Email can't be changed from the app for any account. The demo mailbox doesn't receive email
- scripts/create-demo-account.js: --password '<pw>' (first run / the only way to change the demo password), --reset-data (replaces only SAMPLE rows, recognised by fictional +1416/905-555-01xx numbers; real test-call/online/dashboard bookings are kept; seeds around the shop's CURRENT hours/menu, keeps dashboard edits, sets Framar categories), --categorize, --reset-shop (details, hours, team, menu back to Framar's), --no-phone. Never buys a second number

## Clients (CRM)
- Several people can share a phone (parent and kids, couples): a client is phone AND name. DB: unique (business_id, phone, lower(btrim(name))) (scripts/migrations/20261127190627_clients_unique_phone_and_name.sql; the old unique (business_id, phone) was dropped). sameName(): equal, shorter name contained ("Sam" = "Sam Smith"), initials and word prefixes ("Alice J" = "Alice James", "Daniel" = "Daniels"); "Sam Smith" ≠ "Sam Daniels"
- server/clientService.js: ensureClient(businessId, {name, phone}) adds the customer to `clients` unless a client with the same phone digits AND the same name exists (never overwrites, never throws). Called for phone-call bookings (bookingService.upsertClient), booking page, manual dashboard bookings and walk-ins
- Phones come in many formats (+16475551234, 16475551234, 6475551234, typed). Always match with phoneKey()/phoneVariants(), never raw string equality. New clients/manual bookings store toE164() (+1XXXXXXXXXX)
- Client stats (/api/clients, /api/clients/:id, export) come from statsByClient()/bookingsByClient(): bookings matched by phone; when several clients share the phone, by name (unknown names → the earliest client). Client history: bookings for phoneVariants(phone), then only this client's share
- Backfill past customers: node scripts/backfill-clients.js [--dry-run] [--business <id>]

## Database Tables
- businesses — one row per customer business; includes Google OAuth tokens, Stripe IDs, plan, barbers
- bookings — all appointments, 16+ columns: is_new_customer, preferred_barber, service_count, callback_number, service_ids (array)
- services — service menu per business (name, price, duration_minutes, description, category, subcategory, sort_order; scripts/migrations/20261127174408_add_service_categories.sql)

## Who does each service
- services.staff_roles / staff_members (text[], scripts/migrations/20261127181230_add_service_staff.sql). Both empty = everyone. A member qualifies if their role is in staff_roles OR their name is in staff_members; several services ("A + B") need someone who does all. A setting that matches nobody is ignored
- availabilityService.eligibleMembers() → computeDay({ eligible }): "anyone" needs a free qualified member; a requested member who doesn't qualify → reason member_not_eligible. checkSlot also returns othersFree (who else is free at that time) and team (who does the service)
- checkAvailability replies name only qualified, free people ("Free at 10 AM for this service instead: Aiden Clarke (Stylist)"); the prompt says never read out the whole team
- Settings → Services: "Who does this" chips (Everyone / roles / people). Booking page: GET availability takes service ("A + B") and returns freeMembers per slot; the team dropdown lists only those

## Service categories
- server/serviceMenu.js: sortServices() (sort_order, then name; NULL last), buildMenu() groups category → sub-category → services (uncategorized last as "Other services"; a sub-category with one service shows as that service), optionLabel() strips the sub-category from the name ("Women's Cut & Finish – Senior Stylist" → "Senior Stylist"; name equal to sub-category → "Standard")
- Display only: the voice AI, bookings and availability always use the full service name. The AI prompt is unchanged (names only)
- Booking page: GET /api/book/:id/info returns services (sorted) + menu; public/book/index.html shows collapsible categories (first open, "N selected" badge). No categories → plain list as before
- Settings → Services: rows grouped under category headings; Category / Sub-category inputs (datalist of existing values) on the add and edit rows. POST /api/services puts new services at the end (sort_order max+1); PUT accepts category, subcategory, sort_order. No reorder UI yet

## Environment Variables (set in Render)
SUPABASE_URL, SUPABASE_KEY, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, SENDGRID_API_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, NODE_ENV, STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY, STRIPE_STARTER_PRICE_ID, STRIPE_PRO_PRICE_ID, STRIPE_WEBHOOK_SECRET, JWT_SECRET, RENDER_EXTERNAL_URL

## Plans file + competitor monitor (one source of truth)
- dashboard/plans.js (UMD): PLAN_ORDER, PLAN_INFO (name, who, price, teamLimit, features), EVERY_PLAN, teamLimit(). The dashboard page loads it before the app bundle (window.BimblyPlans); change plan wording/prices/limits there only
- competitor-monitor/bimbly-context.js builds Bimbly's description FROM THE CODE on every run: plans from dashboard/plans.js; SHIPPED features each claimed only while their file/pattern exists; NOT_YET_BUILT items drop out once code matching `appears` exists. When a feature ships: add a SHIPPED entry (and remove it from NOT_YET_BUILT). tests/unit/bimblyContext.test.js fails if a marker stops matching
- The daily intel prompt (index.js getAiAnalysis) and the research report tell the model everything shipped is live and must not be called missing
- Competitors: competitor-monitor/competitors.js (14 as of 2026-11-29, incl. AI receptionist products: Booksy AI receptionist, Squire Operator, Square marketplace AI receptionist, SkipCalls, DashBooking). Each: url, pricingUrl?, pages [{label, url, kind?}] for extra pages, newsQuery; `rebaselined` for home/pricing whose URL changed; fetchPages: false for sites that 403 bots (Resurva: news + research report only). The research report is told to read every listed page
- Page changes: pageCheck.checkPages() + pages.classifyPage(). competitor_snapshots keeps one row per DISTINCT version of a page; a change = a version not seen in 90 days (A/B pages flip-flop) and meaningful (≥40 chars changed or a price line). Emails/AI get the added/removed lines. Before 2026-11-29 page changes were never reported (maybeSingle() on duplicate rows → treated as new each run); duplicates removed 2026-11-30 (scripts/migrations/20261130051333_dedupe_competitor_snapshots.sql). Render fetches from the US, so pricing pages show USD; a local run shows CAD and looks like a price change

## Pricing Tiers
- Solo:    CA$39/mo  — STRIPE_SOLO_PRICE_ID (set in Render env vars)
- Starter: CA$99/mo  — STRIPE_STARTER_PRICE_ID (set in Render env vars)
- Pro:     CA$199/mo — STRIPE_PRO_PRICE_ID (set in Render env vars)
- plan field stored on businesses table ('solo' | 'starter' | 'pro', default 'solo')
- createCheckoutSession(businessId, email, plan) selects the correct Stripe price ID
- plan is stored in Stripe session metadata as a fallback

## Google Calendar
- Dashboard: Settings → Calendar → "Connect Google Calendar" → POST /api/calendar/connect returns the consent URL with state 'cal.' + JWT {businessId, purpose:'calendar-connect'} (15 min) → /auth/google/callback verifies it, stores tokens + google_calendar_email, redirects to /dashboard/?calendar=connected|cancelled|expired|failed#/settings/calendar
- server/calendarRoutes.js: GET /api/calendar/status, POST /api/calendar/connect, DELETE /api/calendar/connection (revokes at Google), GET/POST/PUT/DELETE /api/calendar/blocks, GET /api/calendar/week?start=YYYY-MM-DD
- calendar_blocks table (scripts/migrations/20261111005408_add_calendar_blocks.sql): repeat 'none'|'weekly', start_date, end_date (null = weekly with no end), weekdays 1=Mon..7=Sun, start_time/end_time (null = all day), team_member (null = whole shop), note. Routes/loaders tolerate the table not existing yet
- Calendar events are created in the shop's time zone with extendedProperties.private.bimblyBookingId
- Tokens stored per business in businesses table
- To reconnect: the shop uses Settings → Calendar in the dashboard (the old ?businessId= link was removed for security)

## Dashboard Auth
- Login page: GET /auth/dashboard/login — matches bimblyai.com design ("the book fills itself"); form left, example appointment book right (hidden on mobile)
  - Shared styles/fonts/logo for login, forgot-password and reset-password pages: server/authPageStyles.js (authHead(), LOGO)
  - Logo/favicon files served from dashboard/brand/ (copies of the website's assets)
  - Error banners: no_account, no_email, auth_failed
  - Google sign-in, email/password form, "Start your free trial" link. No testimonials or stats (none are real yet)
- Emails are stored and matched lowercase everywhere (normalizeEmail() in signupValidation.js)
- Password rules (8+, capital, number, special) apply to signup, reset-password and /api/auth/change-password
- Flow: GET /auth/dashboard/google → Google OAuth → /auth/dashboard/callback
- Callback looks up business by email, creates JWT (7d), redirects to dashboard?token=JWT
- React app reads ?token= from URL, stores in localStorage as `bimbly_token`, strips from URL
- If no matching business: redirect to /auth/dashboard/login?error=no_account
- Logout: GET /auth/logout → clears token, redirects to /auth/dashboard/login
- All /api/* routes: JWT accepted via Authorization: Bearer header (React) OR bimbly_session cookie (legacy)
- JWT payload: { businessId, email } — signed with JWT_SECRET
- Google OAuth app is published to production (no test-user allowlist required)
- Authorized redirect URI in Google Cloud Console: https://bookingagent-gmo2.onrender.com/auth/dashboard/callback

## Dashboard address (APP_URL)
- server/appUrl.js: dashboardUrl(query), loginUrl(query), hostRouting(). Use these for every user-facing link/redirect (sign-in, emails, calendar return); never hardcode the Render address
- APP_URL unset → Render address (/dashboard/, /auth/dashboard/login). APP_URL=https://dashboard.bimblyai.com → dashboard at "/", sign-in at "/login", "/logout"; GET pages on the Render host 301 to the new domain. API, webhooks (Vapi, Stripe) and Google OAuth callbacks (RENDER_EXTERNAL_URL) keep working on both hosts
- Setup: Render custom domain dashboard.bimblyai.com + GoDaddy CNAME dashboard → bookingagent-gmo2.onrender.com, then set APP_URL in Render. Sign-in sessions are per address, so users sign in once after the switch

## Customer address (BOOKING_URL)
- server/appUrl.js: customerUrl(path), bookingPageUrl(slug), bookingPagePrefix(), RESERVED. Use these for every customer-facing link (booking page, deposit links + Stripe success/cancel, walk-in QR /q/<id>); never hardcode the Render address
- BOOKING_URL unset → Render address (/book/<slug>). BOOKING_URL=https://book.bimblyai.com → booking page at book.bimblyai.com/<slug> ("/" → bimblyai.com); GET /book/<slug>, /deposit/*, /q/* on the Render host or the dashboard domain 301 there. API calls and form POSTs are never redirected
- Booking page legal: GET /legal/terms|privacy|cookies (public/legal/*.html, customer-facing; 'legal' is RESERVED). Booking page footer links all three; the Confirm step says booking = agreeing to Terms + Privacy + appointment texts
- Slugs in RESERVED (api, book, deposit, q, …) can't be saved (PUT /api/business/slug → 400) and fall back to /book/<slug>
- GET /api/business returns booking_link_prefix; Settings → Booking page shows the link from it
- Setup: Render custom domain book.bimblyai.com + GoDaddy CNAME book → bookingagent-gmo2.onrender.com, then set BOOKING_URL in Render

## Security (server/security.js)
- helmet headers (no CSP yet: the admin console, booking and walk-in pages use inline scripts), 'trust proxy' 1, visitor IP = CF-Connecting-IP || req.ip
- Per-IP rate limits (mountLimiters, before routes): /auth/login 10/15m, /auth/forgot-password 5/h, /auth/reset-password 10/h, /signup(+/google) 10/h, POST /api/book 15/h, POST /q 15/h, GET /deposit 30/15m, /admin 30/15m → 429 JSON
- Vapi webhook: VAPI_WEBHOOK_SECRET is sent by Vapi in header x-bimbly-webhook-secret (vapiService.webhookServer() on every tool, new assistants, and prompt syncs). vapiWebhookAuth logs a missing/wrong secret; refuses it (401) only when VAPI_WEBHOOK_ENFORCE=true. After changing the secret: set it in local .env AND Render, run scripts/sync-vapi-assistants.js, then enforce
- Put user/shop text into HTML only via escapeHtml(); JSON into <script> via jsonForScript()
- The old unauthenticated calendar links (/auth/google?businessId=, /connect-calendar/:id) were removed; the Google callback only accepts signed 'cal.' / dashboard / signup states

## Team member sign-ins (Starter and Pro)
- staff_accounts (scripts/migrations/20261128194237_add_staff_accounts.sql, applied 2026-11-28): business_id, member_name (links to businesses.team_members by name), email (lowercase, unique across all staff), password_hash, password_changed_at, last_login_at. RLS on, server only
- Owner: Settings → Team → "Dashboard sign-in" column → TeamLoginDialog (email = their username). New sign-in: "Email them an invite" (default; PUT { invite: true }, no password) or "Set a password myself" (no email). Existing: "Send invite email/again" → POST /api/team/logins/:id/invite (60s cooldown, 404 for another shop). GET/PUT /api/team/logins, DELETE /api/team/logins/:id. loginOut gives has_password and invite_sent_at; "Invite sent" badge while no password. Not for team member #1 (the owner). An email used by a shop owner or another team member → 409. Saving the team without someone deletes their sign-in (removeStaleLogins)
- Sign-in: POST /auth/login checks businesses first, then staff_accounts (staffLogin in authRoutes.js). Shop not on Starter/Pro → 403. No password yet (invited) → same 401. No Google sign-in for staff
- Invites (server/staffInvite.js, 2026-11-30; migration scripts/migrations/20261130193745_add_staff_invites.sql applied: password_hash nullable, invite_sent_at): email from "<shop> via Bimbly" <hello@bimblyai.com>, reply-to the owner's email (locked demo shops → hello@). No password → "Set your password" link; has a password → welcome with sign-in link + optional "set your own password" (current one works until used). Link: /auth/staff/set-password?token= JWT { purpose: 'staff-password', kind invite (7d) | reset (1h), staffId, email, pwv }; refused once used (pwv), if the email changed, or the sign-in is gone. POST saves the password and signs them in (redirect to dashboardUrl({ token })). Forgot password: a staff email gets a reset link (kind reset); same 200 for unknown emails. Rate limit POST /auth/staff/set-password 10/h
- Session JWT { businessId, staffId, role: 'staff', pwv }. authMiddleware: sign-in still exists, same shop, pwv = password_changed_at (a new password signs them out), plan Starter/Pro, then DENY BY DEFAULT: only STAFF_ROUTES in server/staffAccess.js (bookings list/add/edit/cancel/status/assign, services GET, clients GET, queue GET/serve/no-show, business GET); everything else 403. New routes are owner-only unless added there (tests/unit/staffAccess.test.js lists every route). Sets req.staff { id, name, email }. Tokens with a `purpose` (calendar connect, reset) are never sessions
- GET /api/business returns viewer { role: 'staff'|'owner', name }; staff don't get email/billing/Stripe fields. POST /api/bookings by staff: booked_by is always their name
- Dashboard: VIEWER/isStaff() set in App from viewer; waits for /api/business before rendering. Staff see Bookings, Walk-ins, Clients only (other hashes open Bookings); no Added by picker, no deposit charge/waive, clients view only (no add/edit/delete), Walk-ins: Served and No-show (no Notify/Remove, no settings links)
- Not built: a log of which team member changed what (only booked_by on new bookings)

## Admin console (/admin, for the Bimbly owner)
- Sign in at /admin/login (dashboard.bimblyai.com/admin). Accounts in admin_accounts (bcrypt), separate from shop sign-ins; create or change with node scripts/create-admin.js --email <e> --password '<pw>' (a new password signs that admin out). Session: httpOnly cookie bimbly_admin, Path=/admin, SameSite=Strict, 12h, JWT { purpose: 'admin', adminId, pwv }. Rate limits: POST /admin/login 10/15m, /admin 120/15m. The older /admin/* endpoints in adminOpsRoutes.js still use x-admin-key
- server/adminRoutes.js (routes), adminPage.js (HTML + inline JS: Overview, Shops, Pricing calculator), adminData.js (loads data; Twilio texts per shop number with Twilio's price, Stripe paid invoices; both cached 10 min; failures become warnings), adminStats.js (pure buildReport(), tested)
- call_log table (scripts/migrations/20261129193516_create_admin_console.sql): one row per AI call with Vapi's exact cost. Written by the end-of-call-report webhook (callLog.recordCall) and by callLog.syncFromVapi() (on console load, every 5 min at most). Vapi's plan keeps only 14 days of call history, so call_log is the long-term record; it starts 2026-11-27
- Shop kinds: demo (lockedAccounts emails), test (businesses.admin_exclude, toggled in the console), unfinished signup (pending / not active), customer. Only customers count in the totals; the others are listed and their costs shown separately
- Booking channel: source online → online, manual → shop, walk_in → walk-in, anything else → AI call. "From Bimbly" customers = first booking at that shop by AI call or online (matched by phoneKey, else name)
- Market research tab (server/adminReports.js): lists competitor_report_log rows that have report_html (daily intel from competitor-monitor/index.js + research reports; report_type 'daily'|'research', scripts/migrations/20261130005143_competitor_report_log_report_type.sql), shows one in a sandboxed iframe (GET /admin/reports/:id, CSP sandbox, no scripts) and starts a research report (POST /admin/api/research-report, one at a time per server). researchReport.js saves each report there before emailing it. (The old /intel portal was removed 2026-12-04; there is no delete for reports in the console)
- Shop health: adminStats.shopAttention() (pure, tests/unit/adminHealth.test.js) gives each customer shop its warnings: payment failed, cancelled, no AI number, trial ending ≤7 days or ended, empty menu, calls down ≥50% week on week (needs ≥4 the week before) or none in 7 days, dashboard not opened in 14+ days. Unfinished signups get a follow-up note; demo/test shops never. Shown as "Needs attention" on Overview and under each shop. businesses.last_seen_at = last dashboard activity (owner or team), written by authMiddleware.touchLastSeen at most hourly per shop; tracked from 2026-11-29
- Shops tab: search (name/email), Show (customers, needs attention, trial, paying, unfinished, test, demo, all), plan, sort; choices kept in localStorage. "New customers from Bimbly" = customers whose FIRST booking at the shop was an AI call or online, counted in the period of that first booking (+ "since joining")
- Calls tab (server/adminCalls.js): every call_log call in the period with outcome from classifyCall(): booked (a booking has its vapi_call_id) > error (ended_reason) > silence > hung up (<20s) > no booking. Detail: transcript, recording, booking. Recordings are in Vapi's PRIVATE storage (r2…/hipaa-recordings/…; the saved recording_url can't be opened): GET /admin/calls/:id/recording asks Vapi GET /call/:id/mono-recording (API key) for a fresh signed link → 302 (player) or streamed WAV (?download=1); only for calls in call_log; gone after Vapi's 14 days. call_log has transcript, summary, recording_url (callLog.toRow) and generated caller_opening (first "User:" line). Vapi summaries are OFF on our assistants (analysis {}), so the list shows caller_opening. Transcripts go back to 2026-11-27 (syncFromVapi({ backfill: true }) re-reads Vapi's 13 days). Migration: scripts/migrations/20261130005725_shop_health_call_quality.sql (applied)
- Pricing comparison (competitor-monitor/pricingReport.js, report_type 'pricing', scripts/migrations/20261130050501_report_type_pricing.sql applied): Market research → "Generate pricing comparison" (POST /admin/api/pricing-report; one at a time per server, last failure shown in the console). Uses @anthropic-ai/sdk with claude-opus-5-5 (server-side fallbacks "default"). Per competitor: research call with web_search/web_fetch → notes, then a structured-output call → JSON (asking for JSON in the research call came back mostly empty). Then one analysis call (effort high) with Bimbly's plans (dashboard/plans.js) and real unit costs (call_log). Profit/break-even tables are computed in code (monthlyProfit, breakEvenCallsPerDay; same basis as the pricing calculator), never by the model. Not emailed; ~10 min
- Fixed costs tab (server/adminFixedCosts.js, table admin_fixed_costs via scripts/migrations/20261130043925_admin_fixed_costs.sql, applied; RLS on, no policies): name, amount per month, CAD|USD, started_on, optional ended_on, note. adminStats.fixedCostsFor() spreads each over the days of the period it was paid (÷30.44 per month). totals.costs and totals.profit INCLUDE fixed costs; totals.shopCosts / profitBeforeFixed / fixedCosts / fixedMonthly are the parts. The pricing calculator's fixed field always starts from fixedMonthly (not kept in localStorage)
- Features tab (server/featureMatrix.js data, server/adminFeatures.js render; no DB): every feature by plan (Solo/Starter/Pro) and by who can use it (owner vs team member: yes/no/part/auto/na), Recent changes (CHANGES, newest first) and Not built yet (from bimbly-context NOT_YET_BUILT). tests/unit/featureMatrix.test.js fails if a dashboard /api route (dashboardRoutes/calendarRoutes/exportRoutes/logoRoutes) isn't listed in some row's routes, if a row's team value disagrees with staffAccess.js, or if a plan-limited row's gate marker is gone
- Unit costs in adminStats RATES (USD_TO_CAD env, default 1.38; Twilio minutes 0.0045 USD; number 1.15 USD/mo; Stripe 2.9% + C$0.30)

## Dashboard SPA
- Served at GET /dashboard → dashboard/index.html with the bundle /dashboard/app.<hash>.js (built at startup from dashboard/src; a build error stops the server starting, so Render keeps the old version). Check a change locally with npx jest tests/unit/dashboardBundle.test.js
- Static assets at /dashboard/style.css, /dashboard/plans.js, /dashboard/brand/ (dashboard/src is never served); API_BASE is window.location.origin (same server)
- Design matches bimblyai.com and the login page (same tokens, fonts, logo). style.css is the design system: use .btn (--primary/--secondary/--ghost/--danger/--danger-outline, --sm), .field + .input/.select/.textarea, .card (Card component with card-head/body/foot), .switch, .badge, .notice. No inline styles for controls
- Every settings form saves from the card footer (SaveFooter, bottom right, status message on the left). Use api() so server errors are shown; never report success without res.ok. No alert()/confirm(): use toasts (useToast) and ConfirmDialog
- Token handling: reads ?token= on load, strips from URL, redirects to /auth/dashboard/login if missing (or on 401)
- Hash routing: #/home, #/bookings, #/queue, #/clients[/search], #/client/<id>, #/settings/<tab>, #/billing, #/onboarding (refresh and back button work)
- Walk-ins page: Notify (owner), Served, No-show, Remove (owner)
- Screens: Home (greeting, stats, day book with a date picker (DateNav: ‹ date › Today; today uses analytics, other days GET /api/bookings?date=, cancelled hidden; "Open in Bookings" → #/bookings/<date>), right column: walk-ins, busiest days, popular services, recent bookings (GET /api/bookings?sort=recent = newest made first)), Bookings (filters + date picker; #/bookings/YYYY-MM-DD opens that day), Bookings (Upcoming/Today/7/30 days + search), Walk-ins, Clients + profile, Settings tabs (Business, Hours, Calendar, Services, Team, Booking page, Deposits, Walk-ins, Account), Billing, Setup wizard
- Settings → Calendar: Google Calendar connect/disconnect, week view (hours, bookings, blocked time, Google busy; click an empty time to block it), blocked time list + add/edit dialog (one time or every week, all day or times, whole shop or one team member)
- Mobile (<768px): sidebar becomes a slide-out menu from the top bar button
- Sidebar logo goes to the dashboard home (#/home), not bimblyai.com
- Billing page: current plan card, then all three plans (Solo/Starter/Pro, wording copied from bimblyai.com pricing) with Upgrade/Switch buttons on every non-current plan; plan changes are disabled when cancelling/cancelled (shop emails hello@bimblyai.com)
- Business name rendered from GET /api/business → data.business.name

## Dashboard API Endpoints (all require auth)
- GET  /api/business — business details (no tokens/secrets)
- PUT  /api/business — update name, owner_name (Settings → Business "Owner name"; trimmed, max 100, empty → null; it is the owner's "Added by" name and greeting), phone, address, business_hours, ai_name, barbers
- GET  /api/bookings — bookings with optional ?date=, ?from=&to=, ?limit= (default: last 30 days)
- GET  /api/analytics — dates computed in the business timezone (luxon); revenue estimate priced from the business's services table. Walk-ins (walk_in_queue, except no_show/removed) count too, dated by check-in time in the shop's time zone, with source 'walk_in' and status 'walk-in'. Returns totalBookingsThisMonth/LastMonth, todayBookings (array), upcomingBookings (array), revenueEstimateThisMonth, busiestDays, popularServices, peakHours, bookingsByWeek
- POST /api/bookings — owner/team member adds a booking by hand (AddBookingDialog on Home and Bookings). Body: customerName, customerPhone?, customerEmail?, service, date YYYY-MM-DD, time HH:MM, teamMember?, notes?, bookedBy (must be a team member or owner_name), textCustomer, force. Saved with source 'manual' + booked_by (scripts/migrations/20261112150808_add_booked_by.sql). Same availability check as calls; not free → 409 { error (names the clash: "Priya Shah already has Mei Silva at 11:30 AM."), reason, alternatives } unless force. Creates the Google Calendar event; texts the customer only if textCustomer
- GET /api/bookings/check?date&time&service&teamMember (staff allowed): AddBookingDialog's live check (debounced 300ms) → { available, reason, error, alternatives, duration, members [{ name, role, canDo, conflict, conflictShort }] } via checkSlot({ withMembers: true }). The dialog shows "X is free, 11:30 AM – 12:15 PM" or the warning + "Free then instead" members + nearby times, labels the "With" options (free / busy / doesn't do this), and the button becomes "Book anyway" (force)
- AddBookingDialog client lookup: loads /api/clients; suggestions as you type a name (2+ letters) or phone (3+ digits), arrows/Enter to pick. Picking fills name, phone, their usual service and team member and shows "Returning client" (visits, last visit). A full phone already on file shows "This number belongs to …" to pick from (shared phones are allowed, so it never forces a pick)
- Booking source labels (bookedByLabel/BookedBy in dashboard/src, "Booked by" column): voice/null → "Bimbly · call", online → "Bimbly · online", walk_in → "Walk-in", manual → booked_by name
- POST /api/bookings/:id/cancel { textCustomer } — status 'cancelled' + cancelled_at (scripts/migrations/20261127182911_add_booking_cancelled_at.sql), removes the Google Calendar event (deleteCalendarEvent), optional cancellation text (sendCancellationSMS). 409 if already cancelled. Cancelled bookings free the time (availability ignores them) and get no reminder. Deposits are left as they are
- Dashboard cancelling: BookingsTable onBookingChange → "Cancel" button (isCancellable: not cancelled/completed/no-show) + CancelBookingDialog (Keep booking / Cancel booking, text-the-customer switch). On the Bookings page (list and by team member) and the client profile's booking history. Cancelled rows are dimmed and struck through
- POST /api/bookings/:id/status { status: completed | no-show | confirmed } — 'confirmed' undoes completed/no-show, and restores a cancelled booking if the time is still free (future) or past (clears cancelled_at, re-creates the Google event); other statuses on a cancelled booking → 409. Charging a deposit (POST /no-show, button "Charge deposit") also sets status no-show
- Assign / reassign team member (BookingActions → "Assign team member…" / "Reassign team member…", any booking that isn't cancelled → AssignMemberDialog): GET /api/bookings/:id/assign-options → members [{ name, role, current, canDo, conflict, conflictText, conflictShort }] from availability.assignOptions() (the booking itself left out; memberConflict() checks that member's bookings, blocked time and Google busy, not shop hours or shop-wide blocks). POST /api/bookings/:id/assign { teamMember, force } sets preferred_barber; busy → 409 member_busy, doesn't do the service → 409 member_not_eligible, unless force ("Assign anyway"). Patches the Google event's title/notes (updateCalendarEvent; creates it if missing). No text to the customer. api() errors carry .status and .data
- Edit booking (BookingActions → "Edit time, length or services…", any booking that isn't cancelled → EditBookingDialog; owner and team members): PUT /api/bookings/:id { services[], date, time, durationMinutes (5..720, must end by midnight), teamMember ('' = anyone), notes, textCustomer, force }. Adding a service adds its length, removing takes it off, any length can be typed (hours + minutes). availability.checkEdit() checks the new slot WITHOUT the booking itself (ignores "past" when the time didn't change); clash → 409 { reason, error } ("Priya Shah already has Omar Khan at 12:00 PM.") → "Save anyway". Overlaps made by the shop are allowed; the AI never books into them because availability uses each booking's duration_minutes. New time → reminder_sent reset (not for the demo's fictional +1xxx55501xx numbers) + maybeScheduleReminder; text switch on by default when the date/time moved (sendRescheduleSMS/rescheduleMessage). updateCalendarEvent now also moves the Google event's start/end. Lists show "2:00 PM – 5:30 PM" (fmtTimeRange) and by-team rows the length (fmtLength). No change log yet (console line only)
- BookingActions = ActionMenu dropdown (portal, fixed position, keyboard: arrows/Home/End/Escape). Uses hasStarted() = appointment date+time vs now in the shop's time zone (SHOP_TZ, set from business.timezone): not started → Cancel; started & open → Mark completed / Mark no-show / Cancel; completed or no-show → change to the other / Undo; cancelled → Restore
- Bookings list: table on desktop (Appointment, Customer, Service + note, Team member, Status with booked-by underneath, Actions; fits 1280px without sideways scroll); under 768px the same rows render as cards (.booking-cards). The Bookings page is .page-wide (max 1760px, other pages 1240px). By team member: .team-board cards min 440px, .team-row = date/time · name + status, full service · Actions
- Est. revenue (GET /api/analytics) leaves out no-shows; they still count as bookings
- Bookings page: List / By team member view (BookingsByTeam: a card per member in time order, plus "No team member chosen"; choice remembered in localStorage) and a team member filter
- GET  /api/services — all services for the business
- POST /api/services — create service { name, price, duration_minutes, description }
- PUT  /api/services/:id — update service (ownership verified)
- DELETE /api/services/:id — delete service (ownership verified)
- GET  /api/billing — { subscription_status, trial_end (unix), current_period_end (unix), amount, currency, cancel_at_period_end }
- POST /api/billing/cancel — cancel subscription at period end
- POST /api/billing/change-plan { plan } — upgrade/downgrade by swapping the price on the EXISTING subscription (changeSubscriptionPlan in billingService.js, prorated) and setting businesses.plan. Never use a new Checkout for an existing shop: handleCheckoutCompleted re-provisions (new Twilio number + Vapi assistant) and a second subscription would bill twice

## Self-Serve Signup Flow
- The signup form lives on the website (bimblyai.com/signup). GET /signup here 302-redirects there, keeping ?plan=
- POST /signup — body: businessName, ownerName, email, password, confirmPassword, phone, businessType, city, province, plan ('solo'|'starter'|'pro', default 'solo')
  - All fields required; checked by server/signupValidation.js (same rules as the website's signup.js)
  - Password: 8+ chars, a capital, a number, a special character (max 72 bytes, bcrypt limit). Same rule on POST /auth/reset-password
  - Phone stored as E.164 (+1XXXXXXXXXX); province must be a 2-letter code; businessType barbershop|hair-salon|nail-salon|other
  - Invalid → 400 { error, fields: { field: message } }
  - Valid → bcrypt hash stored as password_hash (with city, province) via createBusiness(), creates Stripe Checkout Session, returns { checkoutUrl }
- Sign up with Google: website form-POSTs plan + shop fields (no name/email/password) to POST /signup/google
  - Validated with validateSignup(body, { method: 'google' }); bad input → 303 to bimblyai.com/signup?error=invalid
  - Shop data travels through Google in a signed JWT `state` ('signup.' + jwt, 15 min), bound to the browser by httpOnly cookie bimbly_gsu (nonce)
  - Reuses the existing redirect URI /auth/dashboard/callback (branches on state prefix 'signup.'), so no Google Console change needed
  - Callback: requires verified Google email, createBusiness() with Google name/email and no password_hash, then 303 to Stripe checkout
  - Errors bounce to bimblyai.com/signup?error=exists|google_cancelled|google_expired|google_no_email|google_failed (website shows message and restores the form)
- On checkout complete (Stripe webhook): sets is_active=true, subscription_status='trial', sends welcome email (mentions plan) + internal notification to hello@bimblyai.com
- signupService.js: duplicate email → friendly isUserFacing error with 409

## Online payments + no-show deposits (Stripe Connect; LIVE for all shops from 2026-12-01)
- server/paymentsService.js. Each shop gets its own Stripe account with the full Stripe Dashboard (controller: fees.payer 'account', losses.payments 'stripe': Stripe bills the shop and carries fraud/chargeback losses, not Bimbly; no Connect fees for Bimbly). Every charge is a DIRECT charge on it ({ stripeAccount }), so Stripe takes its fee and pays the shop's bank; on refunds the shop absorbs Stripe's fee (user's decision). Bimbly never holds the money, no application fee. Shops open their Stripe Dashboard with their own Stripe login. Migration scripts/migrations/20261201020559_add_online_payments.sql (applied)
- Gate: businesses.payments_mode null (hidden) | 'test' (sandbox keys STRIPE_TEST_SECRET_KEY) | 'live'. Only Fade Room has 'test'. connectReady = account + stripe_connect_status 'active' (pending | review | active, from charges_enabled/payouts_enabled)
- Deposits only work when connectReady (depositsActive()); used by booking page, phone bookings, Vapi prompt deposit text, /deposit/:token. The old deposits on Bimbly's own Stripe account were removed (none existed). No-show charge needs bookings.stripe_account_id
- Settings → Payments tab (only when payments_available): Stripe setup (POST /api/payments/connect → account link; return/refresh to dashboard ?stripe=return|refresh#/settings/payments), status (GET /api/payments/status refreshes from Stripe), Open Stripe (POST /api/payments/stripe-dashboard login link), online_payment off|optional|required, deposits. Owner only
- Booking page: /info gives online_payment ('off' unless ready). POST payOnline → amount priced from the services table (a service with no price → pay at shop) → Checkout Session on the shop account (expires 31 min) → payment_url. required: booking held with payment_status 'pending', payment_required, no texts until paid; expired → cancelled. optional "Pay now": no texts until paid; abandoned (session expired) → pay_in_person, THEN texts (hooks.onPayLater) + the deposit link if deposits are on. Paying online in full skips the deposit. /pay/:token (retry), /pay/done
- Online booking with deposits on (pay at the shop): POST /api/book creates the deposit Checkout right away (setup mode, createDepositCheckout(..., { hold: true }) → metadata.hold '1', expires 31 min, custom_text shows "CA$X no-show fee, only charged if you miss it") and returns its URL. No texts until the card is saved (webhook or GET /deposit/done → syncDeposit, first one wins via .neq('deposit_status','secured')); expired → booking cancelled. /deposit/back = Stripe's back link (resume the open session). Deposit links texted after phone bookings have no hold: they never cancel or re-text. Booking page shows the fee under "Pay at the shop" and the button reads "Continue to add card"
- Fixed 2026-12-01 (user's test 3): before this, online bookings were texted before the card/payment, the card page never showed the amount, and leaving Stripe skipped the deposit
- Webhook POST /billing/connect-webhook ("events on connected accounts"; secrets STRIPE_TEST_CONNECT_WEBHOOK_SECRET / STRIPE_CONNECT_WEBHOOK_SECRET, both tried): account.updated, checkout.session.completed (kind booking_payment | deposit), checkout.session.expired, charge.refunded. Sandbox endpoint we_1UhhOSLSbC1ykbC28CmOHPYY (recreated after Connect was enabled; one made before that never received events). /pay/done also asks Stripe directly (syncBookingPayment) in case a webhook is late or missed
- Dashboard bookings: Payment column (PaymentBadge + DepositBadge), Refund (POST /api/bookings/:id/refund, full refund, Stripe keeps its fee)
- LIVE 2026-12-01 (after all 4 sandbox tests passed on Fade Room): live Connect webhook we_1Uhj8JLxC6AbeQxJzVbymnZU (secret in Render STRIPE_CONNECT_WEBHOOK_SECRET); businesses.payments_mode defaults to 'live' (scripts/migrations/20261201045830_payments_live_default.sql, applied), so every shop and new signup sees Settings → Payments; online_payment 'off' and deposit_enabled false by default, so nothing changes until a shop sets up Stripe and turns it on. Demo shops are ALWAYS 'test' (sandbox, test cards only; create-demo-account.js sets it): Fade Room has an active sandbox Stripe account; Framar Salon + Minh Nail Bar switched to 'test' 2026-12-01 and need their sandbox Stripe setup done in the dashboard. Monitor SHIPPED updated. Phone bookings are always pay at shop. Sales tax: server/salesTax.js by businesses.province (ON HST 13, NS 14, NB/NL/PE 15, QC GST+QST, else GST 5; BC/SK/MB PST not added, believed exempt for hair/nails, to confirm with an accountant), added as Checkout line items; businesses.collect_sales_tax (default true; off for small suppliers not registered), bookings.tax_amount

## Stripe Billing
- GET /billing/checkout?businessId=xxx — creates Checkout Session, redirects to Stripe. Only for shops with no stripe_subscription_id; others are redirected to /dashboard/#/billing
- POST /billing/webhook — handles Stripe events (raw body required for sig verification)
- GET /billing/success — post-checkout success page
- GET /billing/cancel — post-checkout cancel page
- Webhook handles: checkout.session.completed, customer.subscription.deleted, customer.subscription.updated (also syncs plan from the price ID via planForPriceId), invoice.payment_failed
- STRIPE_WEBHOOK_SECRET: Stripe Dashboard → Developers → Webhooks → endpoint https://bookingagent-gmo2.onrender.com/billing/webhook

## Database migrations
- scripts/migrations/<version>_<snake_name>.sql, oldest first; names match Supabase's migration history (supabase_migrations.schema_migrations). All 27 applied as of 2026-12-04 (the 8 applied by hand before tracking were checked and recorded as baseline)
- New migration: apply it with Supabase MCP apply_migration (snake_case name), then save the SQL as scripts/migrations/<version from list_migrations>_<same name>.sql in the same commit
- Check: node scripts/migration-status.js (needs SUPABASE_SERVICE_ROLE_KEY; uses public.applied_migrations(), service role only) lists each file ✓/✗ and exits 1 if any is not applied. tests/unit/migrationFiles.test.js checks the file names

## Supabase — businesses table (historical; already applied)
```sql
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS stripe_customer_id text,
  ADD COLUMN IF NOT EXISTS stripe_subscription_id text,
  ADD COLUMN IF NOT EXISTS subscription_status text DEFAULT 'inactive',
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS billing_email text,
  ADD COLUMN IF NOT EXISTS owner_name text,
  ADD COLUMN IF NOT EXISTS business_type text,
  ADD COLUMN IF NOT EXISTS plan text DEFAULT 'starter';
```

## Deploy Workflow
After EVERY change:
1. git add .
2. git commit -m "description"
3. git push origin main
Pushing to main auto-deploys to Render.

### Shipping a customer-facing feature (or removing one): update the competitor monitor in the same commit
The daily intel email and research report describe Bimbly from competitor-monitor/bimbly-context.js. If a feature isn't listed there, the AI assumes it's missing and may flag it as URGENT (this happened with multi-barber support on 2026-11-29). So, in the same commit as the feature:
1. Add a SHIPPED entry { feature: plain-language description a shop owner would recognise, file, pattern } pointing at code that only exists because of the feature
2. If it was in NOT_YET_BUILT, remove it from there
3. Plan, price, team-limit or "every plan includes" changes go in dashboard/plans.js only (the monitor reads it)
4. Run npx jest tests/unit/bimblyContext.test.js
5. Say in the reply to the user that the monitor's feature list was updated
Skip this for bug fixes, refactors and internal changes nobody would see.

### Every feature, change or customer-facing fix: update the admin Features tab in the same commit
server/featureMatrix.js is the owner's feature list (admin console → Features). In the same commit:
1. Add, edit or remove the FEATURES row (plans, owner, team, routes, note; plan-limited rows need a gate { file, pattern })
2. Add a line at the TOP of CHANGES { date, kind: new|fix|change, text, commit }
3. Run npx jest tests/unit/featureMatrix.test.js (a new /api route or a staff-access change fails it until the list is updated)
Internal-only changes (refactors, admin console tweaks nobody in a shop sees) don't need a CHANGES line.

## Known Issues
- Preferred barber sometimes not captured correctly
