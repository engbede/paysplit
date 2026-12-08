# Architecture Decision Records (ADR) — PaySplit

> **Status:** Approved Technology Direction — Updated for PRD v1.2 Alignment  
> **Scope:** Sandbox / Test Mode Only — Not Production-Ready

---

## ADR-001: Modular Monolith (Python + FastAPI + PostgreSQL) vs. Separate Python + Go Services

### Context
PaySplit is being built for the Talent Nation Full Stack Engineer assessment within a strict **six-day MVP deadline**. We evaluated whether to split the application backend (Python/FastAPI) and financial core (Go) into separate services or unify them in a single modular monolith.

### Decision
**Adopt a Modular Monolith in Python + FastAPI + SQLAlchemy + Alembic + Pydantic backed by PostgreSQL.** Do **not** introduce a separate Go service for the six-day MVP.

Maintain **13 distinct internal domain modules** with explicit service boundaries:
1. `identity` (Identity & authentication)
2. `kyc` (KYC & eligibility)
3. `collections` (Collections & salary payments)
4. `wallets` (Wallets)
5. `beneficiaries` (Beneficiaries)
6. `rules` (Allocation rules)
7. `allocation` (Allocation engine)
8. `ledger` (Double-entry ledger)
9. `payouts` (Payouts)
10. `reconciliation` (Reconciliation)
11. `notifications` (Notifications)
12. `administration` (Administration)
13. `audit` (Audit)

### Rationale
1. **Six-Day Delivery Constraint:** A single backend runtime eliminates dual build pipelines, dual deployment services, and cross-service contract churn.
2. **Atomic Cross-Module Transactions:** A shared PostgreSQL database enables atomic ACID transactions spanning salary confirmation, execution records, ledger journals, payout reservations, notifications, and audit logs.
3. **Eliminating Distributed Transaction Hazards:** Removes inter-service network failures, distributed locking, and saga compensation overhead between API and ledger.
4. **Simpler Local Integration Testing & Debugging:** Single process, unified Alembic migrations, unified OpenAPI 3.1 schema generation.
5. **Engineering Focus:** Concentrates effort on financial correctness, real sandbox provider integrations, and a polished HTML5/CSS3/React user experience.
6. **Future Extraction Path:** Keeping module interfaces and DB ownership separated preserves the option to extract `ledger` or `allocation` into a Go service post-MVP if warranted. This is a pragmatic delivery decision, not a claim that microservices are inherently inferior.

---

## ADR-002: Integer Monetary Representation (NGN Kobo `BIGINT`) & Immutable Double-Entry Ledger

### Decision
1. Represent **all monetary amounts** as 64-bit integers (`BIGINT` in PostgreSQL, `int` in Python) in **NGN kobo** (`1 NGN = 100 kobo`). Floating-point types are prohibited for money.
2. Represent **percentage rules** as integer **basis points (`percentage_bps`)** where `10000 bps = 100.00%` and `1 bps = 0.01%`:
   $$\text{allocation\_kobo} = \left\lfloor \frac{\text{original\_salary\_kobo} \times \text{percentage\_bps}}{10000} \right\rfloor$$
   followed by available-funds validation (skip entire rule if insufficient funds; zero partial allocation).
3. Enforce an **append-only double-entry ledger** (`ledger_journals` + `ledger_entries`) where every posted journal balances ($\sum \text{DEBIT} = \sum \text{CREDIT}$) atomically, historical posted entries are never modified, and reversals/refunds use compensating journals.

---

## ADR-003: Distinct Automatic and Manual (`Run Now`) Split Executions

### Context
A naive `UNIQUE (salary_payment_id)` constraint on `split_executions` would block legitimate manual **Run Now** operations against remaining unallocated salary funds (e.g., after a user adds/edits rules or after a failed payout reversal returns funds to salary clearing).

### Decision
1. Model `split_executions` with `execution_mode` (`AUTOMATIC` | `MANUAL`) and an explicit `idempotency_key` (`UNIQUE`).
2. Enforce **at most one `AUTOMATIC` execution per eligible `salary_payment_id`** using a PostgreSQL partial unique index (`WHERE execution_mode = 'AUTOMATIC'`).
3. Allow **`MANUAL` (`Run Now`) executions** against eligible unallocated available funds, recorded with an explicit `split_execution_funding_sources` ledger linkage tracing exact `salary_payment_id` funding sources and kobo amounts drawn.
4. Track unallocated available balance per confirmed `salary_payment` alongside locked `SALARY_CLEARING` wallet balance so previously allocated and pending-committed funds (`PAYOUT_IN_TRANSIT`) can **never** be reused.

---

## ADR-004: Provider Operations, Confirmation Discipline & State Controls

### Decision
1. Never declare an incoming pay-in (including Admin test-pay-in) or an outbound transfer successful until **authoritative provider confirmation** (verified webhook or provider verify API) is received.
2. Require raw-body HMAC signature verification, `webhook_events` deduplication, monotonic state machines, and scheduled/on-demand reconciliation for pending transfers.
3. Gate **Wallet-to-salary movement** behind an explicit operating-model/provider support flag (`WALLET_TO_SALARY_MOVEMENT_ENABLED`, disabled by default until confirmed); external wallet funding is excluded in v1.

---

## ADR-005: Frontend Technology Direction (HTML5 + CSS3 + JavaScript + React + Vite)

### Decision
1. Build the frontend explicitly with **semantic HTML5**, **organized maintainable CSS3** (design tokens, responsive layouts, accessible forms/navigation, animations), **JavaScript**, **React**, and **Vite**.
2. Isolate all HTTP/auth/payment calls in dedicated API service modules derived from the backend **OpenAPI** contract—never inside page components.
3. Defer final visual styling details until supplied Figma screenshots are reviewed prior to Day 5 frontend build.

---

## ADR-006: Free-Tier Deployment Topology (Subject to Verified Limits)

### Decision
- **Frontend:** Vercel Hobby ($0/mo, 100 GB bandwidth/mo, non-commercial use)
- **Backend:** Render Free Web Service ($0/mo, 512 MB RAM, 15-min inactivity spin-down)
- **Database:** Neon Free Tier ($0/mo, 1 GB storage/project, 100 CU-hrs/mo, persistent—avoids Render Free Postgres 30-day expiry)
