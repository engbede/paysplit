# System Architecture — PaySplit

> **Status:** Approved Modular Monolith Direction  
> **Mode:** Sandbox / Test Mode Only

---

## 1. High-Level Architecture

```mermaid
flowchart LR
    UI["React + JS + HTML5 + CSS3 SPA (Vite / Vercel)"] -->|HTTPS + JWT + OpenAPI Contract| API["FastAPI Modular Monolith (Render)"]

    subgraph Backend["PaySplit Backend (13 Isolated Domain Modules)"]
        ID["1. identity"]
        KYC["2. kyc"]
        COL["3. collections"]
        WAL["4. wallets"]
        BEN["5. beneficiaries"]
        RUL["6. rules"]
        ENG["7. allocation"]
        LED["8. ledger"]
        PAY["9. payouts"]
        REC["10. reconciliation"]
        NOT["11. notifications"]
        ADM["12. administration"]
        AUD["13. audit"]
    end

    API --> ID & KYC & COL & WAL & BEN & RUL & ENG & PAY & REC & ADM
    COL --> ENG
    ENG --> LED & PAY & NOT & AUD
    PAY --> LED & NOT & AUD
    REC --> PAY & LED & AUD
    ADM --> COL & REC & AUD

    Backend -->|SQLAlchemy + Alembic + ACID + FOR UPDATE| DB[("PostgreSQL (Neon Free Tier)")]

    KYC -->|HTTPS| KYCP["Dojah Sandbox (BVN/NIN + Liveness)"]
    COL & PAY & REC -->|HTTPS| PSP["Paystack Test Mode (DVA + Transfers)"]
    PSP -->|HMAC-SHA512 Webhooks| API
    NOT & ID -->|HTTPS| EMAIL["Brevo / Resend Sandbox"]
```

---

## 2. The 13 Backend Domain Modules

Each module resides under `backend/app/modules/<module>/` with separated routers, schemas, service interfaces, and repository access so module boundaries remain clean:

1. **`identity`**: Registration (with `country_code`, `phone`), email verification, login, refresh token rotation, password reset, session revocation.
2. **`kyc`**: Nigerian BVN/NIN verification, liveness verification where required, international verification fields where supported, resumable onboarding state, backend `require_eligible_user` gate.
3. **`collections`**: Dedicated Virtual Account (DVA) provisioning & sharing details, informational-only `expected_salary_date` settings, incoming credit classification & salary confirmation (non-salary credits are not treated as salary), duplicate webhook protection.
4. **`wallets`**: User internal wallets (create, edit, archive/delete with zero-balance & no-active-rule checks, supported categories, optional savings target, allocation history, statements; no external funding in v1; gated wallet-to-salary movement only when provider/operating model supports it).
5. **`beneficiaries`**: External bank beneficiaries, bank list & account name resolution lookup, masked account numbers in responses, soft-delete preserving historical transfers/executions.
6. **`rules`**: Fixed (`kobo`) and percentage (`bps`) rules, priority `1..10`, one active/non-deleted rule per destination, draft review & explicit confirmation before activation, pause/resume/edit/delete.
7. **`allocation`**: Deterministic split engine (`AUTOMATIC` on confirmed available salary once per payment; `MANUAL` `Run Now` against unallocated available funds), tie-breaking (`priority ASC, created_at ASC, id ASC`), percentage on original confirmed salary, insufficient-funds skip without partial allocation, execution outcome tracking (`SUCCESSFUL`, `PARTIALLY_COMPLETED`, `FAILED`, `PENDING`).
8. **`ledger`**: Immutable append-only double-entry journals & entries (`BIGINT` kobo), atomic balanced-journal enforcement (`SUM(DEBIT) == SUM(CREDIT)`), compensating reversal journals, CSV/PDF statement data queries.
9. **`payouts`**: Paystack transfer recipient & transfer initiation (`idempotency_reference`), OTP/pending handling, authoritative webhook state machine (`transfer.success`, `transfer.failed`, `transfer.reversed`).
10. **`reconciliation`**: Pending-transfer polling (`GET /transfer/verify/{reference}`) and discrepancy resolution without double-posting.
11. **`notifications`**: Transactional emails (email verification, password reset, salary confirmed, split completed/partially completed, payout status alerts) and in-app notification records.
12. **`administration`**: Separate admin auth & password reset, inspection of users/KYC/salary payments/wallets/beneficiaries/rules/split executions, and **Admin test-pay-in** (strictly awaiting provider confirmation before marking pay-in succeeded).
13. **`audit`**: Immutable audit trail for user, system, webhook, and admin actions.

