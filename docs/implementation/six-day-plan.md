# Six-Day MVP Implementation Plan — PaySplit

> **Plan Status:** **ARCHITECTURE APPROVED — IMPLEMENTATION AUTHORIZED** (`ADR-001`–`ADR-005`, `ADR-007`–`ADR-011`, `ADR-013` **`ACCEPTED`**; provider/hosting verification items `OD-01`, `OD-06`, `OD-08`, `OD-12`, `OD-13` gated on **`STAGE_1_PROBE_GATE`** — real sandbox probes executed on Day 1, never mocked).
>
> **Fixed Assessment Deadline:** **December 15, 2026, 11:07 AM WAT** (6 build days: **Dec 9 – Dec 14**, plus final pre-deadline verification buffer **Dec 15 morning**).
>
> **Scope & Honesty Discipline:** Preserve all `FR-01`–`FR-33` and all 4 Role Brief deliverables in traceability; probe all **`STAGE_1_PROBE_GATE`** contracts (`OD-01`, `OD-06`, `OD-08`, `OD-12`, `OD-13`) against real sandboxes on Day 1–3 before locking provider adapter behavior.
>
> **Database Rule:** Every migration, trigger, privilege boundary, lock-order, and concurrency test executes against **real PostgreSQL** (Neon or local Postgres)—never SQLite.

---

## Day 1 (Wed, Dec 9) — `STAGE_1_PROBE_GATE` Sandbox Probes, Role Bootstrap & Initial Schema
- **Approved Architecture Baseline Applied (`ACCEPTED`):**
  - `OD-14` (`ADR-007`: 12-account Chart + Alternative A pass-through), `OD-15` (`ADR-008`: `0..12` lock hierarchy + subset locking), `OD-02` (`ADR-009`: auto-promote settled DVA inflows `NON_SALARY_HOLD -> SALARY_CLEARING` in same tx + keep `/classify`), `OD-03`/`OD-04` (`ADR-010`: Manual `Run Now` Option A single source), `OD-05` (`ADR-004`: Policy B `wallet_salary_returns` enabled), `OD-07` (`NG` + lightweight `GH`/`GB`/`US` metadata + liveness), `OD-09` (`fpdf2` `< 15 MB` RAM + presets), and `OD-10`/`OD-11` (`paysplit-prd-v1.2.md` authoritative + responsive `375px`/`1280px` tokens).
- **Environment Readiness & `STAGE_1_PROBE_GATE` Real Sandbox Probes (Never Mocked):**
  - Verify Python, PostgreSQL (`DATABASE_URL`), `node`/`npm`, Neon/Render/Vercel accounts, and real sandbox keys (`Paystack sk_test_`, `Dojah sandbox`, `Brevo`/`Resend`).
  - **Mandatory Day 1 Live Sandbox Probes:**
    - Paystack (`OD-01`, `OD-08`, `OD-13`): `POST /dedicated_account` (`test-bank`), `GET /bank` & `GET /bank/resolve`, `POST /transfer` OTP/status/`reference` idempotency, `charge.success` / `transfer.*` webhook delivery, and `FR-32` Admin test-pay-in trigger path.
    - Dojah (`OD-06`): Nigerian BVN/NIN lookup, OTP challenge support, and liveness SDK/API contract.
    - Brevo / Resend (`FR-01`): real test-inbox email delivery outside drop mode.
- **Implementation & Continuous DB Testing Work:**
  - Initialize `backend/` (fail-closed `sk_live_`/`pk_live_` startup guard, async SQLAlchemy, Alembic) and author the **28-entity** initial migration including **idempotent `CREATE ROLE paysplit_app` bootstrap DDL** (for Neon/CI), `password_reset_tokens.portal_scope`, `ledger_entries.user_id` (`BEFORE INSERT` trigger + `DEFERRABLE` `COUNT(DISTINCT user_id) <= 1`), `paysplit_owner` vs. `paysplit_app` `REVOKE UPDATE`, `SECURITY DEFINER` (`SET search_path = pg_catalog`, `COALESCE(...)`) reversal/restoration triggers, `outbox_jobs` fencing + `NULL` cleanup checks, `BEFORE UPDATE OR DELETE` immutability, and typed non-null composite FKs.
  - Initialize `frontend/` (`Vite` + `React` + `JS` + semantic HTML5 shell + `tokens.css`/`base.css` `375px`/`1280px` ready for Figma alignment + decimal-string `BigInt` `apiClient.js` + **`vercel.json` `/api/v1/:path*` rewrite proxy**).
- **Measurable Day 1 Exit Gate:** Live sandbox probe log (`OD-01`, `OD-06`, `OD-08`, `OD-13`, Brevo/Resend) recorded with zero fabricated results; Alembic migration applies cleanly up/down on real PostgreSQL (with `paysplit_app` bootstrap); `ledger_entries.user_id` single-user check, deferred ledger, `REVOKE UPDATE`, and immutability trigger tests pass (`0` failures).

