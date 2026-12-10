# PaySplit — System Architecture

> **Document:** `docs/architecture/system-architecture.md`
>
> **Product:** PaySplit
>
> **Architecture Style:** Modular Monolith (`13` Isolated Domain Modules, `28`-Entity PostgreSQL Design)
>
> **Requirements Baseline:** [PaySplit Role Brief & PRD v1.2](file:///home/engbede/projects/PaySplit/docs/paysplit-prd-v1.2.md) (`FR-01`–`FR-33`)
>
> **Assessment Delivery Constraint:** Fixed assessment deadline — December 15, 2026, 11:07 AM WAT
>
> **Governance Status:** **`ARCHITECTURE APPROVED — IMPLEMENTATION AUTHORIZED`** (`ADR-001`–`ADR-005`, `ADR-007`–`ADR-011`, `ADR-013` **`ACCEPTED`**; provider/hosting verification gates `OD-01`, `OD-06`, `OD-08`, `OD-12`, `OD-13` tracked as **`STAGE_1_PROBE_GATE`**)
>
> **Operating Mode:** Sandbox / Test Mode Only — Not Production-Ready

---

## 1. Purpose

This document defines the canonical proposed technical architecture for **PaySplit**.

PaySplit enables users to receive incoming funds into dedicated virtual collection accounts, isolate unclassified deposits until qualifying salary confirmation passes, and allocate confirmed salary funds across internal savings wallets (`USER_SAVINGS`) and external payout beneficiaries according to deterministic user-configured rules.

The architecture covers:

- Secure customer and administrator authentication, email verification, and regional identity verification (KYC + liveness).
- Dedicated virtual salary collection accounts (`virtual_accounts`) and controlled incoming-credit classification (`PENDING_CLASSIFICATION` -> `CONFIRMED_SALARY` | `NON_SALARY_CREDIT`).
- Internal savings wallets (`USER_SAVINGS`) with informational targets and enabled Wallet-to-Salary return capabilities (`FR-11`, `OD-05` `ACCEPTED` Policy B `wallet_salary_returns`).
- Encrypted external beneficiary management (`beneficiaries`), resolution, and split rules (`allocation_rules`) supporting fixed kobo and basis-point (`percentage_bps`) allocations.
- Deterministic automatic and manual (`Run Now`) split executions (`split_executions`, `split_execution_items`) with funding-source attribution (`split_execution_funding_sources`).
- Immutable double-entry financial ledger (`ledger_journals`, `ledger_entries`) across a 12-account Chart of Accounts.
- Two-phase external payout reservations and transfers (`payout_transfers`), crash-safe fenced transactional outbox processing (`outbox_jobs`), reversals (`payout_reversal_events`), chargebacks (`collection_refund_events`), and typed reconciliation conflicts (`reconciliation_conflicts`).
- Transaction history, receipts, formula-safe exports, notifications, and tiered administrative operations with immutable audit trails (`audit_logs`).

---

## 2. Architectural Principles

### 2.1 Financial Correctness First
No financial operation may create or destroy value through rounding drift, floating-point error, duplicate retries, stale background workers, or race conditions. Every movement must balance ($\sum \text{CREDIT} = \sum \text{DEBIT}$), retain funding-source attribution, and reconcile cleanly against persisted ledger and source records.

### 2.2 Single Modular Monolith (`ADR-001` — `ACCEPTED`)
PaySplit runs as one Python + FastAPI backend application with `13` strictly separated internal domain modules sharing one PostgreSQL 15+ database inside single ACID transactions (`ledger` acts as the sole balance writer). Microservices or separate Go services are explicitly rejected (`ADR-001`) to avoid distributed-saga complexity within the assessment timeline while keeping module interfaces clean for future extraction.

### 2.3 Provider Independence & Honesty About Sandbox Capabilities
External providers are **proposed provider** integrations (`Paystack Test Mode`, `Dojah Sandbox`, `Brevo`/`Resend Sandbox`) accessed through isolated **candidate adapter** `Protocol` interfaces. PaySplit performs **zero automatic runtime provider switching** on financial operations (preventing split-brain state), strictly distinguishes **documented provider capabilities** (from official vendor docs) from **verified sandbox capabilities** (**currently None — `0` live sandbox tests executed**), and links every unverified integration behavior to an explicit **unresolved provider dependency** (`OD-01`, `OD-02`, `OD-05`, `OD-06`, `OD-07`, `OD-08`, `OD-13`).

### 2.4 Explicit State Discipline & Confirmation Before Settlement
An HTTP `200`/`201` on transfer initiation or a DVA credit webhook is never conflated with final settlement, qualifying salary eligibility, or verified sandbox support:
- An external **committed payout reservation** (`PAYOUT_RESERVED`, `USER:PAYOUT_IN_TRANSIT`) is distinct from an accepted provider submission (`POST /transfer` `200`/`201` -> `OTP_REQUIRED` | `PENDING`) and from an **authoritatively settled external transfer** (`PAYOUT_SETTLED` upon verified webhook or `verify`).
- Incoming settled collection credits enter **`USER:NON_SALARY_HOLD`** (`PENDING_CLASSIFICATION`) first and cannot trigger splits until an approved classification rule promotes eligible funds to **`CONFIRMED_SALARY`** in **`USER:SALARY_CLEARING`** (`OD-02`).
- Provider timeouts remain `UNCERTAIN` (`payout_transfers.status = 'UNCERTAIN'` + `idempotency_records.status = 'UNCERTAIN_PENDING_RECONCILIATION'`) and never release funds or re-submit `POST /transfer` until reconciled.

### 2.5 Security by Default & Least-Privilege PostgreSQL Roles
Authentication, RBAC (`STANDARD_ADMIN` vs. `FINANCE_ADMIN` + step-up), `require_email_verified_user` vs. `require_eligible_user` KYC gates, CSRF/CORS, rate limits, field encryption, redaction, and PostgreSQL ownership/column privileges (`paysplit_owner` vs. `paysplit_app`) are enforced in backend and database layers—never trusted to frontend controls or caller-settable DB GUCs.

### 2.6 Testability Without Misrepresentation
Domain logic (integer arithmetic, tie-breaking, state transitions) uses deterministic unit tests with fakes, while persistence, privilege boundaries, triggers, lock ordering, and concurrency invariants must pass against **real PostgreSQL**. Assessment E2E paths must run against genuine provider sandboxes (no fabricated webhooks or fake pay-in events).

---

## 3. Technology Architecture, Topology & Governance Status

### 3.1 Frontend (`ADR-005` & `OD-11` — `ACCEPTED` Semantic/Responsive Styling)

| Technology | Responsibility |
| :--- | :--- |
| **HTML5** | Semantic page structure and accessible form landmarks (`<label>`, validation feedback) |
| **CSS3** | Modular stylesheets (`tokens.css`, `base.css`, `layout.css`, `components.css`, `animations.css`), desktop tables adapting cleanly to `375px` mobile lists |
| **JavaScript** | Application behavior, client state, explicit `BigInt` integer-kobo formatting (avoiding `2^53 - 1` `Number` precision loss) |
| **React** | Reusable components, protected user/admin routing, clear loading/empty/error states (all `12` PRD §10.7 states + `8` safety states) |
| **Vite** | Local dev server and production SPA build |

Frontend design and organization rules:
- Follow supplied **Figma Web + Mobile designs** (`node-id=1-8` — **`OD-11` `ACCEPTED` Baseline**): build responsive (`375px` mobile / `1280px` desktop), accessible semantic CSS tokens ready for exact Figma visual alignment when screenshots are supplied.
- Keep all HTTP calls inside dedicated OpenAPI-3.1-derived `src/services/*` modules with zero raw `fetch` or token storage in `localStorage`/`sessionStorage` (access JWT held in JS memory only).

**Proposed `frontend/` Organizational Structure** *(no source files exist yet; `frontend/` contains only `.gitkeep`)*:

```text
frontend/
├── public/
├── src/
│   ├── assets/
│   ├── components/
│   ├── layouts/
│   ├── pages/
│   │   ├── auth/
│   │   ├── onboarding/
│   │   ├── dashboard/
│   │   ├── wallets/
│   │   ├── beneficiaries/
│   │   ├── split-rules/
│   │   ├── transactions/
│   │   ├── settings/
│   │   └── admin/
│   ├── services/
│   ├── hooks/
│   ├── context/
│   ├── utils/
│   ├── styles/
│   ├── App.jsx
│   └── main.jsx
├── index.html
├── package.json
└── vite.config.js
```

### 3.2 Backend & Persistence (`ADR-001` — `ACCEPTED` Tech Direction)

| Layer | Technology | Responsibility |
| :--- | :--- | :--- |
| **API / Monolith** | Python + FastAPI + Pydantic v2 | Versioned REST API under `/api/v1`, strict decimal-string kobo validation, OpenAPI 3.1 contract generation |
| **ORM / Migrations** | SQLAlchemy (async) + Alembic | Canonical `28`-entity persistence (`BIGINT` kobo, `NUMERIC` sums), schema migrations under `paysplit_owner` DDL role |
| **Database** | PostgreSQL 15+ (`Neon Free Tier` proposed) | Authoritative transactional store, row locks, triggers, composite FKs, double-entry ledger, fenced `outbox_jobs` |

### 3.3 Approved Free-Tier Hosting & Environments (`ADR-006`, `ADR-014` — `STAGE_1_PROBE_GATE` `OD-12`)

- **Deployment Stack (`ADR-006`, `STAGE_1_PROBE_GATE` `OD-12`):** Frontend SPA on **Vercel Hobby** with **`vercel.json` `/api/v1/:path*` rewrite proxy** to the **Render Free Web Service** backend (`512 MB` RAM limit, `15 min` inactivity spin-down) so SPA and API share one browser origin for `SameSite=Strict` cookies and CSRF, backed by **Neon Free Tier** PostgreSQL (persistent storage avoiding Render Postgres 30-day expiry).
- **Environments:** Separate `local`, `test` (automated PostgreSQL suite), and `sandbox` demonstration environments (`SANDBOX_MODE=true` startup guard aborts if live keys `sk_live_`/`pk_live_` are present; zero real money processed).
- **Dual-Trigger Worker / Outbox Drain (`OD-12` `STAGE_1_PROBE_GATE`):** Because Render Free provides no always-on worker process, PaySplit triggers an **immediate async in-process outbox drain** right after webhook and `Run Now` DB commits for fast interactive dispatch, paired with an authenticated scheduler hitting `POST /api/v1/internal/worker/drain` (`WORKER_CRON_SECRET`) for crash recovery, overdue reconciliation, and Render sleep wakeups.

### 3.4 Section-by-Section Governance Status

| Architecture Area | Baseline References | Status | Gate / Conditions |
| :--- | :--- | :--- | :--- |
| **Backend & Frontend Tech Stack** | `ADR-001`, `ADR-005` (§2.2, §3.1–§3.2) | **`ACCEPTED`** | Responsive `375px`/`1280px` semantic CSS tokens ready for Figma alignment (`OD-11` `ACCEPTED`) |
| **13 Domain Modules & `16`-Prefix API Topology** | §4, §5, §8, `api-contract-plan.md` | **`ACCEPTED`** | Locked for implementation (`POST /api/v1/auth/close-account`, sorted `/rules`, full `linked_rule` embeds) |
| **Chart of Accounts & Alternative A Fee Model** | §6.1–§6.2, §7.2, `ADR-002`, `ADR-007` | **`ACCEPTED`** | `OD-14` accepted (12 accounts, `SUM(CR - DR)`, pass-through net credit; Test Mode `fee = 0`) |
| **12-Table Lock Order, Insertion & Outbox Fencing** | §6.3, §6.5, §7.2, §7.4, `ADR-008`, `ADR-014` | **`ACCEPTED`** | `OD-15` accepted; real PostgreSQL concurrency/privilege tests run during implementation |
| **Security & `ADR-011` Privilege Model** | §6.7, §10, `security-design.md`, `ADR-011`, `ADR-013` | **`ACCEPTED`** | `vercel.json` proxy, `portal_scope`, pre-UUID AAD, `ledger_entries.user_id` trigger, idempotent `CREATE ROLE paysplit_app` |
| **Salary Classification (`OD-02` Auto-Promotion)** | §5.3, §7.2, `ADR-009` | **`ACCEPTED`** | Auto-promotes active DVA inflows `NON_SALARY_HOLD -> SALARY_CLEARING` in same tx; manual `/classify` preserved |
| **Manual `Run Now` Option A (`OD-03`, `OD-04`)** | §5.7, §7.4, `ADR-003`, `ADR-010` | **`ACCEPTED`** | Targets single source (`salary_payment_id` or `wallet_salary_return_id`), `%` against selected source principal |
| **Wallet-to-Salary Policy B (`OD-05`, `FR-11`)** | §5.4, §6.6, §8, `ADR-004` | **`ACCEPTED`** | Enabled (`WALLET_TO_SALARY_MOVEMENT_ENABLED=true`) under `wallet_salary_returns` |
| **International KYC Scope (`OD-07`) & `fpdf2` (`OD-09`)** | §5.2, §5.8, §8, `ADR-012`, `ADR-014` | **`ACCEPTED`** | `NG` primary + `GH`/`GB`/`US` metadata/liveness profile; `fpdf2` (`< 15 MB` RAM) + 4 date presets |
| **PRD Baseline & Responsive Figma Alignment (`OD-10`, `OD-11`)** | §3.1, §14, `ADR-005` | **`ACCEPTED`** | `paysplit-prd-v1.2.md` authoritative; semantic tokens ready for Figma visual polish |
| **Live Sandbox Probes & Cron Verification** | §3.3, §7.7, §9, `ADR-006`, `ADR-012`, `ADR-014` | **`STAGE_1_PROBE_GATE`** | Real Day 1–3 sandbox verification required for **`OD-01`**, **`OD-06`**, **`OD-08`**, **`OD-12`**, **`OD-13`** (never mocked) |

---

## 4. High-Level System Architecture

```mermaid
flowchart TB
    U[End User]
    A[Administrator]

    subgraph FE["React + Vite SPA (Vercel Hobby)"]
        WEB[PaySplit Web & Admin UI]
        API_CLIENT["src/services/* (OpenAPI 3.1 + BigInt)"]
    end

    subgraph BE["FastAPI Modular Monolith (13 Canonical Domain Modules — Render Free)"]
        identity[1. identity]
        kyc[2. kyc]
        collections[3. collections]
        wallets[4. wallets]
        beneficiaries[5. beneficiaries]
        rules[6. rules]
        allocation[7. allocation]
        ledger["8. ledger (Sole Balance Writer)"]
        payouts[9. payouts]
        reconciliation[10. reconciliation]
        notifications[11. notifications]
        administration[12. administration]
        audit[13. audit]
    end

    DB[("PostgreSQL 15+ (Neon Free)\n28 Entities | 0..12 Lock Order | outbox_jobs")]
    SCHED["External Cron -> POST /api/v1/internal/worker/drain\n(WORKER_CRON_SECRET — OD-12)"]
    DOJAH["Dojah Sandbox (BVN/NIN/Liveness — OD-06)"]
    PAYSTACK["Paystack Test Mode (DVA/Bank/Transfers — OD-01, OD-08, OD-13)"]
    EMAIL["Brevo / Resend Sandbox"]

    U --> WEB
    A --> WEB
    WEB --> API_CLIENT

    API_CLIENT --> identity
    API_CLIENT --> kyc
    API_CLIENT --> collections
    API_CLIENT --> wallets
    API_CLIENT --> beneficiaries
    API_CLIENT --> rules
    API_CLIENT --> allocation
    API_CLIENT --> ledger
    API_CLIENT --> payouts
    API_CLIENT --> reconciliation
    API_CLIENT --> notifications
    API_CLIENT --> administration

    collections --> ledger
    wallets --> ledger
    allocation --> ledger
    allocation --> payouts
    allocation --> notifications
    payouts --> ledger
    reconciliation --> ledger
    administration --> collections
    administration --> reconciliation

    identity & kyc & collections & wallets & beneficiaries & rules & allocation & payouts & reconciliation & administration --> audit
    identity & kyc & collections & wallets & beneficiaries & rules & allocation & ledger & payouts & reconciliation & notifications & administration & audit --> DB

    SCHED --> payouts
    SCHED --> reconciliation
    SCHED --> notifications

    kyc <--> DOJAH
    collections <--> PAYSTACK
    beneficiaries <--> PAYSTACK
    payouts <--> PAYSTACK
    reconciliation <--> PAYSTACK
    PAYSTACK -->|HMAC-SHA512 Webhooks| collections
    notifications --> EMAIL
    identity --> EMAIL
```

All `13` modules execute inside one FastAPI process sharing PostgreSQL 15+; arrows between modules represent in-process application calls within ACID database boundaries, not network RPC boundaries.

---

## 5. Backend Module Responsibilities (`13` Canonical Modules)

### Module Ownership & Transaction Boundaries

| # | Module Identifier | Business Operations Owned | Ledger Postings Requested (via `ledger`) | DB Transaction vs. External HTTP Boundary |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **`identity`** | Registration (`first_name`, `last_name`), Argon2id hashing, email verification, `HS256` JWT + refresh `family_id` rotation, CSRF/auth, password reset, profile (`country_code`, `phone`) | None | Commits DB tokens + `outbox_jobs` before sending verification/reset emails |
| 2 | **`kyc`** | Consent capture, BVN/NIN submission (`KYC_HASH_PEPPER`), optional OTP challenge, liveness session tracking, 7-state KYC enum, `require_email_verified_user` vs. `require_eligible_user` (`FR-06`) | None | Dojah HTTPS calls execute strictly outside DB write locks; result commits in short ACID tx |
| 3 | **`collections`** | Paystack DVA provisioning, informational `expected_salary_day` (month-end clamped), HMAC-SHA512 webhook ingress (`webhook_events`), incoming credit isolation & salary classification, collection chargebacks | `UNCLASSIFIED_CREDIT_RECEIVED`, `CREDIT_CLASSIFIED_AS_SALARY`, `COLLECTION_REFUND` | Webhook verify + `0..12` locks + `NON_SALARY_HOLD` / `collection_refund_events` commit atomically; DVA HTTP runs outside DB locks |
| 4 | **`wallets`** | Customer `USER_SAVINGS` wallet CRUD, target `target_amount_kobo` / `progress_bps` tracking, delete guards (`balance = 0`, no active rules/pending tx), flag-gated `WALLET_TO_SALARY` (`FR-11`, `OD-05`) | `WALLET_TO_SALARY` (only when `OD-05` approved & flag enabled) | Atomic DB tx under canonical `12`-table lock order (`allocation_rules` before `wallets`) |
| 5 | **`beneficiaries`** | Bank directory lookup, account name resolution, AES-256-GCM encrypted NUBAN local storage (`BENEFICIARY_HASH_PEPPER`), lazy Paystack recipient sync post-KYC (`FR-06`, `FR-12`) | None | Paystack `/bank`, `/bank/resolve`, `/transferrecipient` execute outside DB locks |
| 6 | **`rules`** | Fixed (`kobo <= 922337203685477`) & `percentage_bps` (`1..10000`) CRUD, 1-rule-per-destination uniqueness, `DRAFT -> ACTIVE` confirm, pause/resume/archive, `effective_operational_status` | None | Atomic DB tx under `12`-table lock order (`users -> allocation_rules -> beneficiaries -> wallets`) |
| 7 | **`allocation`** | Deterministic `AUTOMATIC` (`1/salary`) and `MANUAL` `Run Now` (`preview` + `Idempotency-Key` confirm; **`OD-03` & `OD-04` `ACCEPTED` Option A**), rule sorting, skip-insufficient evaluation | `WALLET_ALLOCATION`, `PAYOUT_RESERVED` | **Tx 1** commits ledger entries, `split_executions`, `split_execution_funding_sources`, `split_execution_items`, `INITIATED` transfers, and `outbox_jobs` before any transfer HTTP |
| 8 | **`ledger`** | **Sole writer** of `ledger_journals`, `ledger_entries`, `wallets.balance_kobo`; trial-balance/equation integrity, transaction history, receipts, CSV (formula-safe) & PDF (`OD-09`) statements | **Owns all postings** across 12 Chart accounts | Executes strictly inside caller's ACID transaction under `0..12` canonical locks |
| 9 | **`payouts`** | Fenced `outbox_jobs` transfer dispatch, OTP finalization, `transfer.success`/`failed`/`reversed` webhook handling, `payout_reversal_events`, `payout_reversal_funding_restorations` | `PAYOUT_SETTLED`, `OUTBOUND_PROVIDER_FEE`, `PAYOUT_REVERSED` | External Paystack `POST /transfer` executes outside DB locks; **Tx 2** locks `#8 -> #10` monotonically without reverting terminal/reversal states |
| 10 | **`reconciliation`** | `PENDING`/`UNCERTAIN` transfer polling (`GET /transfer/verify/{reference}`), ledger projection & `NUMERIC` drift checks, typed `reconciliation_conflicts` lifecycle | `PAYOUT_SETTLED`, `PAYOUT_REVERSED`, `RECONCILIATION_DISCREPANCY`, `RECONCILIATION_RESOLVED` | Provider verify HTTP runs outside DB locks; resolution (`FINANCE_ADMIN` + step-up) commits atomically under `1..12` |
| 11 | **`notifications`** | Notification preferences (`FR-24`), idempotent in-app notifications, email alerts, monthly split summary (`FR-24`) | None | `notifications` + `outbox_jobs` created in caller's financial tx; email HTTP sent outside DB lock (**at-least-once**) |
| 12 | **`administration`** | Dedicated `/api/v1/admin/*` portal/auth (`users.role='ADMIN'`, `admin_tier`), KPIs (`CONFIRMED_SALARY` only), user/destination/split inspection, DLQ outbox replay, Admin test-pay-in (`FR-32`, `OD-08`) | None directly (delegates to `collections`/`reconciliation`) | Admin test-pay-in awaits authoritative provider webhook before `CONFIRMED_SALARY`; `audit_logs` on all mutations |
| 13 | **`audit`** | Immutable security, administrative, and financial state-transition logging (`audit_logs`) with PII/secret stripping | None | Written atomically inside the audited mutation's DB transaction (`BEFORE UPDATE OR DELETE` protected) |

### Detailed Module Specifications

#### 5.1 `identity`
Owns registration (`first_name`, `last_name`), `Argon2id` password hashing, verification/reset single-use hashed tokens (`password_reset_tokens.portal_scope IN ('USER', 'ADMIN')`), `POST /api/v1/auth/close-account` (`FR-25`, step-up `current_password`, `409` if balances `> 0` or `PENDING`/`UNCERTAIN` transfers exist), opaque refresh tokens (`family_id` rotation + reuse-detection family revocation via same-origin Vercel `/api/v1/:path*` proxy `SameSite=Strict`), `HS256` 15-minute in-memory JWTs (`aud: "paysplit-web"` vs. `"paysplit-admin"`), profile updates (`country_code`, `phone`), and RBAC enforcement. Administrators share `users` (`CHECK (role, admin_tier)`) while strictly isolating `/api/v1/admin/auth/*` routes and verifying DB-fresh `admin_tier` and `is_active` per admin request.

#### 5.2 `kyc`
Captures explicit user consent, submits Nigeria (`NG`: `BVN` or `NIN` + Liveness) and one lightweight international profile (`GH`/`GB`/`US`: `PASSPORT` or `NATIONAL_ID` metadata in `international_fields_json` + liveness session, `OD-07` **`ACCEPTED`**) via the **candidate Dojah Sandbox adapter** (`STAGE_1_PROBE_GATE` **`OD-06`**), hashes identifiers via `KYC_HASH_PEPPER`, masks displayed numbers (`***8901`), never stores raw biometrics/binary document blobs in PostgreSQL, maps the 7 PRD KYC states, and enforces `require_email_verified_user` vs. `require_eligible_user` (`kyc_status = 'APPROVED'`) separately from email verification.

#### 5.3 `collections`
Interfaces with the **candidate Paystack Test Mode adapter** (`POST /dedicated_account`, **`STAGE_1_PROBE_GATE` `OD-01`**; `FR-07`), stores informational month-end-clamped `expected_salary_day` (`FR-08`, never independently triggering splits), verifies `x-paystack-signature` (`HMAC-SHA512` over raw bytes), deduplicates `webhook_events` (`UNIQUE (provider, provider_event_key)`), posts settled DVA inflows (`charge.success` matching an active `virtual_accounts.account_number` or `is_admin_test_payin`) to **`USER:NON_SALARY_HOLD` first** (`UNCLASSIFIED_CREDIT_RECEIVED`) and **immediately auto-promotes in the same ACID transaction** to **`USER:SALARY_CLEARING`** (`CREDIT_CLASSIFIED_AS_SALARY`, `CONFIRMED_SALARY`, **`OD-02` `ACCEPTED`**), triggering the `AUTOMATIC` split. Retains `USER:NON_SALARY_HOLD` and `POST /api/v1/collections/salary-payments/{id}/classify` for manual audit/override, and processes `collection_refund_events` independently of payouts/executions.

#### 5.4 `wallets`
Manages customer goal wallets (`wallet_type = 'USER_SAVINGS'`, `account_scope = 'USER'`), embeds full `linked_rule` objects on `GET /api/v1/wallets/{id}`, tracks optional targets (`target_amount_kobo`, informational `progress_bps` only), enforces archive guards (`DELETE /api/v1/wallets/{id}` rejects if `balance_kobo > 0`, active/paused/draft rules reference it, or pending commitments exist), and enables **`FR-11` Wallet-to-Salary (`POST /api/v1/wallets/{id}/move-to-salary`)** (`WALLET_TO_SALARY_MOVEMENT_ENABLED=true`, **`OD-05` `ACCEPTED`**) under **Policy B (`wallet_salary_returns`)**, creating an unlinked return pool (composite-FK constrained to the user's `USER_SAVINGS` wallet) without mutating historical `salary_payments`.

#### 5.5 `beneficiaries`
Looks up banks (`GET /api/v1/beneficiaries/banks`) and resolves account names (`POST /api/v1/beneficiaries/resolve`) via the **candidate Paystack Test Mode adapter** (`STAGE_1_PROBE_GATE` **`OD-01`**), **pre-generates `beneficiaries.id` UUID in Python prior to AES-256-GCM encryption** (`AAD = f"{user_id}:{beneficiary_id}"` bound on `INSERT`) plus HMAC hashes (`BENEFICIARY_HASH_PEPPER`), returns masked numbers (`******7890`) and embeds full `linked_rule` objects on `GET /api/v1/beneficiaries/{id}`, preserves historical transfer records on soft-delete, and delays Paystack `POST /transferrecipient` sync until post-KYC eligibility (`FR-06`).

#### 5.6 `rules`
Maintains `allocation_rules` targeting either a `USER_SAVINGS` wallet (`target_wallet_id`) or a beneficiary (`target_beneficiary_id`), returning `GET /api/v1/rules` deterministically ordered by **`priority ASC, created_at ASC, id ASC`**, enforcing `priority` `1..10`, 1-rule-per-destination uniqueness, mutual exclusion between `fixed_amount_kobo` (`1..922337203685477`) and `percentage_bps` (`1..10000`), `DRAFT -> ACTIVE` confirmation (KYC-gated), pause/resume/archive, and `effective_operational_status` + `blocked_reason` reporting.

#### 5.7 `allocation`
Evaluates eligible unallocated funds deterministically:
- **Integer Math & Caps:** Evaluates `allocation_kobo = (base_kobo * percentage_bps) // 10000` using arbitrary-precision Python `int` (and `NUMERIC` in PostgreSQL), never exceeding `unallocated_available_kobo` or single-item cap `922337203685477` kobo.
- **Insufficient-Funds Behavior:** Fixed and percentage rules passing available-funds checks reserve/apply in full; insufficient rules record **`SKIPPED_INSUFFICIENT_FUNDS`** (no partial rule fulfillment) and evaluation continues to subsequent rules; unallocated remainder stays in `USER:SALARY_CLEARING`.
- **Automatic vs. Manual `Run Now` (`OD-03`, `OD-04` Option A `ACCEPTED`):** At most one `AUTOMATIC` split is permitted per confirmed salary (`UNIQUE (salary_payment_id) WHERE execution_mode = 'AUTOMATIC'`), using confirmed salary `net_amount_kobo` as percentage base. **Manual `Run Now` (`FR-18`)** (`POST /api/v1/allocations/run-now/preview` + `Idempotency-Key` confirm) targets **one selected `salary_payment_id` or `wallet_salary_return_id`** (defaulting to oldest unallocated `CONFIRMED_SALARY` when omitted) and calculates `%` rules against that source's `net_amount_kobo` (or `wallet_salary_returns.amount_kobo`), revalidating locked balances/rules and triggering immediate async outbox drain right after DB commit.
- **Reservation vs. Settlement:** `allocation` Tx 1 commits wallet allocations immediately (`APPLIED`) and commits payout reservations (`PAYOUT_RESERVED` / `split_execution_items.status = 'PENDING'`), never treating a reservation as a settled external transfer.

#### 5.8 `ledger`
Sole authoritative writer of `ledger_journals`, `ledger_entries` (enforcing `user_id` `BEFORE INSERT` trigger + `COUNT(DISTINCT user_id) <= 1` `DEFERRABLE` commit check), and `wallets.balance_kobo` across all `12` Chart accounts (`§6.1`). Enforces `BEFORE UPDATE OR DELETE` immutability triggers, `DEFERRABLE` balanced/non-empty journal checks at `COMMIT`, unified `SUM(CREDIT) - SUM(DEBIT)` projections, exact persisted per-salary and unlinked-return accounting equations, formula-safe CSV statement export, and **`fpdf2`** (`< 15 MB` RAM) PDF statements across presets (`last_30_days`, `current_month`, `previous_month`, `custom`, **`OD-09` `ACCEPTED`**).

#### 5.9 `payouts`
Claims `PAYOUT_DISPATCH` jobs from `outbox_jobs` using fenced claims, submits transfer instructions via the **candidate Paystack Test Mode adapter** (`POST /transfer`, `reference = idempotency_reference`; documented capability, with server-side `reference` idempotency and reversal/OTP sandbox behavior unverified under **`OD-01`**, **`OD-13`**) strictly outside DB locks, applies Tx 2 monotonic transitions without equating request acceptance to final settlement, enforces `UNCERTAIN` hold (`idempotency_records.status = 'UNCERTAIN_PENDING_RECONCILIATION'`) on HTTP timeout/5xx/lost lease without blind retries, processes `transfer.success`/`failed`/`reversed` webhooks, inserts immutable `payout_reversal_events` + source-specific `payout_reversal_funding_restorations`, updates derived reversal projections strictly via `paysplit_owner`-owned `SECURITY DEFINER` triggers, and never reverses unrelated `USER_SAVINGS` wallet allocations.

#### 5.10 `reconciliation`
Verifies overdue `PENDING`/`UNCERTAIN` payouts (`GET /transfer/verify/{reference}` via the candidate Paystack adapter; **`OD-01`**), detects post-restoration `SUCCESS` contradictions (`PAYOUT_CONTRADICTION`) and chargeback shortfalls (`SALARY_CHARGEBACK_SHORTFALL`, `NON_SALARY_CHARGEBACK_SHORTFALL`) into `SYSTEM:RECONCILIATION_SUSPENSE` + typed `reconciliation_conflicts` (never forcing negative user balances), executes `NUMERIC` drift audits across `wallets` and `salary_payments` / `wallet_salary_returns`, and enforces `FINANCE_ADMIN` + step-up password confirmation for conflict resolution (`RESOLVED_PROVIDER_REFUND`, `RESOLVED_USER_RECOVERY`, `RESOLVED_PLATFORM_WRITEOFF`).

#### 5.11 `notifications`
Persists notification preferences (`FR-24`), mandatory compliance/security alerts, and idempotent notification records inside originating ACID transactions, while sending outbound email asynchronously via fenced `outbox_jobs` (`EMAIL_DISPATCH`) using **candidate email adapters** (`Brevo`/`Resend` Sandbox — documented capabilities unverified locally; real test-inbox delivery required) with **at-least-once delivery** semantics. Notifications reflect authoritative outcomes and never drive financial state transitions.

#### 5.12 `administration`
Exposes separated `/api/v1/admin/*` endpoints for `STANDARD_ADMIN` (read-only KPIs counting `CONFIRMED_SALARY` only, users, masked destinations, salary/split inspection, conflicts list, outbox status, email-job replay, audit logs) and `FINANCE_ADMIN` (`test-payin`, reconciliation runs, financial/webhook outbox replay, conflict resolution with step-up auth). Admin test-pay-in (`FR-32`, **`OD-08` `STAGE_1_PROBE_GATE`**) must flow through the provider's authentic webhook path verified on Day 1 rather than fabricating pay-in events.

#### 5.13 `audit`
Records actor (`actor_user_id`, `actor_type`), action, resource, correlation `request_id`, IP, and redacted metadata into append-only `audit_logs` inside the audited mutation's transaction, stripping passwords, JWTs, refresh cookies, raw BVN/NIN, unmasked NUBANs, and API/HMAC secrets.

---

## 6. Database, Financial & Concurrency Architecture (`28`-Entity Schema)

Full SQL DDL constraints, triggers, and schemas are defined in [database-design.md](file:///home/engbede/projects/PaySplit/docs/architecture/database-design.md). Key binding invariants:

### 6.1 12-Account Chart of Accounts & Ledger Invariants (`ADR-002`, `ADR-007`, `OD-14`)
- **4 `USER` Accounts (`account_scope = 'USER'`, `CHECK balance_kobo >= 0`):** `SALARY_CLEARING` (available confirmed salary), `USER_SAVINGS` (internal goal wallets), `PAYOUT_IN_TRANSIT` (escrow for pending/uncertain outbound transfers), `NON_SALARY_HOLD` (quarantine for incoming unclassified/non-salary inflows).
- **8 `SYSTEM` Accounts (`account_scope = 'SYSTEM'`, signed allowed):** `COLLECTION_CLEARING` (`DR`), `EXTERNAL_SETTLEMENT_CONTROL` (`CR`), `PROVIDER_FEE_WITHHELD` (`CR` — Paystack-retained incoming fee offset, **never PaySplit revenue**), `PROVIDER_FEE_EXPENSE` (`DR`), `PAYSPLIT_FEE_REVENUE` (`CR` — unused in v1 sandbox), `RECONCILIATION_SUSPENSE` (`DR`), `PROVIDER_RECEIVABLE` (`DR`), `PLATFORM_LOSS_WRITEOFF` (`DR`).
- **Unified Projection & Equations:** Every account stores `balance_kobo = SUM(CREDIT) - SUM(DEBIT)`, giving global trial balance $\sum \text{balance\_kobo} = 0$. Confirmed salary invariant maps strictly to persisted columns:
  `salary_payments.unallocated_available_kobo + (D_s - R_s) + C_s = salary_payments.net_amount_kobo + W_s`
  and unlinked wallet-return invariant maps strictly to:
  `wallet_salary_returns.unallocated_available_kobo + (D_r - R_r) + C_r = wallet_salary_returns.amount_kobo`
  where `wallet_salary_returns.source_wallet_id` and `salary_funding_adjustments.source_wallet_id` (`WALLET_TO_SALARY_RETURN`) enforce composite FK parity `(source_wallet_id, user_id, source_account_scope = 'USER', source_wallet_type = 'USER_SAVINGS')` to the user's own `USER_SAVINGS` wallet.

### 6.2 Monetary Caps & Overflow-Safe Arithmetic
- Every single-item monetary column across `#9`, `#11`, `#12`, `#13`, `#14`, `#15`, `#17`, `#18`, `#20`, `#21`, `#22`, `#23`, and `#25` enforces DDL `CHECK (<= 922337203685477)` (`floor(INT64_MAX / 10000)` kobo).
- All multi-row SQL sums (`SUM(...)`), trigger validations, and percentage expressions evaluate natively in PostgreSQL **`NUMERIC`** (never truncating `SUM()` via `::BIGINT`), checking signed 64-bit bounds prior to updating `BIGINT` accumulators (`wallets.balance_kobo`, `split_executions.total_*_kobo`).
- All JSON request/response monetary amounts serialize as decimal-string integer kobo (`^(0|[1-9][0-9]*)$`).

### 6.3 Canonical 12-Table Lock Order, Topological Insertions & Implicit Lock Boundaries (`ADR-008`, `OD-15`)
All multi-row financial transactions acquire explicit `SELECT ... FOR UPDATE` locks strictly in global ascending order (`id ASC` per table):
> **(`0. webhook_events` single-row claim if inline) -> `1. users` -> `2. virtual_accounts` -> `3. salary_payments` -> `4. wallet_salary_returns` -> `5. allocation_rules` -> `6. beneficiaries` -> `7. split_executions` -> `8. split_execution_items` -> `9. split_execution_funding_sources` -> `10. payout_transfers` -> `11. reconciliation_conflicts` -> `12. wallets`**

Transactions respect five separated concurrency categories:
1. **Existing-Row Explicit Locks (`0..12`, `id ASC`)** — excluding `idempotency_records` (short pre/post transactions), `outbox_jobs` (standalone `FOR UPDATE SKIP LOCKED` claims), and append-only event/ledger tables.
2. **Foreign-Key Implicit `FOR KEY SHARE` Locks** — pre-locking mutable parents in `0..12` before child `INSERT`s guarantees stronger `FOR UPDATE` ownership is already held.
3. **Newly Inserted Rows & Topological Insertion Order** — newly inserted tuples execute strictly parent-before-child after `0..12` locks (`ledger_journals` before `ledger_entries` & domain/event rows; `split_executions` -> `split_execution_funding_sources` & `split_execution_items` -> `payout_transfers`; `payout_reversal_events` -> `payout_reversal_funding_restorations`).
4. **Unique-Index Insertion Contention** — `webhook_events`, `salary_payments`, `collection_refund_events` (`provider_refund_reference` / `webhook_event_id`), `AUTOMATIC` splits, `payout_transfers`, full/provider reversals, and `idempotency_records` serialize on B-tree index insertion.
5. **Trigger-Generated Locks** — `AFTER INSERT` triggers on `#22`/`#23` lock pre-locked `#10`/`#9` (`FOR UPDATE`), and `DEFERRABLE INITIALLY DEFERRED` constraint triggers run at `COMMIT`.

**Deadlock Verification Honesty:** Deadlock freedom is **NOT claimed** without real PostgreSQL concurrency testing across overlapping transactions.

### 6.4 Distinct Persisted States & Committed Reservation vs. External Settlement
- **`payout_transfers.status`:** `INITIATED | OTP_REQUIRED | PENDING | UNCERTAIN | SUCCESS | PARTIALLY_REVERSED | REVERSED | FAILED | RECONCILIATION_CONFLICT`.
- **`idempotency_records.status`:** `IN_PROGRESS | COMPLETED | UNCERTAIN_PENDING_RECONCILIATION | FAILED_BEFORE_DISPATCH` — enforced unique for both authenticated (`WHERE user_id IS NOT NULL`) and anonymous (`WHERE user_id IS NULL`) operations; timeout/drop post-Tx-1 enters `UNCERTAIN_PENDING_RECONCILIATION` (separate persisted state from `payout_transfers.status = 'UNCERTAIN'` and API error `409 UNCERTAIN_REQUIRES_RECONCILIATION`).
- **`split_execution_items.status`:** Exact 6-value enum `APPLIED | SKIPPED_INSUFFICIENT_FUNDS | PENDING | FAILED | PARTIALLY_REVERSED | REVERSED` (`WALLET` settles synchronously as `APPLIED` / `SKIPPED_INSUFFICIENT_FUNDS`; `BENEFICIARY` records `SKIPPED_INSUFFICIENT_FUNDS`, `PENDING` while transfer is `INITIATED | OTP_REQUIRED | PENDING | UNCERTAIN`, `APPLIED` upon `SUCCESS`, or `FAILED | PARTIALLY_REVERSED | REVERSED` retained if transfer reaches `RECONCILIATION_CONFLICT`).
- **`split_executions.status`:** Aggregate execution state (`PENDING | SUCCESSFUL | PARTIALLY_COMPLETED | FAILED`) evaluated across all items independently of external settlement (`PENDING` if any item is `PENDING` even when `USER_SAVINGS` items are already `APPLIED`; `SUCCESSFUL` if zero `PENDING` and all `APPLIED`; `PARTIALLY_COMPLETED` if zero `PENDING`, >=1 `APPLIED`/`PARTIALLY_REVERSED`, and >=1 skipped/failed/reversed; `FAILED` if zero `PENDING` and zero items remain `APPLIED`/`PARTIALLY_REVERSED`).

### 6.5 Durable Fenced Outbox & Dual-Trigger Draining (`outbox_jobs`)
Every async job (`WEBHOOK_PROCESS`, `EMAIL_DISPATCH`, `PAYOUT_DISPATCH`, `RECONCILIATION_CHECK`, `MONTHLY_SUMMARY`) uses:
- `claim_generation` (`BIGINT`) + `claim_fencing_token` (`UUID`) with strict state-coupled `CHECK`s across `PENDING`, `PROCESSING`, `COMPLETED`, `DEAD_LETTER`. Every transition **out of `PROCESSING`** (`COMPLETED`, retry `PENDING`, or `DEAD_LETTER`) resets `claim_fencing_token`, `claimed_by_worker_id`, `claimed_at`, and `lease_expires_at` back to `NULL`.
- `FOR UPDATE SKIP LOCKED` claims in standalone transactions (holding zero `0..12` locks) incrementing both `attempt_count` and `claim_generation` and issuing a new `claim_fencing_token` per claim/reclaim.
- Conditional worker finalization requiring `WHERE id = :id AND status = 'PROCESSING' AND claim_generation = :gen AND claim_fencing_token = :token AND claimed_by_worker_id = :worker_id` (`rowcount == 0` rejects stale workers as `STALE_WORKER_FENCED`).
- **Dual-Trigger Execution:** Immediate async in-process draining executes right after webhook and `Run Now` DB commits, backed by authenticated **`POST /api/v1/internal/worker/drain`** (`WORKER_CRON_SECRET`) for crash recovery and Render sleep wakeups (`STAGE_1_PROBE_GATE` `OD-12`).
- Strict `UNCERTAIN` hold on expired/ambiguous `PAYOUT_DISPATCH` leases blocking `POST /transfer` retries until reconciled (`GET /transfer/verify/{reference}` or verified webhook).

### 6.6 Chargebacks, Reversals & Conflict-Recovery Integrity
- **Chargebacks (`collection_refund_events`):** Independent of payouts/executions; non-unique `provider_dispute_reference` allows legitimate partial refunds under one dispute while `UNIQUE (provider, provider_refund_reference)` and `UNIQUE (webhook_event_id)` prevent duplicate postings, capped by `DEFERRABLE` `SUM(gross_refund_kobo) <= salary_payments.net_amount_kobo`.
- **Reversals (`payout_reversal_events` + `payout_reversal_funding_restorations`):** `is_full_reversal` `CHECK`, `UNIQUE WHERE is_full_reversal = TRUE`, deferred cumulative bounds (`<= amount_kobo` and `== restored_amount_kobo`), restoring `salary_payments` or `wallet_salary_returns` without touching `USER_SAVINGS`.
- **Conflict Recovery (`CONFLICT_USER_RECOVERY`):** For `FINANCE_ADMIN` + step-up `RESOLVED_USER_RECOVERY`, validates matching `(funding_source_type, salary_payment_id / wallet_salary_return_id)` against the conflict's restoration/salary row, enforces same-user FKs, caps recovery `<= source.unallocated_available_kobo` & `USER:SALARY_CLEARING.balance_kobo`, and commits source decrement, `RECONCILIATION_RESOLVED` ledger journal, conflict resolution, and immutable `salary_funding_adjustments` in one ACID transaction.

### 6.7 Database Role & Privilege Separation (`ADR-011`)
All tables, sequences, and triggers are owned by DDL role **`paysplit_owner`**; application traffic runs strictly as non-superuser, non-owner runtime role **`paysplit_app`** (never a member of `paysplit_owner`; `PUBLIC` revoked), provisioned via **idempotent `CREATE ROLE paysplit_app` bootstrap DDL** for Neon/CI compatibility. Derived projection columns (`payout_transfers.total_reversed_kobo`, `split_execution_funding_sources.restored_kobo`) are protected by column/table `REVOKE UPDATE` from `paysplit_app` paired with `paysplit_owner`-owned `SECURITY DEFINER` (`SET search_path = pg_catalog`, `REVOKE EXECUTE FROM PUBLIC`, valid SQL `COALESCE(...)`) `AFTER INSERT` triggers—using zero caller-settable GUC or `pg_trigger_depth()` checks. `ledger_entries.user_id` is populated via `BEFORE INSERT` trigger and verified per journal (`COUNT(DISTINCT user_id) <= 1`) by the `DEFERRABLE` commit trigger.

---

## 7. Core Business Workflows

### 7.1 Registration, Email Verification & KYC Onboarding (`FR-01`–`FR-06`)
1. User registers (`POST /api/v1/auth/register`); `identity` hashes password (`Argon2id`) and writes verification token + `EMAIL_DISPATCH` outbox job inside one transaction.
2. User verifies email (`POST /api/v1/auth/verify-email`), logs in (`HS256` memory token + `HttpOnly; SameSite=Strict` refresh cookie via Vercel `/api/v1/:path*` proxy + CSRF), and completes profile (`PATCH /api/v1/auth/profile`). `require_email_verified_user` enables pre-KYC wallet, local encrypted beneficiary (Python pre-generated `beneficiaries.id` UUID bound into `AAD`), and `DRAFT` rule creation.
3. User gives consent and submits `NG` (`BVN`/`NIN` + Liveness) or lightweight `GH`/`GB`/`US` (`PASSPORT`/`NATIONAL_ID` metadata + liveness, `OD-07` `ACCEPTED`) via `/api/v1/kyc/submit`, `/verify-code`, `/liveness` (`STAGE_1_PROBE_GATE` `OD-06`). Only `kyc_status = 'APPROVED'` satisfies `require_eligible_user`.

### 7.2 Dedicated Collection Account, Inflow Quarantine & Same-Tx Auto-Promotion (`FR-07`, `FR-08`, `OD-01` `STAGE_1_PROBE_GATE`, `OD-02` `ACCEPTED`)
1. KYC-approved user provisions Paystack DVA (`POST /api/v1/collections/virtual-account`). Expected salary date (`GET/PATCH /api/v1/collections/salary-settings`) is informational and never triggers splits.
2. Paystack sends `charge.success` (`POST /api/v1/webhooks/paystack`); `collections` verifies `HMAC-SHA512` raw signature and records/deduplicates `webhook_events` (`UNIQUE (provider, provider_event_key)` stops replays at `200 IGNORED_DUPLICATE`).
3. **Existing Locks & Topological Inserts (`OD-14` `ACCEPTED` Alternative A):** Locks `(0. webhook_events) -> 2. virtual_accounts -> 12. wallets (id ASC)` (`COLLECTION_CLEARING`, `PROVIDER_FEE_WITHHELD`, `USER:NON_SALARY_HOLD`, `USER:SALARY_CLEARING`), inserts `ledger_journals` -> `ledger_entries` (`UNCLASSIFIED_CREDIT_RECEIVED`: `DEBIT COLLECTION_CLEARING (gross) -> CREDIT PROVIDER_FEE_WITHHELD (fee, if >0) + CREDIT USER:NON_SALARY_HOLD (net)`) -> `salary_payments` (`PENDING_CLASSIFICATION`, `HELD_UNCLASSIFIED`).
4. **Same-Tx Auto-Promotion (`OD-02` `ACCEPTED`):** When `charge.success` matches an active `virtual_accounts.account_number` or `is_admin_test_payin`, the same ACID transaction immediately posts `CREDIT_CLASSIFIED_AS_SALARY` (`DEBIT USER:NON_SALARY_HOLD -> CREDIT USER:SALARY_CLEARING`), updates `salary_payments` (`CONFIRMED_SALARY`, `CONFIRMED`, `unallocated_available_kobo = net_amount_kobo`), initiates `AUTOMATIC` split (`Tx 1`), and triggers immediate async outbox draining after commit. `USER:NON_SALARY_HOLD` and `POST /api/v1/collections/salary-payments/{id}/classify` remain intact for manual audit/override.

### 7.3 Automatic Split Execution (`FR-18`, `FR-19`)
1. Triggered safely at most once per confirmed salary (`UNIQUE (salary_payment_id) WHERE execution_mode = 'AUTOMATIC'`).
2. Locks `1. users -> 3. salary_payments -> 5. allocation_rules -> 6. beneficiaries -> 12. wallets` `FOR UPDATE`, revalidating KYC, balances, and active rules (`priority ASC, created_at ASC, id ASC`).
3. Computes fixed kobo and `(net_amount_kobo * percentage_bps) // 10000` allocations; skips insufficient rules cleanly as `SKIPPED_INSUFFICIENT_FUNDS` and continues; leaves unallocated funds in `USER:SALARY_CLEARING`.
4. Inside Tx 1 (inserting `ledger_journals -> ledger_entries -> split_executions -> split_execution_funding_sources -> split_execution_items -> payout_transfers -> notifications -> outbox_jobs`): `WALLET_ALLOCATION` immediately credits `USER:USER_SAVINGS` (`APPLIED`), while `PAYOUT_RESERVED` locks beneficiary funds in `USER:PAYOUT_IN_TRANSIT` (`split_execution_items.status = 'PENDING'`, `payout_transfers.status = 'INITIATED'`, aggregate `split_executions.status = 'PENDING'`), then triggers immediate async outbox draining right after commit.

### 7.4 Manual `Run Now` (`FR-18` — Option A `OD-03` & `OD-04` `ACCEPTED`)
1. User requests read-only `POST /api/v1/allocations/run-now/preview` (`{ salary_payment_id?, wallet_salary_return_id? }`, defaulting to oldest unallocated `CONFIRMED_SALARY` when omitted; reserving zero funds).
2. User submits `POST /api/v1/allocations/run-now` with mandatory `Idempotency-Key` (standalone pre-tx checks SHA-256 fingerprint).
3. **Exact Applicable Lock Subset & Topological Inserts (`OD-15` / `ADR-008`):** Locks strictly the relevant subset `1. users -> 3. salary_payments` (if salary source) `-> 4. wallet_salary_returns` (if return source) `-> 5. allocation_rules (id ASC) -> 6. beneficiaries (id ASC) -> 12. wallets (id ASC)` `FOR UPDATE`, revalidating source availability (`unallocated_available_kobo`), KYC, and active rules, computing `%` rules against the selected source's `net_amount_kobo` (or `amount_kobo`), and inserting `ledger_journals -> ledger_entries -> split_executions -> split_execution_funding_sources -> split_execution_items -> payout_transfers -> notifications -> outbox_jobs`. Triggers immediate async outbox draining on commit.

### 7.5 External Payout Dispatch, Confirmation Tiers, Reversals & Conflicts
1. Outbox poller (or immediate post-commit async drain) claims `PAYOUT_DISPATCH` with a new `claim_generation` + `claim_fencing_token` (`FOR UPDATE SKIP LOCKED`, holding zero `0..12` locks) and calls Paystack `POST /transfer` (`reference = idempotency_reference`, `STAGE_1_PROBE_GATE` `OD-01`) **outside DB locks**.
2. **Explicit Confirmation Tiers (Tx 2 under `#8 -> #10` locks + fenced outbox finalize):**
   - *Provider Request Accepted (`INITIATED -> OTP_REQUIRED | PENDING`):* HTTP `200`/`201` proves acceptance only (not settlement), keeping `split_execution_items.status = 'PENDING'` and funds in `USER:PAYOUT_IN_TRANSIT`.
   - *Transfer Pending (`OTP_REQUIRED` / `PENDING`):* Awaiting OTP completion, webhook, or `GET /transfer/verify/{reference}`.
   - *Transfer Authoritatively Successful (`SUCCESS`):* Verified `transfer.success` webhook or `verify` response locks `7 -> 8 -> 10 -> 12`, posts `PAYOUT_SETTLED` (`USER:PAYOUT_IN_TRANSIT -> SYSTEM:EXTERNAL_SETTLEMENT_CONTROL`), transitions `payout_transfers.status -> 'SUCCESS'` and `split_execution_items.status -> 'APPLIED'`, and updates `split_executions.status`.
   - *Transfer Uncertain (`UNCERTAIN` + `idempotency_records.status = 'UNCERTAIN_PENDING_RECONCILIATION'`):* Timeout, drop, 5xx, or expired lease holds funds in `USER:PAYOUT_IN_TRANSIT` and blocks duplicate `POST /transfer` submits until reconciled.
   - *Source-Specific Reversal / Failure (`FAILED` pre-settlement | `PARTIALLY_REVERSED` / `REVERSED` post-settlement):* Locks `(0) -> 3 -> 4 -> 7 -> 8 -> 9 -> 10 -> 12`, restores `USER:SALARY_CLEARING` (`PAYOUT_REVERSED`) and source-specific `salary_payments.unallocated_available_kobo` (`SALARY_PAYMENT`) or `wallet_salary_returns.unallocated_available_kobo` (`WALLET_SALARY_RETURN`) via immutable `payout_reversal_events` + `payout_reversal_funding_restorations`, never touching `USER_SAVINGS`. Contradictory `SUCCESS` after restoration opens `PAYOUT_CONTRADICTION` in `reconciliation_conflicts`.

### 7.6 Collection Chargebacks (`COLLECTION_REFUND`)
1. Verified chargeback/refund webhooks lock `(0) -> 2 -> 3 -> 12`, verify cumulative `DEFERRABLE` bound `<= salary_payments.net_amount_kobo`, debit `USER:NON_SALARY_HOLD` (for unclassified/non-salary inflows) or `USER:SALARY_CLEARING` + decrement `unallocated_available_kobo` (for confirmed salary), and book any already-allocated/paid shortfall to `SYSTEM:RECONCILIATION_SUSPENSE` + typed `reconciliation_conflicts` (`SALARY_CHARGEBACK_SHORTFALL` | `NON_SALARY_CHARGEBACK_SHORTFALL`)—never forcing negative user wallets.

### 7.7 Administrative Sandbox Test Pay-In (`FR-32` — `STAGE_1_PROBE_GATE` `OD-08`)
1. Authenticated `FINANCE_ADMIN` previews eligible verified users with active DVAs (`GET /api/v1/admin/test-payins/preview/{user_id}`) and invokes `POST /api/v1/admin/test-payin` (`Idempotency-Key`).
2. Pay-in traverses Paystack's genuine webhook/event pipeline rather than fabricating synthetic ledger confirmation, with exact REST vs. Demo Bank path verified in Day 1 sandbox probes (**`STAGE_1_PROBE_GATE` `OD-08`**).

---

## 8. Canonical API Architecture ([api-contract-plan.md](file:///home/engbede/projects/PaySplit/docs/architecture/api-contract-plan.md))

All HTTP endpoints are exposed under **16 distinct top-level `/api/v1/*` prefixes** matching [api-contract-plan.md](file:///home/engbede/projects/PaySplit/docs/architecture/api-contract-plan.md), with OpenAPI 3.1 contracts, `X-Request-ID` tracing, decimal-string integer kobo JSON, UTC ISO-8601 timestamps, `Idempotency-Key` support on `run-now`, `move-to-salary`, and `test-payin`, and standard error codes (`401`, `403`, `409 UNCERTAIN_REQUIRES_RECONCILIATION`, `429`, etc.):

| # | Canonical Top-Level Prefix | Module(s) | Operations Covered |
| :--- | :--- | :--- | :--- |
| 1 | **`/api/v1/auth/*`** | `identity` | Registration, email verify/resend, customer login/refresh/logout (`role='USER'`), forgot/reset/change password, `/auth/me`, `/auth/profile`, `/auth/close-account` (`FR-25`) |
| 2 | **`/api/v1/kyc/*`** | `kyc` | `status`, `submit` (`NG` + lightweight `GH`/`GB`/`US`), `verify-code`, `liveness` (`OD-06` probe gate), `history` |
| 3 | **`/api/v1/dashboard/*`** | `collections`, `wallets`, `allocation`, `ledger` | `GET /api/v1/dashboard/summary` balances, expected dates, recent splits/transactions, prompts |
| 4 | **`/api/v1/collections/*`** | `collections` | DVA `virtual-account`, `salary-settings`, `salary-payments`, `salary-payments/{id}`, manual `/classify` |
| 5 | **`/api/v1/wallets/*`** | `wallets` | `USER_SAVINGS` CRUD, `/wallets/{id}` (`linked_rule` embedded), `/activity`, enabled `/move-to-salary` (`FR-11`, `OD-05` Policy B) |
| 6 | **`/api/v1/beneficiaries/*`** | `beneficiaries` | `banks`, `resolve`, beneficiary CRUD (`linked_rule` embedded on `{id}`), `/transfers` |
| 7 | **`/api/v1/rules/*`** | `rules` | Rule CRUD (`DRAFT`, `GET /rules` `ORDER BY priority ASC, created_at ASC, id ASC`), `/confirm` (KYC-gated), `/pause`, `/resume` |
| 8 | **`/api/v1/allocations/*`** | `allocation` | `run-now/preview`, `run-now` (Option A `OD-03`/`OD-04`, `Idempotency-Key`), `executions`, `executions/{id}` |
| 9 | **`/api/v1/transactions/*`** | `ledger` | Filtered feed, `{id}` detail, `{id}/receipt`, formula-safe `/statements/export` (CSV / **`fpdf2`** PDF presets `OD-09`) |
| 10 | **`/api/v1/payouts/*`** | `payouts` | `GET /api/v1/payouts/{id}` transfer status, `total_reversed_kobo`, `idempotency_reference`, reversals |
| 11 | **`/api/v1/settings/*`** | `notifications` | `GET/PATCH /api/v1/settings/notifications` preference updates |
| 12 | **`/api/v1/notifications/*`** | `notifications` | `GET /api/v1/notifications` alerts feed, `POST /api/v1/notifications/{id}/read` |
| 13 | **`/api/v1/webhooks/*`** | `collections`, `payouts` | `POST /api/v1/webhooks/paystack` (`HMAC-SHA512` raw signature verify + immediate async outbox drain) |
| 14 | **`/api/v1/reconciliation/*`** | `reconciliation` | `POST /run`, `GET /conflicts`, `POST /conflicts/{id}/resolve` (`FINANCE_ADMIN` + step-up) |
| 15 | **`/api/v1/admin/*`** | `administration` | Separate `/admin/auth/*`, `/overview`, `/users*`, `/salary-payments`, `/split-executions`, `/test-payins*`, `/outbox*`, `/settings/*`, `/audit-logs` |
| 16 | **`/api/v1/internal/*`** | `payouts`, `reconciliation`, `notifications` | `POST /api/v1/internal/worker/drain` (`WORKER_CRON_SECRET`, `STAGE_1_PROBE_GATE` `OD-12`) |

---

## 9. Provider Integration Architecture & Probe Gates ([provider-integration-plan.md](file:///home/engbede/projects/PaySplit/docs/architecture/provider-integration-plan.md))

Providers sit behind isolated **candidate adapter** `Protocol` interfaces (`VirtualAccountProvider`, `BankDirectoryProvider`, `TransferProvider`, `KYCProvider`, `EmailProvider`) with zero automatic failover. Real sandbox verification (`STAGE_1_PROBE_GATE`) is executed on Day 1 using real sandbox credentials—never mocked:

| Capability | Proposed Provider & Documented Endpoint | Sandbox Verification Status |
| :--- | :--- | :--- |
| DVA Provisioning | Paystack Test Mode `POST /dedicated_account` (`preferred_bank="test-bank"`) | **`STAGE_1_PROBE_GATE` (`OD-01`)** — Day 1 live probe |
| Bank List & Resolution | Paystack `GET /bank`, `GET /bank/resolve` | **`STAGE_1_PROBE_GATE` (`OD-01`)** — Day 1 live probe |
| Incoming Webhook & Salary Auto-Promotion | Paystack `charge.success` (`HMAC-SHA512`) + `OD-02` same-tx promotion | **`OD-02` `ACCEPTED`** / **`OD-01` `STAGE_1_PROBE_GATE`** |
| Outbound Payout, OTP & Reversals | Paystack `/transfer`, `/finalize_transfer`, `/transfer/verify/{ref}`, `transfer.reversed` | **`STAGE_1_PROBE_GATE` (`OD-01`, `OD-13`)** — Day 1 live probe |
| Admin Test-Pay-In Trigger | Paystack Checkout/Charge vs. Demo Bank vs. Monnify | **`STAGE_1_PROBE_GATE` (`OD-08`)** — Day 1 live probe |
| Nigeria BVN/NIN, OTP & Liveness | Dojah Sandbox (`/api/v1/kyc/*`) | **`STAGE_1_PROBE_GATE` (`OD-06`)** — Day 1 live probe |
| International KYC Scope | `GH`/`GB`/`US` `PASSPORT`/`NATIONAL_ID` metadata + liveness (zero binary blobs) | **`ACCEPTED` (`OD-07`)** |
| Email Delivery | Brevo / Resend Sandbox (real inbox delivery, not `"X-Sib-Sandbox": "drop"`) | **Day 1 Real-Inbox Probe** (at-least-once only) |

---

## 10. Security Architecture Summary ([security-design.md](file:///home/engbede/projects/PaySplit/docs/architecture/security-design.md))

- **Session & Portal Isolation:** `Argon2id`; 15m `HS256` memory JWTs (`iss=paysplit-api`, `aud=paysplit-web` | `paysplit-admin`); `password_reset_tokens.portal_scope ('USER' | 'ADMIN')`; **`vercel.json` `/api/v1/:path*` rewrite proxy** providing single-origin **`HttpOnly; Secure; SameSite=Strict`** refresh cookies (`family_id` reuse revocation) + `X-CSRF-Token` + `Origin`/`Referer`; `POST /api/v1/auth/close-account` step-up & `409` open-obligation guard; sliding-window `429` throttling.
- **Cryptographic Key Separation & Encryption:** 6 isolated env secrets (`JWT_SECRET_KEY`, `KYC_HASH_PEPPER`, `BENEFICIARY_HASH_PEPPER`, `FIELD_ENCRYPTION_KEY`, `PAYSTACK_SECRET_KEY`, `WORKER_CRON_SECRET`); Python pre-generated `beneficiaries.id` UUID bound into **AES-256-GCM** (`96-bit` nonce, `128-bit` tag, `AAD = user_id:beneficiary_id`, key-version rotation).
- **Fail-Closed, Redaction & Tenant Isolation:** Startup abort if `SANDBOX_MODE=true` encounters `sk_live_` / `pk_live_`; raw selfies/biometrics/binary docs/raw BVN-NIN excluded from PostgreSQL; masked NUBANs and BVN/NIN everywhere; CSV formula neutralization (`=+-@\t\r`); `ledger_entries.user_id` `BEFORE INSERT` trigger + `COUNT(DISTINCT user_id) <= 1` `DEFERRABLE` commit check.
- **Database Enforcement (`ADR-011`):** `paysplit_owner` DDL ownership vs. idempotent `CREATE ROLE paysplit_app` runtime role (`REVOKE UPDATE`, column-level `GRANT UPDATE`, `SECURITY DEFINER` `SET search_path = pg_catalog`, no GUC/trigger-depth authorization guards).

---

## 11. Testing Architecture *(Ready for Day 1–6 Execution)*

- **Unit Tests:** Fixed vs. `percentage_bps` integer math, Option A `Run Now` selection, deterministic priority/tie-break ordering, `SKIPPED_INSUFFICIENT_FUNDS` continuation, input bounds (`<= 922337203685477`), finite state machines, and `Idempotency-Key` request fingerprinting.
- **PostgreSQL Persistence & Privilege Integration Tests:** Real-Postgres Alembic up/down (incl. idempotent `CREATE ROLE paysplit_app`), `ledger_entries.user_id` trigger & `COUNT(DISTINCT user_id) <= 1` check, `DEFERRABLE` balance triggers, `BEFORE UPDATE OR DELETE` immutability triggers, `password_reset_tokens.portal_scope`, typed non-null composite FKs, nullable/authenticated idempotency indexes, fenced outbox lease expiry/NULL cleanup/stale-worker rejection, and `paysplit_owner`/`paysplit_app` `REVOKE UPDATE` + `SECURITY DEFINER` privilege tests.
- **Concurrency & Financial Integrity Matrix:** Overlapping transactions across the `0..12` lock order, parallel `Run Now` vs. automatic split, duplicate webhooks, out-of-order/partial reversals (`SALARY_PAYMENT` & `WALLET_SALARY_RETURN`), `UNCERTAIN` holds blocking duplicate transfer submits, cumulative chargeback caps without negative user wallets, `USER_SAVINGS` isolation on payout failure, and `NUMERIC` reconciliation (`0` kobo drift).
- **Security, Responsive Accessibility & Live Sandbox E2E:** Auth/IDOR/RBAC/`close-account`/CSRF/SQLi/`pip-audit`/`npm audit` security matrix, desktop (`1280px`) / mobile (`375px`) accessibility checks (`OD-11`), `fpdf2` `< 15 MB` statement tests (`OD-09`), and live Day 1–5 sandbox E2E runs (`Paystack`, `Dojah`, `Brevo`/`Resend`, `Vercel`+`Render`+`Neon`).

---

## 12. Open Decisions Status (`OD-01`–`OD-15`)

Details live in [provider-integration-plan.md §2](file:///home/engbede/projects/PaySplit/docs/architecture/provider-integration-plan.md#L54-L74) (`OD-15` maps to `ADR-008`; no `ADR-015` exists):

1. **`OD-01` (`STAGE_1_PROBE_GATE`):** Paystack Test Mode suitability (DVA, `/bank/resolve`, `/transfer` `reference` idempotency, webhook payloads — Day 1 live probe).
2. **`OD-02` (`ACCEPTED`):** Settled DVA inflows post to `USER:NON_SALARY_HOLD` and immediately auto-promote in same tx to `CONFIRMED_SALARY` (`USER:SALARY_CLEARING`) + `AUTOMATIC` split; manual `/classify` preserved (`ADR-009`).
3. **`OD-03` (`ACCEPTED`):** Manual `Run Now` Option A targets one selected `salary_payment_id` or `wallet_salary_return_id`, defaulting to oldest unallocated `CONFIRMED_SALARY` (`ADR-010`).
4. **`OD-04` (`ACCEPTED`):** Manual `Run Now` Option A calculates `%` rules against selected source's `net_amount_kobo` / `amount_kobo` (`ADR-010`).
5. **`OD-05` (`ACCEPTED`):** `FR-11` Wallet-to-Salary enabled (`WALLET_TO_SALARY_MOVEMENT_ENABLED=true`) under Policy B (`wallet_salary_returns`) (`ADR-004`).
6. **`OD-06` (`STAGE_1_PROBE_GATE`):** Dojah BVN/NIN OTP and liveness sandbox verification (Day 1 live probe, `ADR-012`).
7. **`OD-07` (`ACCEPTED`):** `NG` (`BVN`/`NIN` + Liveness) primary + one lightweight `GH`/`GB`/`US` profile (`PASSPORT`/`NATIONAL_ID` metadata + liveness, zero binary blobs, `ADR-012`).
8. **`OD-08` (`STAGE_1_PROBE_GATE`):** Admin test-pay-in (`FR-32`) Paystack trigger mechanism (Day 1 live probe, `ADR-012`).
9. **`OD-09` (`ACCEPTED`):** Presets (`last_30_days`, `current_month`, `previous_month`, `custom` `<= 366d`/`10,000` rows), formula-safe CSV, and **`fpdf2`** (`< 15 MB` RAM) PDF (`ADR-014`).
10. **`OD-10` (`ACCEPTED`):** Treat `docs/paysplit-prd-v1.2.md` as authoritative PRD baseline (`ADR-005`).
11. **`OD-11` (`ACCEPTED` Baseline):** Responsive (`375px`/`1280px`), accessible semantic CSS tokens ready for exact Figma visual alignment when screenshots are supplied (`ADR-005`).
12. **`OD-12` (`STAGE_1_PROBE_GATE`):** Free-tier deployment (`vercel.json` proxy, Render 15-min sleep, Neon) + immediate async in-process drain & `/internal/worker/drain` cron probe (`ADR-006`, `ADR-014`).
13. **`OD-13` (`STAGE_1_PROBE_GATE`):** Paystack transfer reversal sandbox payload probe (Day 1 live probe, `ADR-011`).
14. **`OD-14` (`ACCEPTED`):** Final 12-account Chart of Accounts, `SUM(CR - DR)` convention, & Alternative A fee baseline (`ADR-007`).
15. **`OD-15` (`ACCEPTED` -> `ADR-008`):** Canonical `0..12` global lock order, subset locking & topological insertion (`ADR-008`).

---

## 13. Staged Implementation Sequence *(Implementation Authorized — Dec 9–15, 2026)*

1. **Stage 1 — Foundation & Day 1 `STAGE_1_PROBE_GATE` Probes:** Execute live Paystack/Dojah/email sandbox probes (`OD-01`, `OD-06`, `OD-08`, `OD-13` — never mocked), initialize `backend/` (FastAPI + Alembic + idempotent `CREATE ROLE paysplit_app` + `28`-entity migration incl. `portal_scope`, `ledger_entries.user_id` trigger) and `frontend/` (Vite + React + semantic CSS tokens + `vercel.json` proxy).
2. **Stage 2 — `identity`, `notifications`, `audit`, `kyc`, `administration` Auth:** User/admin auth separation, `Argon2id`, `portal_scope`, `close-account`, `SameSite=Strict` refresh `family_id`, Nigeria + lightweight `GH`/`GB`/`US` KYC (`OD-07`), eligibility gates (`FR-06`).
3. **Stage 3 — `collections`, `wallets`, `beneficiaries`, `rules`:** DVA + `NON_SALARY_HOLD` same-tx auto-promotion (`OD-02`) + manual `/classify`, `USER_SAVINGS` + Policy B `move-to-salary` (`OD-05`), Python pre-UUID AES-256-GCM beneficiaries + `linked_rule` embeds, sorted `/rules` (`priority ASC, created_at ASC, id ASC`), early `OD-12` proxy/cron probe.
4. **Stage 4 — `ledger`, `allocation` & Financial Concurrency:** Subset `1..12` locks, `AUTOMATIC` + Option A `Run Now` (`OD-03`, `OD-04`), real-Postgres concurrency & reconciliation `0`-drift tests, CSV & `fpdf2` PDF statements (`OD-09`).
5. **Stage 5 — `payouts`, `reconciliation`, `transactions`, `administration` Operations:** Dual-trigger fenced outbound payouts, confirmation tiers, `UNCERTAIN` hold + verify, source-specific reversals (`salary_payments` & `wallet_salary_returns`), chargeback shortfalls, `FINANCE_ADMIN` step-up conflict resolution, Admin KPIs/test-pay-in (`OD-08`), security matrix tests.
6. **Stage 6 — Responsive Frontend, Verification & Delivery:** Complete all 9 UI modules (`375px`/`1280px` accessible CSS tokens ready for Figma polish `OD-11`), Neon+Render+Vercel staging E2E walkthrough, demo video, and tool-choice write-up prior to **Dec 15, 2026, 11:07 AM WAT**.

---

## 14. Architecture Approval & Implementation Authorization

This system architecture is **`ARCHITECTURE APPROVED — IMPLEMENTATION AUTHORIZED`** across all internal domain, ledger, database, security, API, and frontend specifications (`ADR-001`–`ADR-005`, `ADR-007`–`ADR-011`, `ADR-013`, and resolved `OD-02`, `OD-03`, `OD-04`, `OD-05`, `OD-07`, `OD-09`, `OD-10`, `OD-11`, `OD-14`, `OD-15`). External sandbox contracts (`OD-01`, `OD-06`, `OD-08`, `OD-12`, `OD-13`) proceed under **`STAGE_1_PROBE_GATE`** on Day 1 using real sandbox APIs without mocking.

---

**Document Status:** **`ARCHITECTURE APPROVED`** (`ADR-001`–`ADR-005`, `ADR-007`–`ADR-011`, `ADR-013` **`ACCEPTED`**; `OD-01`, `OD-06`, `OD-08`, `OD-12`, `OD-13` gated at **`STAGE_1_PROBE_GATE`**).

**Implementation Status:** **IMPLEMENTATION AUTHORIZED** *(Day 1–6 Build Ready to Begin)*.
