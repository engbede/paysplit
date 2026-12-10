# Architecture Decision Records (ADR) — PaySplit

> **Governance Rule (`ARCHITECTURE APPROVED — IMPLEMENTATION AUTHORIZED`):** `ADR-001`–`ADR-005`, `ADR-007`–`ADR-011`, and `ADR-013` are **`ACCEPTED`** and locked for implementation. Provider/hosting verification gates (`OD-01`, `OD-06`, `OD-08`, `OD-12`, `OD-13`) under `ADR-006`, `ADR-012`, and `ADR-014` are explicitly marked **`STAGE_1_PROBE_GATE`** — requiring real sandbox API / staging verification on Day 1 before finalizing provider adapters (never mocked).
>
> **Scope Note (`ADR-001`–`ADR-014`):** There is no `ADR-015`. Open Decision **`OD-15`** (canonical lock order & transaction boundaries) maps directly to **`ADR-008`**.

---

## ADR-001: Modular Monolith (Python + FastAPI + PostgreSQL) vs. Separate Python + Go Services
- **Status:** **ACCEPTED**
- **Context:** PaySplit has a fixed assessment deadline (**Dec 15, 2026, 11:07 AM WAT**) covering 33 FRs, real sandbox integrations, and a full frontend.
- **Decision / Proposed Direction:** Use a single **Python + FastAPI + SQLAlchemy + Alembic + Pydantic** modular monolith backed by **PostgreSQL** with **13 proposed isolated internal domain modules** (`identity`, `kyc`, `collections`, `wallets`, `beneficiaries`, `rules`, `allocation`, `ledger`, `payouts`, `reconciliation`, `notifications`, `administration`, `audit`). Do not deploy a separate Go service.
- **Rationale:** Eliminates dual build/deployment pipelines, enables single-DB ACID transactions across ledger/splits/audit, removes distributed saga failure modes, and yields native OpenAPI 3.1 contracts while keeping module boundaries clean for future extraction.
- **Consequences:** Single backend deployment surface; post-MVP extraction of `ledger`/`allocation` would require rewriting internal interfaces as RPC/outbox.
- **Evidence Required:** Verified 13-module package import boundaries, OpenAPI 3.1 schema generation, and real PostgreSQL ACID integration tests during implementation.
- **Open Dependencies:** PostgreSQL 15+ instance (`DATABASE_URL`), implementation authorization.
- **Approval Requirement:** **No** (already **ACCEPTED**; do not alter stack without explicit user sign-off).

---

## ADR-002: Integer Kobo, Basis Points & Immutable Double-Entry Ledger
- **Status:** **ACCEPTED**
- **Context:** Floating-point arithmetic introduces rounding drift; JS `Number` loses integer precision above `2^53 - 1`.
- **Decision / Approved Direction:** Store all money in PostgreSQL `BIGINT` kobo (`<= 922,337,203,685,477` single-salary cap), percentages in integer `percentage_bps` (`(original_salary_kobo * percentage_bps) // 10000` in Python arbitrary-precision `int`), multi-row SQL `SUM()` aggregates in PostgreSQL `NUMERIC`, and all API monetary JSON fields as decimal-string integer kobo. Enforce append-only double-entry journals via `DEFERRABLE` commit-time balance/non-empty/single-user (`COUNT(DISTINCT user_id) <= 1` using `BEFORE INSERT`-populated `ledger_entries.user_id`) triggers and `BEFORE UPDATE OR DELETE` immutability triggers, paired with unified `SUM(CREDIT) - SUM(DEBIT)` stored projections (`ADR-007`).
- **Rationale:** Guarantees exact integer arithmetic, prevents JS precision loss, and makes empty, unbalanced, or cross-user ledger commits unenforceable at the database boundary.
- **Consequences:** Requires consistent decimal-string parsing (`BigInt`/integer validation) across Pydantic and React services.
- **Evidence Required:** Real PostgreSQL deferred trigger tests (empty/unbalanced/cross-user rejection), `BigInt`/string JSON schema round-trip tests, and integer `bps` truncation tests during Day 1–3 build.
- **Open Dependencies:** `ADR-007` (`OD-14` `ACCEPTED`).
- **Approval Requirement:** Approved.

---