---

## 3. Core Financial & Operational Flows

### 3.1 Salary Collection & Identification
- `expected_salary_date` stored in user settings is **informational only** and never triggers allocation.
- Incoming Paystack `charge.success` (or Admin test-pay-in via provider) records an incoming collection event, verifies HMAC-SHA512 signature, deduplicates via `webhook_events`, and evaluates salary identification criteria before creating/confirming an eligible `salary_payments` row (`CONFIRMED_SALARY` vs `NON_SALARY_CREDIT`).
- Confirmed salary credits `USER:SALARY_CLEARING` (`CREDIT`) from `SYSTEM:COLLECTION_CLEARING` (`DEBIT`) and sets `unallocated_available_kobo = net_amount_kobo`.

### 3.2 Automatic vs. Manual (`Run Now`) Split Execution
- **Automatic Execution:** Triggered once when a `salary_payment` becomes `CONFIRMED_SALARY` and funds are available (`WHERE execution_mode = 'AUTOMATIC'` partial unique index guarantees at most one automatic run per salary payment).
- **Manual Execution (`Run Now`):** User explicitly invokes `Run Now` (targeting a specific `salary_payment_id` or the oldest eligible confirmed salary with `unallocated_available_kobo > 0`) with a client `Idempotency-Key`. The engine locks the user's `SALARY_CLEARING` wallet and eligible `salary_payments` row(s) via `SELECT ... FOR UPDATE`, computes each active rule against that funding salary's **original confirmed salary** (`net_amount_kobo`, traced in `split_execution_funding_sources`), and reserves/transfers only unallocated available funds. *(Pooled multi-salary percentage base behavior, if desired, remains pending PRD v1.2 verification.)*
- **Pending & Allocated Isolation:** Funds moved to `USER_SAVINGS` or `PAYOUT_IN_TRANSIT` are immediately debited from `SALARY_CLEARING` and deducted from `salary_payment.unallocated_available_kobo`, so **pending funds can never be reused**.
- **Rule Evaluation Loop & Safe Arithmetic:**
  1. Load `ACTIVE` rules ordered by `priority ASC, created_at ASC, id ASC` (`priority` `1..10`).
  2. Compute `target_kobo`:
     - `FIXED`: `rule.fixed_amount_kobo`
     - `PERCENTAGE`: `(funding_original_salary_kobo * rule.percentage_bps) // 10000`
     - **Overflow-Safe Integer Strategy:** Calculations execute in Python arbitrary-precision `int` (zero intermediate overflow), while PostgreSQL/Pydantic bound `salary_payments` to `<= 922,337,203,685,477` kobo (~₦9.22 trillion, safe even for 64-bit `BIGINT * 10000`, with any SQL-side checks casting to `NUMERIC(28, 0)`). Since `1 <= percentage_bps <= 10000`, `0 <= target_kobo <= funding_original_salary_kobo` always fits in `BIGINT`; sub-kobo fractional remainders stay safely in `SALARY_CLEARING`.
  3. If `target_kobo <= 0` or `target_kobo > remaining_available_kobo`: mark `SKIPPED_INSUFFICIENT_FUNDS`, allocate `0` (no partial allocation), continue to next rule.
  4. Else: deduct `remaining_available_kobo`, post double-entry journal (`DEBIT SALARY_CLEARING -> CREDIT USER_SAVINGS` or `CREDIT PAYOUT_IN_TRANSIT`), and record `split_execution_funding_sources`.
  5. Record execution outcome:
     - `PENDING` (when any beneficiary payout transfer is initiated/awaiting provider settlement)
     - `SUCCESSFUL` (all rules applied and any payouts settled)
     - `PARTIALLY_COMPLETED` (mix of applied and skipped/failed items)
     - `FAILED` (all attempted rules failed or zero rules succeeded due to failures)
- Any remaining unallocated kobo remains in `USER:SALARY_CLEARING`.