## Day 2 (Thu, Dec 10) — Identity, Security, KYC (`NG` + `GH`/`GB`/`US`), Destinations & Vertical Slice Deploy
- **Implementation Work:**
  - `identity`, `notifications`, `audit`: registration (`first_name`, `last_name`), Argon2id, `HS256` JWT (`aud`: `paysplit-web`/`paysplit-admin`), `HttpOnly; Secure; SameSite=Strict` refresh cookie (via `vercel.json` proxy) + CSRF + `family_id` reuse revocation, `password_reset_tokens.portal_scope`, **`POST /api/v1/auth/close-account`** (`FR-25`, step-up + `409` open-balance/pending-transfer guard), `outbox_jobs` writer.
  - `administration` (Foundation): shared `users` `role='ADMIN'` auth (`/api/v1/admin/auth/*`), admin password reset (`portal_scope='ADMIN'`), `STANDARD_ADMIN` `/admin/users` read view (`FR-29`, `FR-30`).
  - `kyc` (`FR-04`–`FR-06`): consent capture, Dojah `NG` (`BVN`/`NIN` + Liveness per Day 1 `OD-06` probe) + lightweight `GH`/`GB`/`US` metadata & liveness (`OD-07`, zero binary blobs), `require_email_verified_user` vs `require_eligible_user`.
  - `wallets` (`USER_SAVINGS`, delete guards, full **`linked_rule`** embed, enabled Policy B `move-to-salary` `wallet_salary_returns` `OD-05`) & `beneficiaries` (Python pre-generated `beneficiaries.id` UUID bound into AES-256-GCM AAD, `BENEFICIARY_HASH_PEPPER`, masked UI, full **`linked_rule`** embed).
  - **Early Frontend Integration (`auth`, `onboarding`, `admin` login):** Connect live OpenAPI endpoints immediately using in-memory JWT + same-origin proxy cookie/CSRF transport.
- **Deployment & Testing Work (Early Vertical Slice):**
  - Deploy thin vertical slice (`auth` + `vercel.json` `/api/v1/:path*` proxy + `Postgres` + `React`) to **Neon + Render Free + Vercel Hobby** (`STAGE_1_PROBE_GATE` `OD-12`).
  - Run continuous PostgreSQL tests: IDOR, RBAC, `portal_scope`, `close-account` `409`, DB-fresh admin demotion, refresh reuse revocation, pre-UUID AES-256-GCM rotation, `403` pre-KYC gates.
- **Measurable Day 2 Exit Gate:** Staging vertical slice responds cleanly over same-origin `/api/v1/:path*` `SameSite=Strict` cookies across Vercel -> Render <-> Neon; real-Postgres security/identity/destination test suite passes (`0` failures).

## Day 3 (Fri, Dec 11) — Ledger, Sorted Rules, Option A Split Engine, Paystack DVA, `fpdf2` & Outbox Drain
- **Provider & Infrastructure Gates:**
  - Verify **`fpdf2`** (`< 15 MB` RAM) PDF generation with presets (`last_30_days`, `current_month`, `previous_month`, `custom`, `OD-09`).
  - **Scheduler & Dual-Trigger Drain (`STAGE_1_PROBE_GATE` `OD-12`):** Enable immediate async in-process outbox draining on webhook/`Run Now` commits plus deploy `POST /api/v1/internal/worker/drain` (`WORKER_CRON_SECRET`) and test external cron across Render 15-min sleep.
- **Implementation Work:**
  - `ledger` & `rules`: 12-table subset lock order, `GET /api/v1/rules` **`ORDER BY priority ASC, created_at ASC, id ASC`**, `DRAFT -> ACTIVE` confirm, priority `1..10`, 1/destination, `effective_operational_status`.
  - `allocation`: `AUTOMATIC` (1/salary) & Option A `MANUAL` `Run Now` (`preview` + idempotent confirm targeting single `salary_payment_id` or `wallet_salary_return_id`, oldest unallocated `CONFIRMED_SALARY` default, `OD-03`/`OD-04`), `(source_principal * bps) // 10000`, insufficient-funds skip, remainder in `SALARY_CLEARING`, immediate async drain on commit.
  - `collections`: DVA provisioning (`FR-07`, `OD-01`), clamped `expected_salary_day` (`FR-08`), Paystack webhook (`HMAC-SHA512`, `webhook_events`), `NON_SALARY_HOLD` + same-tx auto-promotion (`OD-02`) + manual `/classify` preserved.
  - `administration`: `/admin/salary-payments`, `/users/{id}/destinations`, `/split-executions` (`FR-31`).
  - **Frontend (`dashboard`, `wallets` incl. move-to-salary UI, `beneficiaries`, `split-rules`):** Responsive `375px`/`1280px` accessible components ready for Figma visual tokens (`OD-11`).