## ADR-003: Distinct Automatic and Manual (`Run Now`) Split Executions
- **Status:** **ACCEPTED**
- **Context:** Naive `UNIQUE (salary_payment_id)` blocks legitimate manual `Run Now` runs on remaining unallocated funds.
- **Decision / Approved Direction:** Separate `execution_mode` (`AUTOMATIC` | `MANUAL`), enforce `UNIQUE (salary_payment_id) WHERE execution_mode = 'AUTOMATIC'`, preserve `split_execution_funding_sources` attribution, require `Idempotency-Key`, and execute Manual `Run Now` under approved **Option A** (`ADR-010` / `OD-03`, `OD-04`).
- **Rationale:** Prevents duplicate automatic runs while keeping manual execution targeting single-source, deterministic, and unambiguously attributable.
- **Consequences:** Both `AUTOMATIC` and `MANUAL` `Run Now` preserve exact per-source funding equations.
- **Evidence Required:** PostgreSQL partial unique index tests (`AUTOMATIC`) and concurrent `Run Now` race tests.
- **Open Dependencies:** `ADR-010` (`OD-03`, `OD-04` `ACCEPTED`).
- **Approval Requirement:** Approved.

---

## ADR-004: Provider Confirmation Discipline, Non-Salary Isolation & Wallet Returns
- **Status:** **ACCEPTED**
- **Context:** A provider HTTP `200` on submission does not prove final settlement; `FR-11` Wallet-to-Salary returns require an approved operating & accounting policy (`OD-05`).
- **Decision / Approved Direction:** Require authoritative provider confirmation (verified webhook or `verify` API) before marking outbound payouts `SUCCESS`; isolate incoming credits in `USER:NON_SALARY_HOLD` first before same-transaction auto-promotion (`OD-02` / `ADR-009`); enable `FR-11` Wallet-to-Salary (`WALLET_TO_SALARY_MOVEMENT_ENABLED=true`) under **Policy B (`wallet_salary_returns`)**, creating an unlinked return pool (composite-FK constrained to the user's `USER_SAVINGS` wallet) without mutating historical `salary_payments`.
- **Rationale:** Prevents premature payout finality, preserves `NON_SALARY_HOLD` quarantine & override auditability, and avoids falsely attributing pooled savings returns to earlier salary payments.
- **Consequences:** `wallet_salary_returns` participates as a first-class `WALLET_SALARY_RETURN` funding source in `split_execution_funding_sources` and `salary_funding_adjustments` (`CONFLICT_USER_RECOVERY`).
- **Evidence Required:** Paystack webhook/`verify` Day 1 sandbox probes (`STAGE_1_PROBE_GATE` `OD-01`), auto-promotion + manual override tests (`OD-02`), and Policy B `wallet_salary_returns` parity tests (`OD-05`).
- **Open Dependencies:** `STAGE_1_PROBE_GATE` (`OD-01`, `OD-08`), `ADR-009`, `ADR-011`.
- **Approval Requirement:** Approved (`OD-02`, `OD-05` resolved; provider payloads verified at `STAGE_1_PROBE_GATE`).

---

## ADR-005: Frontend Technology Direction (HTML5 + CSS3 + JavaScript + React + Vite)
- **Status:** **ACCEPTED** *(responsive `375px` mobile / `1280px` desktop semantic CSS tokens ready for exact Figma visual alignment when screenshots are supplied — `OD-11` baseline accepted)*
- **Context:** Assessment requires semantic HTML5, CSS3, JavaScript, React, Vite, accessibility, and Figma Web + Mobile readiness.
- **Decision / Approved Direction:** Structure `frontend/` around semantic HTML5, modular CSS3 (`tokens.css`, `base.css`, `layout.css`, `components.css`, `animations.css`), React components across 9 product modules, and OpenAPI-derived `src/services/*` modules consuming decimal-string kobo values. Use [paysplit-prd-v1.2.md](file:///home/engbede/projects/PaySplit/docs/paysplit-prd-v1.2.md) as the authoritative PRD baseline (`OD-10`) and build responsive (`375px`/`1280px`), accessible UI tokens ready for exact Figma visual alignment once screenshots are supplied (`OD-11`).
- **Rationale:** Clean separation of UI and API transport, accessible forms, responsive desktop/mobile parity, and unblocked Day 1 frontend scaffolding.
- **Consequences:** Visual styling tokens can be tuned cleanly when Figma screenshots arrive without structural refactoring.
- **Evidence Required:** `npm run build` clean build, OpenAPI client validation, accessibility/keyboard checks, and `375px`/`1280px` layout verification.
- **Open Dependencies:** `node`/`npm` toolchain; optional later Figma screenshot swap (`OD-11` baseline accepted).
- **Approval Requirement:** Approved.

---

## ADR-006: Free-Tier Deployment Topology & Origin Proxy
- **Status:** **`STAGE_1_PROBE_GATE`** *(topology selected; subject to Day 1/2 staging verification of Vercel proxy, Render sleep & Neon pooler — `OD-12`)*
- **Context:** Role Brief mandates zero paid subscriptions and a working live URL, while cross-origin SPA/API deployments break `SameSite=Strict` cookies.
- **Decision / Approved Direction:** Deploy frontend on **Vercel Hobby** with **`vercel.json` `/api/v1/:path*` rewrite proxy** to the **Render Free Web Service** backend so browser requests share one origin for `SameSite=Strict` refresh cookies and CSRF, backed by **Neon Free Tier** PostgreSQL (avoiding Render Postgres 30-day expiry).
- **Rationale:** `$0/mo` published free tiers, persistent Postgres, and single-origin browser security without loosening `SameSite=Strict`.
- **Consequences:** Render Free `512 MB` RAM and 15-min inactivity spin-down constrain PDF memory (`fpdf2` `< 15 MB` RAM `OD-09`), cold-start webhook latency, and scheduling (`ADR-014` / `OD-12`).
- **Evidence Required:** Live staging vertical-slice deployment verifying `/api/v1/:path*` cookie/CSRF same-origin flow, Neon connection pooling, webhook delivery through cold start, and `fpdf2` memory usage.
- **Open Dependencies:** `ADR-014`, `STAGE_1_PROBE_GATE` (`OD-12`).
- **Approval Requirement:** Topology approved; live platform behavior verified at **`STAGE_1_PROBE_GATE`**.

---

## ADR-007: Chart of Accounts, Provider Fee Accounting & Ledger Balance Projections
- **Status:** **ACCEPTED**
- **Context:** Mixing customer wallets and system control accounts without scope separation or uniform sign conventions risks negative user balances and reconciliation drift; `SYSTEM:PROVIDER_FEE_WITHHELD` must never be misclassified as PaySplit revenue.
- **Decision / Approved Direction:** Enforce `account_scope ('USER' | 'SYSTEM')` on `wallets` via `CHECK` separating 4 user wallet types (`balance_kobo >= 0`: `SALARY_CLEARING`, `USER_SAVINGS`, `PAYOUT_IN_TRANSIT`, `NON_SALARY_HOLD`) from 8 system accounts: `COLLECTION_CLEARING`, `EXTERNAL_SETTLEMENT_CONTROL`, `PROVIDER_FEE_WITHHELD` (provider-retained incoming fee offset, never PaySplit revenue), `PROVIDER_FEE_EXPENSE`, `PAYSPLIT_FEE_REVENUE` (unused in v1 sandbox), `RECONCILIATION_SUSPENSE`, `PROVIDER_RECEIVABLE`, and `PLATFORM_LOSS_WRITEOFF`. Use unified stored projection convention `balance_kobo = SUM(CREDIT) - SUM(DEBIT)` (global trial balance `= 0`), rendering `DEBIT`-normal system accounts as `-balance_kobo` (`DR`). Adopt Alternative A (pass-through net credit: `gross = provider_fee + net`, where Test Mode `provider_fee = 0`) as the v1 implementation baseline (`OD-14`).
- **Rationale:** Prevents negative customer balances, eliminates sign ambiguity in reconciliation queries, and ensures Paystack fees are never booked as revenue.
- **Consequences:** User-facing wallet endpoints filter `wallet_type = 'USER_SAVINGS'`; admin views distinguish provider fee offsets/expenses from revenue.
- **Evidence Required:** Real PostgreSQL trial-balance & per-account `NUMERIC` reconciliation tests (`0` kobo drift).
- **Open Dependencies:** Initial Alembic migration (`OD-14` `ACCEPTED`).
- **Approval Requirement:** Approved.

---

## ADR-008: Global Financial Transaction Lock Ordering *(Maps to Open Decision `OD-15`)*
- **Status:** **ACCEPTED**
- **Context:** Concurrent splits, rule/beneficiary edits, wallet archival, payout Tx 1/Tx 2, settlements, reversals, chargebacks, conflict resolutions, and wallet-to-salary returns require deterministic deadlock avoidance.
- **Decision / Approved Direction:** Mandate one canonical **12-table** global explicit `SELECT ... FOR UPDATE` ascending order across all multi-row financial and rule workflows: (`0. webhook_events` single-row claim if inline) -> `1. users (id ASC)` -> `2. virtual_accounts (id ASC)` -> `3. salary_payments (id ASC)` -> `4. wallet_salary_returns (id ASC)` -> `5. allocation_rules (id ASC)` -> `6. beneficiaries (id ASC)` -> `7. split_executions (id ASC)` -> `8. split_execution_items (id ASC)` -> `9. split_execution_funding_sources (id ASC)` -> `10. payout_transfers (id ASC)` -> `11. reconciliation_conflicts (id ASC)` -> `12. wallets (id ASC)`. Isolate `idempotency_records` to short pre/post transactions; treat append-only event/ledger tables as `INSERT`-only after parent locks are held; keep `outbox_jobs` polling in standalone fenced `FOR UPDATE SKIP LOCKED` claims. Explicitly distinguish existing-row `0..12` locks from implicit PostgreSQL FK `FOR KEY SHARE`, newly inserted rows (strictly parent-before-child topological insertion order per workflow), unique-index insertion contention, `AFTER INSERT` trigger `FOR UPDATE` (#9/#10 pre-locked), and deferred commit-scan locks. Acquire only the workflow-specific ascending subset and revalidate preconditions under lock.
- **Rationale:** Eliminates lock-inversion patterns across all 13 modules and aligns explicit row locks with implicit FK `FOR KEY SHARE`, unique-index insertion, and `AFTER INSERT` trigger locks.
- **Consequences:** All service transactions touching multiple financial entities must follow `1..12` strictly and pass real-Postgres concurrency stress tests.
- **Evidence Required:** Real PostgreSQL concurrent execution tests showing zero deadlocks and preserved invariants (`OD-15` accepted; verified in PostgreSQL test suite).
- **Open Dependencies:** Initial Alembic migration & Day 3 concurrency tests (`OD-15` `ACCEPTED`).
- **Approval Requirement:** Approved.

---

## ADR-009: Salary Classification & Non-Salary Credit Treatment (`OD-02`)
- **Status:** **ACCEPTED**
- **Context:** Settled DVA credits require both immediate sandbox usability for automatic salary splits and preserved quarantine/audit auditability (`USER:NON_SALARY_HOLD` + manual override).
- **Decision / Approved Direction:** Post every settled DVA inflow (`charge.success` matching an active `virtual_accounts.account_number` or `is_admin_test_payin`) to `USER:NON_SALARY_HOLD` first via `UNCLASSIFIED_CREDIT_RECEIVED`, and **immediately auto-promote in the same ACID transaction** to `USER:SALARY_CLEARING` (`CREDIT_CLASSIFIED_AS_SALARY`, `classification = 'CONFIRMED_SALARY'`, `status = 'CONFIRMED'`, `unallocated_available_kobo = net_amount_kobo`), triggering the `AUTOMATIC` split (`Tx 1`). Retain `USER:NON_SALARY_HOLD` and `POST /api/v1/collections/salary-payments/{id}/classify` for manual audit/override.
- **Rationale:** Preserves end-to-end ledger fidelity (`NON_SALARY_HOLD -> SALARY_CLEARING`) and manual admin/audit reclassification capability while eliminating manual friction for automatic DVA salary splits.
- **Consequences:** Paystack Test Mode `charge.success` payload fields are confirmed during Day 1 `STAGE_1_PROBE_GATE` (`OD-01`).
- **Evidence Required:** Real Paystack `charge.success` sandbox probe (`OD-01`) + same-tx inflow/promotion/auto-split PostgreSQL tests.
- **Open Dependencies:** `STAGE_1_PROBE_GATE` (`OD-01`).
- **Approval Requirement:** Approved (`OD-02` resolved).

---

## ADR-010: Manual `Run Now` Funding Scope & Percentage Calculation (`OD-03`, `OD-04` Option A)
- **Status:** **ACCEPTED**
- **Context:** `FR-15` anchors percentage rules to "the original confirmed salary payment", whereas `FR-18` allows manual `Run Now` on eligible unallocated funds without specifying single-source vs. pooled behavior.
- **Decision / Approved Direction:** Adopt **Option A**: `POST /api/v1/allocations/run-now` and `/preview` target **one selected** `salary_payment_id` or `wallet_salary_return_id` (defaulting to the user's oldest unallocated `CONFIRMED_SALARY` `salary_payment_id` when omitted), and calculate percentage rules against **that selected source's `net_amount_kobo` (or `wallet_salary_returns.amount_kobo`)** via `(base_kobo * percentage_bps) // 10000`. All draws trace cleanly in `split_execution_funding_sources`.
- **Rationale:** Guarantees deterministic, predictable `%` calculations for users and maps every manual run directly to a single verifiable source record.
- **Consequences:** `Run Now` preview and confirm share exact single-source validation under canonical locks (`1 -> 3 -> (4) -> 5 -> 6 -> 12`).
- **Evidence Required:** Preview-vs-confirm concurrency race tests and `WALLET_SALARY_RETURN` `Run Now` tests.
- **Open Dependencies:** `ADR-003`, `ADR-008` (all `ACCEPTED`).
- **Approval Requirement:** Approved (`OD-03`, `OD-04` resolved).

---

## ADR-011: Payout Failure, Reversal, Chargebacks & Typed Reconciliation
- **Status:** **ACCEPTED**
- **Context:** Pre-settlement `FAILED`, post-settlement `PARTIALLY_REVERSED` / `REVERSED`, timeout `UNCERTAIN`, contradictory post-restoration `SUCCESS`, and salary/non-salary chargebacks require immutable audit logs, tamper-resistant cumulative totals, unlinked funding-source parity, and chargeback modeling independent of payout/execution references.
- **Decision / Approved Direction:** Make `payout_reversal_events`, `payout_reversal_funding_restorations`, `collection_refund_events`, and `salary_funding_adjustments` immutable event logs. Protect derived projections (`payout_transfers.total_reversed_kobo`, `split_execution_funding_sources.restored_kobo`) via strict `paysplit_owner` vs. `paysplit_app` ownership (including idempotent `CREATE ROLE paysplit_app` bootstrap DDL for Neon/CI) and column/table `REVOKE UPDATE` from `paysplit_app`, paired with `SECURITY DEFINER` (`SET search_path = pg_catalog`, `REVOKE EXECUTE FROM PUBLIC`, valid SQL `COALESCE(...)`) `AFTER INSERT` parent-lock triggers and `DEFERRABLE` commit-time sum triggers. Enforce `is_full_reversal` consistency `CHECK`/deferred triggers, `collection_refund_events` (`non-unique provider_dispute_reference`, `UNIQUE provider_refund_reference`, `UNIQUE webhook_event_id`, cumulative `<= net_amount_kobo` cap under lock), typed `split_execution_items` FKs eliminating `MATCH SIMPLE` NULL-bypass, and typed `salary_funding_adjustments` supporting `WALLET_SALARY_RETURN` conflict recovery. Keep `split_executions.status` (`PENDING | SUCCESSFUL | PARTIALLY_COMPLETED | FAILED`) distinct from `reversed_count` and item/transfer reversal states while preserving `USER_SAVINGS` allocations.
- **Rationale:** Removes fragile GUC/trigger-depth assumptions, enforces same-workflow parity via non-null composite FKs, supports independent chargebacks & partial refunds cleanly, and ensures Neon/CI migrations initialize roles idempotently.
- **Consequences:** Day 1 initial migration must establish `paysplit_owner`/`paysplit_app` idempotently and verify privilege separation in live PostgreSQL.
- **Evidence Required:** Real PostgreSQL tests of `REVOKE UPDATE` rejection, `SECURITY DEFINER` rollbacks, deferred sum triggers, out-of-order/duplicate/partial reversals, and chargeback shortfall accounting, plus Paystack transfer/reversal Day 1 probe (`STAGE_1_PROBE_GATE` `OD-01`, `OD-13`).
- **Open Dependencies:** `STAGE_1_PROBE_GATE` (`OD-01`, `OD-13`).
- **Approval Requirement:** Approved (schema/privileges approved; reversal webhook payloads probed in Day 1).

---

## ADR-012: Provider Integration Boundaries & Sandbox Probe Gates
- **Status:** **`STAGE_1_PROBE_GATE`** *(adapter interfaces & fallback boundaries approved; live sandbox contracts for `OD-01`, `OD-06`, `OD-08`, `OD-13` MUST be probed on Day 1 — never mocked)*
- **Context:** Paystack, Dojah, and Brevo/Resend expose non-identical auth, webhook, SDK, and simulator behaviors that cannot be inferred from docs alone; international KYC (`OD-07`) is defined as one lightweight `GH`/`GB`/`US` metadata + liveness profile.
- **Decision / Approved Direction:** Implement capability-aware adapter `Protocol` boundaries (`VirtualAccountProvider`, `BankDirectoryProvider`, `TransferProvider`, `KYCProvider`, `EmailProvider`) with zero automatic runtime failover across financial providers; pre-KYC beneficiary creation pre-generates `beneficiaries.id` UUID in Python, encrypts NUBANs with `AAD = f"{user_id}:{beneficiary_id}"`, and defers `POST /transferrecipient` sync until KYC `APPROVED`. Active KYC supports Nigeria (`NG`: `BVN` or `NIN` + Liveness) plus one lightweight international profile (`GH`/`GB`/`US`: `PASSPORT` or `NATIONAL_ID` metadata in `international_fields_json` + liveness session, zero binary document blobs). Mandate live Day 1 sandbox probes (`STAGE_1_PROBE_GATE`) for **`OD-01`**, **`OD-06`**, **`OD-08`**, **`OD-13`**, and Brevo/Resend real-inbox delivery before finalizing adapter implementations—never mock provider probes.
- **Rationale:** Separates approved internal domain/schema contracts from unverified external sandbox APIs while keeping international KYC lightweight and retention-safe.
- **Consequences:** Day 1 must execute and log real HTTP sandbox probes for Paystack, Dojah, and Brevo/Resend; fallback escalation occurs only if a probe fails.
- **Evidence Required:** Logged real sandbox HTTP responses from Paystack Test Mode, Dojah Sandbox, and Brevo/Resend Sandbox.
- **Open Dependencies:** **`STAGE_1_PROBE_GATE`** (`OD-01`, `OD-06`, `OD-08`, `OD-13`; `OD-07` `ACCEPTED`).
- **Approval Requirement:** Adapter design approved; live provider contracts gated at **`STAGE_1_PROBE_GATE`**.

---

## ADR-013: Authentication, Admin Identity Model, Sessions, Encryption & Key Management
- **Status:** **ACCEPTED**
- **Context:** Browser cookie security (`SameSite=Strict`), password-reset portal scoping, PII encryption AAD binding, cross-user ledger isolation, and admin freshness require airtight enforcement.
- **Decision / Approved Direction:** Administrators share the `users` table (`role = 'ADMIN'`, `admin_tier IN ('STANDARD_ADMIN', 'FINANCE_ADMIN')` enforced by `CHECK`, with `role = 'USER'` having `admin_tier IS NULL`), while `/api/v1/admin/auth/*` vs. `/api/v1/auth/*` portals, JWT `aud` (`paysplit-admin` vs. `paysplit-web`), and `password_reset_tokens.portal_scope ('USER' | 'ADMIN')` are strictly separated. Proxy `/api/v1/:path*` via Vercel (`vercel.json`) so SPA and Render API share one origin for **`HttpOnly; Secure; SameSite=Strict`** refresh cookies (`family_id` reuse revocation + `X-CSRF-Token`), alongside `HS256` 15m in-memory JWTs and `POST /api/v1/auth/close-account` (`FR-25`, step-up password, `409` if balances `> 0` or `PENDING`/`UNCERTAIN` transfers exist). Pre-generate `beneficiaries.id` UUID in Python prior to **AES-256-GCM** encryption (`AAD = f"{user_id}:{beneficiary_id}"`) and enforce single-user journal isolation (`ledger_entries.user_id` populated via `BEFORE INSERT` trigger + `DEFERRABLE` `COUNT(DISTINCT user_id) <= 1`). Isolate `JWT_SECRET_KEY`, `KYC_HASH_PEPPER`, `BENEFICIARY_HASH_PEPPER`, `FIELD_ENCRYPTION_KEY`, `PAYSTACK_SECRET_KEY`, and `WORKER_CRON_SECRET`. Require `FINANCE_ADMIN` + step-up password confirmation for conflict resolution.
- **Rationale:** Prevents cross-portal password resets, cross-origin cookie rejection, pre-insert UUID AAD bugs, and cross-tenant journal corruption.
- **Consequences:** Requires `vercel.json` rewrite rule in frontend deploy and 6 distinct env secrets.
- **Evidence Required:** Automated security matrix tests (IDOR, RBAC, `portal_scope`, `close-account` `409` guard, DB-fresh admin demotion, refresh reuse revocation, CSRF/`SameSite=Strict`, AES-256-GCM pre-UUID AAD/rotation, log redaction, live-key boot block).
- **Open Dependencies:** None (`OD-14`/`OD-15` `ACCEPTED`).
- **Approval Requirement:** Approved.

---

## ADR-014: Deployment, Dual-Trigger Outbox Draining & Lightweight PDF (`OD-09`, `OD-12`)
- **Status:** **`STAGE_1_PROBE_GATE`** *(outbox fencing & `fpdf2` statement spec **`ACCEPTED`**; external cron reliability across Render sleep gated on `STAGE_1_PROBE_GATE` `OD-12`)*
- **Context:** Render Free Web Services sleep after 15 min inactivity and provide no dedicated background worker process; statement PDF exports must fit cleanly inside `512 MB` RAM; outbox jobs must drain immediately during active requests while remaining crash-recoverable.
- **Decision / Approved Direction:** Persist async jobs (`WEBHOOK_PROCESS`, `EMAIL_DISPATCH`, `PAYOUT_DISPATCH`, `RECONCILIATION_CHECK`, `MONTHLY_SUMMARY`) in PostgreSQL `outbox_jobs` with strict status/fencing/lease/attempt/dead-letter `CHECK`s (every transition out of `PROCESSING` explicitly clears `claim_fencing_token`, `claimed_by_worker_id`, `claimed_at`, and `lease_expires_at` back to `NULL`), claim-time `attempt_count` + `claim_generation` increments (`FOR UPDATE SKIP LOCKED`), conditional worker finalization rejecting stale workers, `UNCERTAIN` holds before duplicate `POST /transfer` submits, and `FINANCE_ADMIN` audited replay. Trigger **immediate async in-process outbox draining** right after webhook and `Run Now` DB commits for low-latency UX, paired with authenticated **`POST /api/v1/internal/worker/drain`** (`WORKER_CRON_SECRET`) for crash recovery and Render sleep wakeups (`STAGE_1_PROBE_GATE` `OD-12`). Support statement presets (`last_30_days`, `current_month`, `previous_month`, `custom` up to `366 days` / `10,000` rows) using pure-Python **`fpdf2`** (`< 15 MB` RAM) for PDF (`OD-09` resolved) alongside formula-safe CSV export.
- **Rationale:** Combines sub-second interactive dispatch during active requests with PostgreSQL durability + external cron crash recovery, while keeping PDF exports well inside Render's `512 MB` ceiling.
- **Consequences:** Immediate async drain provides fast test/demo execution without sacrificing crash-safe DB recovery when workers crash or Render sleeps.
- **Evidence Required:** Real PostgreSQL lease-expiry/reclaim/stale-worker/DLQ crash tests, `fpdf2` `< 15 MB` memory verification, and Day 2–3 staging external cron verification (`STAGE_1_PROBE_GATE` `OD-12`).
- **Open Dependencies:** **`STAGE_1_PROBE_GATE`** (`OD-12`); `OD-09` **`ACCEPTED`**.
- **Approval Requirement:** Outbox fencing & `fpdf2` PDF spec approved; external cron reliability gated at **`STAGE_1_PROBE_GATE`**.
