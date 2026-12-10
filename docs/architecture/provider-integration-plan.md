# Provider Integration Plan — PaySplit (Sandbox Only)

> **Honesty Policy:** **Architecture APPROVED — Implementation AUTHORIZED**, while live sandbox integrations (`OD-01`, `OD-06`, `OD-08`, `OD-12`, `OD-13`) remain **`STAGE_1_PROBE_GATE`** until Day 1 / early staging probes complete with real sandbox API keys (never mocked). Capabilities are strictly classified as **Verified by Actual Sandbox Test** (currently **None** until Day 1 probes execute), **Verified from Official Provider Docs**, **`STAGE_1_PROBE_GATE`**, or **Resolved (`ACCEPTED`)**.

---

## 1. Provider Capability & Verification Status

### 1.1 Paystack (Test Mode — `sk_test_...`)
- **Verified from Official Provider Documentation (Untested Locally):**
  - DVA creation (`POST /dedicated_account` with `"preferred_bank": "test-bank"` requiring customer `email`, `first_name`, `last_name`, `phone`).
  - Demo Bank App / test utilities for simulating transfers into test DVAs.
  - Outbound Transfers (`POST /transferrecipient`, `POST /transfer` with unique `reference`, `POST /transfer/finalize_transfer` for `otp` status, `GET /transfer/verify/{reference}`).
  - Webhook authentication via `x-paystack-signature` (`HMAC-SHA512` over raw request body) and events `charge.success`, `transfer.success`, `transfer.failed`, `transfer.reversed`.
  - Nigeria live fees (`1%` capped at `₦300` DVA; `₦10`/`₦25`/`₦50` + `₦50` stamp duty transfers) and Starter Business live restrictions. Test Mode is free (`₦0`).
- **Not Verified / Must Test with Real `sk_test_` Key:**
  - Exact Paystack Test Mode `charge.success` payload fields (`fees`, `channel`, `authorization`, `metadata`) mapping `gross`, `fee`, `net`, and DVA customer/account IDs.
  - Whether `GET /bank` and `GET /bank/resolve` work with arbitrary or fixed test NUBANs in Test Mode (`FR-12`).
  - Whether Test Mode `/transfer` triggers `status: "otp"` or resolves immediately when OTP is disabled in dashboard settings, and how `transfer.reversed` is simulated.
- **Conditional Fallback (`OD-08`, `STAGE_1_PROBE_GATE`):** Official Paystack documentation relies on the **Demo Bank App / Dashboard test utility** rather than a confirmed server-side REST endpoint to credit a DVA from an Admin button. Day 1 sandbox probes verify whether Checkout/Charge (`POST /transaction/initialize` -> `charge.success` webhook) vs. Demo Bank utility triggers the genuine webhook path cleanly (fallback to Monnify only if Paystack probe fails). Marked **`STAGE_1_PROBE_GATE` (`OD-08`)** — never mocked.

### 1.2 Salary Classification & Fee Policy (`OD-02` `ACCEPTED`, `OD-14` `ACCEPTED`)
- Receiving `charge.success` on a Paystack DVA **does not** independently prove a deposit is a salary without active virtual-account or admin test-pay-in verification.
- **Approved `OD-02` Resolution:** Every settled DVA inflow (`charge.success` matching an active `virtual_accounts.account_number` or `is_admin_test_payin`) posts first to `USER:NON_SALARY_HOLD` (`UNCLASSIFIED_CREDIT_RECEIVED`) and **immediately auto-promotes in the same transaction** to `USER:SALARY_CLEARING` (`CREDIT_CLASSIFIED_AS_SALARY`, `classification='CONFIRMED_SALARY'`, `status='CONFIRMED'`), triggering the `AUTOMATIC` split. `USER:NON_SALARY_HOLD` and `POST /api/v1/collections/salary-payments/{id}/classify` remain intact for manual audit/override.
- **Approved `OD-14` Baseline:** Alternative A pass-through net credit (`gross = provider_fee + net`, where Test Mode `fee = 0`, `SYSTEM:PROVIDER_FEE_WITHHELD` never PaySplit revenue) is accepted under `ADR-007`.