- **Measurable Day 3 Exit Gate:** Real-Postgres concurrency stress tests (subset locks, parallel `Run Now` Option A race, auto-split uniqueness, single-user `ledger_entries` check, per-salary + `wallet_salary_returns` + `SALARY_CLEARING` reconciliation `= 0` drift) pass; `fpdf2` (`< 15 MB` RAM) & external cron probe logged.

## Day 4 (Sat, Dec 12) — Fenced Payouts, Source-Specific Reversals, Chargebacks, `fpdf2` Statements & UI
- **Implementation Work:**
  - `payouts` & `reconciliation`: fenced `outbox_jobs` (`claim_generation`, `claim_fencing_token`, explicit `NULL` cleanup out of `PROCESSING`), 2-phase outbound Paystack transfer (`Tx 1 -> external HTTP -> Tx 2`), confirmation tiers (`OTP_REQUIRED`/`PENDING`/`SUCCESS`/`UNCERTAIN` + `UNCERTAIN_PENDING_RECONCILIATION` hold), source-specific `payout_reversal_events` + `payout_reversal_funding_restorations` (`SALARY_PAYMENT` & `WALLET_SALARY_RETURN`), `collection_refund_events` (`non-unique provider_dispute_reference`, `UNIQUE provider_refund_reference`, `UNIQUE webhook_event_id`), `reconciliation_conflicts` + `FINANCE_ADMIN` step-up (`CONFLICT_USER_RECOVERY` bounded `<= unallocated_available_kobo`), `GET /transfer/verify/{reference}`.
  - `transactions` & statements (`FR-22`, `FR-23`): central ledger feed, receipts, formula-safe CSV export, and **`fpdf2`** PDF export across 4 presets (`OD-09`).
  - **Frontend (`transactions`, `settings` incl. close-account):** Filters/search, presets, receipts, CSV/PDF download, notification preferences, and `12 + 8` UI states.
- **Measurable Day 4 Exit Gate:** Real-Postgres tests pass for out-of-order/duplicate/partial reversals across both `SALARY_PAYMENT` & `WALLET_SALARY_RETURN`, `UNCERTAIN` holds & stale-worker fencing, chargeback shortfalls without negative user balances, `USER_SAVINGS` isolation on payout failure, and statement-to-ledger reconciliation; `npm run build` succeeds cleanly.

## Day 5 (Sun, Dec 13) — Admin Portal Completion, Durable Outbox/Cron, Full Security Audit & Staging E2E
- **Implementation & Testing Work:**
  - Complete `administration` UI & endpoints: `/admin/overview` KPIs (`FR-30`), Admin test-pay-in (`FR-32` via Day 1 `STAGE_1_PROBE_GATE` `OD-08` Paystack path), `reconciliation_conflicts` workbench, `outbox_jobs` DLQ inspection/replay, Admin profile (`FR-33`).
  - Verify immediate async in-process `outbox_jobs` draining paired with `POST /api/v1/internal/worker/drain` (`WORKER_CRON_SECRET`) + monthly summary (`FR-24`) under external cron (`STAGE_1_PROBE_GATE` `OD-12`).
  - Execute complete Security Matrix (`security-design.md` §5: IDOR, RBAC, `SameSite=Strict` + CSRF via Vercel `/api/v1/:path*` proxy, CORS, `portal_scope`, rate limit, SQLi, log redaction, live-key boot block, `pip-audit`/`npm audit`) and desktop (`1280px`)/mobile (`375px`) accessibility checks.
- **Measurable Day 5 Exit Gate:** Zero unresolved critical security/ledger test failures; staging Neon + Render + Vercel deployment passes full user + admin E2E walkthrough against real sandboxes (never mocked).

## Day 6 (Mon, Dec 14 – Tue, Dec 15 before 11:07 AM WAT) — Contingency Buffer, Code Freeze & Deliverables
- **Dec 14 AM (Reserved Contingency Buffer):** Fix staging/provider edge cases uncovered on Day 5, freeze application code, and re-run complete `pytest` + frontend build/E2E verification against the live deployment.
- **Dec 14 PM (Submission Artifacts):**
  - Record **3–5 minute Demo Video** on the live deployed application.
  - Write **Tool-Choice Writeup** (required Role Brief deliverable) & finalize setup/runbook in [README.md](file:///home/engbede/projects/PaySplit/README.md).
  - Update [requirements-traceability.md](file:///home/engbede/projects/PaySplit/docs/requirements/requirements-traceability.md) strictly from observed test/sandbox results (`NOT_TESTED` → `PASS`/`FAIL`).
- **Dec 15 (Before 11:07 AM WAT):** Final live URL health check & submission verification.
- **Measurable Day 6 Exit Gate:** Verified live deployment URL, complete Git repo + README, 3–5 minute demo video, and tool-choice writeup ready prior to **Dec 15, 2026, 11:07 AM WAT**.