### 3.3 Two-Phase Outbound Payout Boundary, Confirmation & Reversals
- **No DB Locks Across External HTTP Calls:** Outbound payouts execute across three explicit phases:
  1. **Tx 1 (Atomic Reservation):** Inside the split DB transaction, funds are debited from `SALARY_CLEARING` (`unallocated_available_kobo` decremented) and credited to `PAYOUT_IN_TRANSIT`, creating `payout_transfers(status='INITIATED')` before committing. Pending funds are immediately unavailable to concurrent `Run Now` requests.
  2. **Provider Call (Outside DB Tx):** Call Paystack `POST /transfer` with `reference = idempotency_reference`. Submission HTTP `200`/`201` transitions `INITIATED -> PENDING` (or `OTP_REQUIRED`)—never directly to `SUCCESS`. HTTP timeouts/5xx transition `INITIATED -> UNCERTAIN` while keeping funds locked in `PAYOUT_IN_TRANSIT` for reconciliation.
  3. **Tx 2 (Monotonic State Update):** Lock `payout_transfers` (`SELECT ... FOR UPDATE`) and apply the monotonic transition (`PENDING | OTP_REQUIRED | UNCERTAIN`). If an authoritative webhook (`transfer.success`, `transfer.failed`, `transfer.reversed`) already settled or reversed the transfer before Tx 2 ran, Tx 2 preserves that state.
- Neither Admin test-pay-in nor beneficiary payouts are marked `SUCCESS` locally without authoritative provider confirmation (verified webhook or `GET /transfer/verify/{reference}`).
- **Funding Restoration & Compensating Reversals:** Pre-settlement `FAILED`/`REVERSED` posts `DEBIT PAYOUT_IN_TRANSIT -> CREDIT SALARY_CLEARING`; post-settlement `SUCCESS -> REVERSED` posts `DEBIT EXTERNAL_SETTLEMENT_CONTROL -> CREDIT SALARY_CLEARING`. Both run inside a single locked transaction guarded by `reversal_journal_id UNIQUE` and `ledger_journals.idempotency_key UNIQUE`, incrementing `split_execution_funding_sources.restored_kobo` (`<= amount_drawn_kobo`) and `salary_payments.unallocated_available_kobo` (`<= net_amount_kobo`), and recalculating `split_executions.status`.
- **Contradictory Settlement After Restoration (`RECONCILIATION_CONFLICT`):** If authoritative `SUCCESS` arrives after a transfer was already restored (`FAILED`/`REVERSED`), even if the user already spent the restored funds, the system **never** silently debits user wallets or alters historical entries. Instead, in one locked transaction it transitions `payout_transfers.status -> RECONCILIATION_CONFLICT`, posts a new `RECONCILIATION_DISCREPANCY` journal (`DEBIT SYSTEM:RECONCILIATION_SUSPENSE -> CREDIT SYSTEM:EXTERNAL_SETTLEMENT_CONTROL`), and creates a `reconciliation_conflicts` record linking the payout, `split_execution_id` (funding sources), `restoration_journal_id`, and contradictory provider evidence. Admin resolves the open suspense balance explicitly via a compensating `RECONCILIATION_RESOLVED` journal (provider refund, authorized user recovery respecting `balance_kobo >= 0`, or platform write-off).
- **Aggregate Arithmetic Safety:** Single-row money columns use `BIGINT` kobo; multi-row SQL `SUM(bigint)` aggregates stay in PostgreSQL `NUMERIC` (never cast back to `BIGINT` for platform-wide totals) and map to Python arbitrary-precision `int` so neither intermediate aggregations nor multi-year administrative reports can silently overflow.

---

## 4. Frontend Architecture Overview

Located under `frontend/` using **HTML5 + CSS3 + JavaScript + React + Vite**:
- **Semantic HTML5 & Accessibility:** `<header>`, `<nav>`, `<main>`, `<section>`, `<article>`, `<table>`, proper `<label>`/`aria-*` attributes, keyboard navigation.
- **Organized CSS3:** `src/styles/tokens.css` (design tokens), `base.css`, `layout.css`, `components.css`, `animations.css`.
- **Module Organization:** `auth`, `onboarding`, `dashboard`, `wallets`, `beneficiaries`, `split-rules`, `transactions`, `settings`, `admin`.
- **API Service Layer:** `src/services/` (`apiClient.js`, `authService.js`, `kycService.js`, `walletService.js`, `beneficiaryService.js`, `ruleService.js`, `transactionService.js`, `adminService.js`) aligned strictly with FastAPI's OpenAPI specification.
- **Visual Design:** Layout details will follow supplied Figma screenshots reviewed prior to Day 5 detailed visual implementation.