### 1.3 Monnify (Sandbox Mode — `PAYMENT_PROVIDER=monnify`)
- **Verified from Official Provider Documentation (`STAGE_1_PROBE_GATE` `OD-01`, `OD-08`):**
  - Base URL: `https://sandbox.monnify.com` (`SANDBOX_MODE=true` rejects `MK_PROD_` API keys or any non-sandbox base URL).
  - Authentication via `POST /api/v1/auth/login` using HTTP Basic Auth (`base64(MONNIFY_API_KEY:MONNIFY_SECRET_KEY)`) returning `responseBody.accessToken`.
  - Reserved Virtual Accounts (`POST /api/v2/bank-transfer/reserved-accounts`), bank directory (`GET /api/v1/sdk/transactions/banks`), account resolution (`GET /api/v1/disbursements/account/validate`), single disbursement (`POST /api/v2/disbursements/single`), transfer verification (`GET /api/v2/disbursements/single/summary`), and sandbox checkout/bank transfer initiation (`POST /api/v1/merchant/transactions/init-transaction` + Web Banking Simulator `https://websim.sdk.monnify.com`).
  - Webhooks (`POST /api/v1/webhooks/monnify`): verifies `monnify-signature` (`HMAC-SHA512(MONNIFY_SECRET_KEY, raw_body)`) via `hmac.compare_digest` and maps `SUCCESSFUL_TRANSACTION` (`RESERVED_ACCOUNT`), `SUCCESSFUL_DISBURSEMENT`, `FAILED_DISBURSEMENT`, and `REVERSED_DISBURSEMENT`.
  - **Not Verified Locally:** Exact sandbox reserved-account webhook `monnify-signature` emission vs. Monnify Web Simulator behavior requires live `MK_TEST_` probing (`OD-01`, `OD-08`).

### 1.4 Identity Providers — Dojah & Bytid (`OD-06` `STAGE_1_PROBE_GATE`, `OD-07` `ACCEPTED`)
- **Verified from Official Provider Documentation (`STAGE_1_PROBE_GATE` `OD-06`):** Dojah (`https://sandbox.dojah.io`, `DOJAH_APP_ID`, `DOJAH_PRIVATE_KEY`) and **Bytid** (`KYC_PROVIDER=bytid`, `https://api.bytid.com/v1`, `uvk_test_...` Bearer auth rejecting `uvk_live_` when `SANDBOX_MODE=true`) provide Nigerian BVN/NIN lookups (`POST /identity/bvn`, `POST /identity/nin`) and liveness/face-match verification, probed with real sandbox keys (`STAGE_1_PROBE_GATE`).
- **Approved `OD-07` Scope:** Nigeria (`NG` — `BVN` or `NIN` + Liveness) is the active primary flow; configure **one lightweight international profile** (`GH`/`GB`/`US` accepting `PASSPORT` or `NATIONAL_ID` metadata in `international_fields_json` + liveness session without storing binary document blobs in PostgreSQL).
- **Consent & Retention:** Explicit user consent is recorded before submission; raw selfie/document media is never retained in PostgreSQL—only masked identifiers, HMAC hashes, and provider status/reference are stored.

### 1.5 Email Providers — Brevo & Resend (`FR-01`, `FR-24`)
- **Verified from Official Docs (Untested Locally):** Brevo (`300/day` free; `"X-Sib-Sandbox": "drop"` returns `201` mock without sending mail) and Resend (`3,000/mo`, `100/day`; `@resend.dev` test addresses; verified domain required for external recipients).
- **Delivery Distinction:** API acceptance (`201`/`202`) != inbox delivery != bounce/failure. `notifications` tracks `PENDING -> SENT | FAILED` with `attempt_count`, `next_retry_at`, and `idempotency_key UNIQUE` (**at-least-once delivery**; no promise of exactly-once email delivery). For the live demo video, real sandbox delivery to a real test inbox (not `"X-Sib-Sandbox": "drop"`) must be verified independently of background cron scheduling (`OD-12`).

### 1.6 Free-Tier Hosting & Database (`ADR-006`, `ADR-014`)
- **Verified Published Terms (Subject to Change — Never Permanent Guarantees):**
  - **Vercel Hobby:** `$0/mo`, non-commercial, `100 GB`/mo transfer.
  - **Render Free Web Service:** `$0/mo`, `512 MB` RAM, spins down after `15 min` inactivity (cold starts risk initial webhook timeouts; no always-on worker process; pairs **immediate async in-process outbox drain** with external cron hitting `POST /api/v1/internal/worker/drain` authenticated via `WORKER_CRON_SECRET` for `outbox_jobs`, reconciliation, and monthly summaries—**`STAGE_1_PROBE_GATE`** under `OD-12`).
  - **Neon Free Postgres:** `$0/mo`, `1 GB`/project, `100 CU-hrs`/mo, `5 min` scale-to-zero, connection pooling via Neon pooler, persistent (no 30-day deletion).
  - Deployment secrets live exclusively in platform environment variables (never in Git).

### 1.7 Provider Selection & Anti-Switch Policy
- `PAYMENT_PROVIDER` (`monnify` or `paystack`) and `KYC_PROVIDER` (`bytid` or `dojah`) are selected explicitly via startup configuration (`get_payment_provider`, `get_kyc_provider`) — never hot-switched mid-flight on an active financial transaction.
- **Zero Automatic Provider Switching:** Financial operations never automatically fail over from Monnify to Paystack mid-flight (prevents split-brain ledgers and duplicate payouts).

---

## 2. Consolidated Open Decisions Register (`OD-01` through `OD-15`)

> **Governance Note (`ARCHITECTURE APPROVED — IMPLEMENTATION AUTHORIZED`):** `OD-02`, `OD-03`, `OD-04`, `OD-05`, `OD-07`, `OD-09`, `OD-10`, `OD-11`, `OD-14`, and `OD-15` are **`ACCEPTED`** per project-owner resolution. `OD-01`, `OD-06`, `OD-08`, `OD-12`, and `OD-13` remain explicitly gated as **`STAGE_1_PROBE_GATE`** (requiring real sandbox/staging verification before finalizing provider adapters—never mocked). `OD-15` maps directly to **`ADR-008`** (no separate `ADR-015` exists).

| ID | Question | Current Status | Required Evidence | Dependencies | Decision Owner | Engineering Impact / Approved Resolution | Approval Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **OD-01** | Paystack Test Mode suitability for DVA, `/bank/resolve`, & transfers | **`STAGE_1_PROBE_GATE`** *(Day 1 real sandbox probe required)* | Live `sk_test_` API logs (`POST /dedicated_account`, `GET /bank/resolve`, `POST /transfer` `reference` idempotency, webhook `x-paystack-signature`) | Paystack sandbox account & keys; `ADR-012` | Engineering Day 1 probe | Finalizes `collections`, `beneficiaries`, & `payouts` adapter contracts using real Paystack Test Mode (`never mocked`) | Probe gate (switch to Monnify only if probe fails) |
| **OD-02** | Exact incoming payment event & salary-identification rule | **`ACCEPTED`** | Same-tx inflow + promotion + `AUTOMATIC` split test; `OD-01` `charge.success` payload verification | `OD-01` (`STAGE_1_PROBE_GATE`), `ADR-009` | Resolved | Settled DVA inflows (`charge.success` matching active `virtual_accounts.account_number` or `is_admin_test_payin`) post to `USER:NON_SALARY_HOLD` (`UNCLASSIFIED_CREDIT_RECEIVED`) & auto-promote in the same tx to `USER:SALARY_CLEARING` (`CONFIRMED_SALARY`); keep `USER:NON_SALARY_HOLD` + `POST /classify` for audit/override | **ACCEPTED** |
| **OD-03** | Manual `Run Now` funding scope: single source vs. pooled | **`ACCEPTED`** | Single-source Option A execution + race tests | `FR-15`, `FR-18`, `ADR-003`, `ADR-010` | Resolved | **Option A:** `POST /api/v1/allocations/run-now` (and `/preview`) targets one selected `salary_payment_id` (or `wallet_salary_return_id`), defaulting to oldest unallocated `CONFIRMED_SALARY` when omitted | **ACCEPTED** |
| **OD-04** | Manual `Run Now` percentage base | **`ACCEPTED`** | Single-source `%` calculation tests | `OD-03`, `FR-15`, `ADR-010` | Resolved | Calculates `percentage_bps` rules against the selected source's `net_amount_kobo` (or `wallet_salary_returns.amount_kobo`) | **ACCEPTED** |
| **OD-05** | Wallet-to-Salary (`FR-11`) operating approval & return policy | **`ACCEPTED`** | Policy B `wallet_salary_returns` ACID + UI tests | `FR-11`, `PRD §14 #4`, `ADR-004` | Resolved | Enable (`WALLET_TO_SALARY_MOVEMENT_ENABLED=true`) under **Policy B (`wallet_salary_returns`)**, creating an unlinked return pool without mutating historical `salary_payments` | **ACCEPTED** |
| **OD-06** | Dojah BVN/NIN OTP & liveness sandbox availability | **`STAGE_1_PROBE_GATE`** *(Day 1 real sandbox probe required)* | Live Dojah sandbox API responses & liveness SDK/credit verification | Dojah sandbox account & keys; `ADR-012` | Engineering Day 1 probe | Finalizes `FR-04` `/kyc/verify-code` & `/kyc/liveness` adapter behavior with real Dojah Sandbox | Probe gate |
| **OD-07** | International KYC implementation scope | **`ACCEPTED`** | Primary `NG` flow + `GH`/`GB`/`US` metadata/liveness tests | Role Brief §1, `FR-04`, `ADR-012` | Resolved | `NG` (`BVN`/`NIN` + Liveness) primary; configure one lightweight international profile (`GH`/`GB`/`US` accepting `PASSPORT`/`NATIONAL_ID` metadata in `international_fields_json` + liveness session without binary blob storage) | **ACCEPTED** |
| **OD-08** | Admin test-pay-in (`FR-32`) provider mechanism | **`STAGE_1_PROBE_GATE`** *(Day 1 real sandbox probe required)* | Live Paystack probe confirming Checkout/Charge vs. Demo Bank vs. Monnify | `OD-01`, `FR-32`, `ADR-012` | Engineering Day 1 probe | Verifies `POST /api/v1/admin/test-payin` path through real provider webhook without synthetic fabrication | Probe gate |
| **OD-09** | Statement presets & pure-Python PDF export | **`ACCEPTED`** | Preset filter tests + `fpdf2` (`< 15 MB` RAM) + formula-safe CSV tests | `FR-22`, `FR-23`, `ADR-014` | Resolved | Support `last_30_days`, `current_month`, `previous_month`, `custom` (`<= 366d` / `10,000` rows) using **`fpdf2`** (`< 15 MB` RAM) + CSV export | **ACCEPTED** |
| **OD-10** | `Project Scope v0.1 (Draft)` Google Doc inspection | **`ACCEPTED`** | PRD baseline alignment checks | Role Brief §2, `ADR-005` | Resolved | Treat [paysplit-prd-v1.2.md](file:///home/engbede/projects/PaySplit/docs/paysplit-prd-v1.2.md) as the authoritative PRD baseline | **ACCEPTED** |
| **OD-11** | Figma Web and Mobile visual design baseline | **`ACCEPTED`** | `375px`/`1280px` responsive & accessible semantic CSS verification | Role Brief §2, `ADR-005` | Resolved | Implement responsive (`375px` mobile / `1280px` desktop), accessible semantic CSS tokens ready for exact Figma visual alignment when screenshots are supplied | **ACCEPTED** |
| **OD-12** | Free-tier deployment (`vercel.json` proxy) & cron/worker draining | **`STAGE_1_PROBE_GATE`** *(Day 1–3 staging probe required)* | Live staging test of Vercel `/api/v1/:path*` proxy, Neon pooler, Render cold start & `WORKER_CRON_SECRET` drain | `FR-24`, `ADR-006`, `ADR-014` | Engineering staging probe | Immediate async in-process outbox drain handles live UX; Day 2/3 staging probe verifies Render sleep recovery + external `/internal/worker/drain` cron | Probe gate |
| **OD-13** | Partial reversal webhook support & provider evidence | **`STAGE_1_PROBE_GATE`** *(Day 1 real sandbox probe required)* | Live Paystack transfer reversal sandbox evidence clarifying full vs. partial webhook events | `OD-01`, `FR-28`, `ADR-011` | Engineering Day 1 probe | Support cumulative full/partial schema paths; verify actual Paystack reversal webhook payload in Day 1 probe | Probe gate |
| **OD-14** | Final Chart of Accounts, provider fee policy (`PRD §14 #8`) & balance convention | **`ACCEPTED`** | Trial-balance & `NUMERIC` reconciliation tests (`0` drift) | `database-design.md` §2–§3, `ADR-002`, `ADR-007` | Resolved | Approve 12-account chart, `SUM(CR - DR)` convention, & Alternative A pass-through net credit (`fee = 0` in Test Mode; `PROVIDER_FEE_WITHHELD` never revenue) | **ACCEPTED** |
| **OD-15** | Canonical `0..12` lock ordering & explicit vs. implicit PG lock boundaries *(mapped to `ADR-008`)* | **`ACCEPTED`** | Real-Postgres concurrency stress suite (`0` deadlocks) | `database-design.md` §4, **`ADR-008`** | Resolved | Approve canonical `0..12` ascending lock order + topological insertion + subset locking; prove deadlock freedom in PostgreSQL test suite | **ACCEPTED** |
