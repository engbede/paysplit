# Architecture Decision Records (ADR) — PaySplit

> **Status:** Proposed for Approval (MVP — 6-Day Delivery Window)  
> **Scope:** Sandbox / Test Mode Only — Not Production-Ready

---

## ADR-001: Single Modular Monolith (Python + FastAPI + PostgreSQL) vs. Separate Python + Go Services

### Context
The initial proposed stack suggested:
- **Frontend:** React and JavaScript
- **Application Backend:** Python and FastAPI
- **Financial Core:** Go
- **Database:** PostgreSQL
- **API Documentation:** OpenAPI
- **Deployment:** Free-tier cloud services

Our delivery deadline is **six days** for a complete, verifiable MVP covering authentication, Nigerian KYC/liveness integration, virtual salary collection accounts, deterministic salary allocation rules, double-entry ledger, outbound beneficiary bank transfers, webhook deduplication, pending transaction reconciliation, audit logging, and a React frontend.

### Decision
**Reject the two-service Python + Go split for the 6-day MVP.**  
Adopt a **Modular Monolith in Python + FastAPI backed by PostgreSQL**, with strict internal domain boundaries isolating `ledger`, `allocation`, `payouts`, and `reconciliation` behind pure domain/service interfaces.

### Rationale
1. **Six-Day Delivery Risk:** Maintaining two separate backend runtimes (Python/FastAPI + Go) doubles build tooling, dependency management, container/runtime configuration, CI pipelines, error-handling conventions, and deployment surfaces—without adding functional capability within a 6-day window.
2. **Where Financial Correctness Actually Lives:** Financial correctness in PaySplit comes from **PostgreSQL ACID transactions**, **`BIGINT` integer arithmetic in NGN kobo**, **row-level pessimistic locking (`SELECT ... FOR UPDATE`)**, **`UNIQUE` idempotency constraints**, **`CHECK` constraints**, and **immutable double-entry invariants**—not from implementing HTTP handlers in Go instead of Python. Python's native arbitrary-precision `int` avoids integer overflow in application calculations, while PostgreSQL `BIGINT` (`int64`, up to ~₦92 quadrillion in kobo) enforces storage bounds.
3. **Eliminating Distributed Transaction Failure Modes:** In a two-service split, confirming a salary payment (Python or Go), executing split allocations, writing double-entry journal lines, recording audit logs, and queuing outbound transfers would require cross-service authentication, network retries, and distributed saga/outbox coordination. In a modular monolith sharing one PostgreSQL database, all of these state transitions commit **atomically in a single ACID database transaction**.
4. **Native OpenAPI Requirement:** FastAPI generates OpenAPI 3.1 schemas, request/response validation, and Swagger/ReDoc docs directly from Pydantic models with zero extra codegen tooling, accelerating backend + frontend integration.
5. **Free-Tier Hosting Limits:** Hosting two backend services on free-tier PaaS (e.g., Render) doubles cold-start penalties (15-minute spin-down), memory overhead (512 MB per service), and inter-service latency. A single backend service avoids internal hop timeouts during webhook processing.
6. **Preserving a Clean Extraction Path:** By isolating `app/domain/ledger/`, `app/domain/allocation/`, and `app/domain/reconciliation/` behind clean Python service interfaces (and preventing FastAPI routers from querying ledger tables directly), the financial core can be extracted into a dedicated Go service post-MVP if throughput or team structure justifies it.

### Consequences
- **Positive:** Single backend repository/runtime, atomic DB transactions across rules + ledger + payouts + audit logs, native OpenAPI docs, fastest path to a well-tested 6-day MVP.
- **Negative / Trade-off:** Single-process scaling ceiling (irrelevant for sandbox MVP); future extraction to Go requires re-implementing the internal domain module in Go and adding an internal RPC/outbox contract.

---

## ADR-002: Integer Monetary Representation (NGN Kobo `BIGINT`) & Immutable Double-Entry Ledger

### Context
PaySplit calculates fixed and percentage-based salary splits and must guarantee zero rounding drift, zero silent truncation, and full auditability across deposits, internal wallet allocations, external payouts, and reversals.

### Decision
1. Represent **all monetary amounts** in database columns, API schemas, and domain logic as **64-bit integers (`BIGINT` in PostgreSQL, `int` in Python) in NGN kobo** (`1 NGN = 100 kobo`). Floating-point types (`float`, `REAL`, `DOUBLE PRECISION`) are prohibited for monetary values.
2. Represent **percentage rules** as **integer basis points (`percentage_bps`, `SMALLINT` / `INTEGER`)** where `10000 bps = 100.00%` and `1 bps = 0.01%`. Compute allocations using exact integer floor division on the **original confirmed salary**:
   $$\text{allocation\_kobo} = \left\lfloor \frac{\text{original\_confirmed\_salary\_kobo} \times \text{percentage\_bps}}{10000} \right\rfloor$$
3. Implement an **append-only double-entry ledger** (`ledger_journals` + `ledger_entries`) where every journal balances (`SUM(debits) == SUM(credits)`), and every adjustment or failed payout creates a **compensating reversal journal** rather than mutating or deleting past rows.

### Consequences
- Unallocated remainder kobo (from floor division or skipped rules) naturally stays in the user's `SALARY_CLEARING` wallet—never lost, never over-allocated.
- Balance queries can read cached wallet balance projections guarded by `SELECT ... FOR UPDATE` and verified against `ledger_entries` sums.

---

## ADR-003: Webhook Deduplication, Out-of-Order Handling, and Pending Reconciliation

### Context
External payment providers deliver webhooks asynchronously, may retry identical events multiple times, and may deliver events out of order (e.g., `transfer.success` arriving before the synchronous `POST /transfer` response is persisted, or `transfer.reversed` arriving after a transient failure).

### Decision
1. Persist every verified incoming webhook in `webhook_events` with a unique constraint on `(provider, provider_event_key)` before processing.
2. Enforce explicit **monotonic state machines** on `salary_payments` and `payout_transfers` so stale/out-of-order transitions are safely ignored or logged without corrupting ledger balances.
3. Implement an idempotent **reconciliation service** (runnable via scheduled job or secured internal/admin endpoint) that queries the provider (`GET /transfer/verify/{reference}`) for transfers stuck in `INITIATED`, `OTP_REQUIRED`, or `PENDING` beyond a configurable age threshold.

### Consequences
- Duplicate webhooks return `200 OK` safely after recording `IGNORED_DUPLICATE`.
- Missed webhooks during free-tier server sleep are recovered via reconciliation without manual DB intervention.

---

## ADR-004: Sandbox Provider Selection & Adapter Abstraction

### Context
PaySplit requires five external capabilities in sandbox/test mode:
1. Authentication & email verification
2. Nigerian KYC (BVN/NIN) & liveness
3. Virtual salary collection accounts (DVA)
4. Outbound Nigerian bank transfers
5. Transactional email

### Decision
1. **Authentication & Email Verification:** Implement natively in FastAPI (Argon2id password hashing, short-lived JWT access tokens, hashed DB-backed refresh tokens, and signed/hashed email verification tokens) paired with our transactional email provider. *Avoids external Auth0/Clerk user-sync split-brain with our KYC and ledger `users` table.*
2. **Virtual Accounts & Bank Transfers:** **Paystack Sandbox (Test Mode)** (`sk_test_...`, `preferred_bank: "test-bank"` for DVA, Paystack Transfers API + webhooks).
3. **Nigerian KYC & Liveness:** **Dojah Sandbox** (`https://sandbox.dojah.io`) behind a `KYCProvider` protocol interface (with **Youverify Sandbox** documented as fallback).
4. **Transactional Email:** **Brevo** (`"X-Sib-Sandbox": "drop"` header, 300 emails/day free) or **Resend** (`delivered@resend.dev`, 100 emails/day free) behind an `EmailProvider` protocol interface.

### Consequences
- All providers sit behind strict Python `Protocol` interfaces. Automated unit/integration tests use deterministic test doubles; live sandbox verification uses actual sandbox HTTP adapters with real sandbox API keys configured in `.env`.
- Mock test doubles are **never** presented as evidence of real provider integration.

---

## ADR-005: Free-Tier Deployment Topology (Subject to Verified Limits)

### Context
The MVP must be deployable on free-tier services without hidden expiration traps or unexpected billing.

### Decision
- **Frontend (React JS / Vite):** **Vercel Hobby** ($0/mo, 100 GB bandwidth/mo, non-commercial use).
- **Backend (Python FastAPI):** **Render Free Web Service** ($0/mo, 512 MB RAM, auto-sleeps after 15 min inactivity).
- **Database (PostgreSQL):** **Neon Free Tier** ($0/mo, 1 GB storage per project, 100 CU-hours/mo, scales to zero after 5 min, **no 30-day DB deletion** unlike Render's free Postgres).

### Trade-offs & Mitigations
- **Render 15-minute spin-down:** Cold starts (several seconds) may cause initial webhook deliveries to time out if the service is asleep. Mitigation: Paystack retries failed webhooks automatically, and our pending-transaction reconciliation job pulls missed state on wakeup.
- **Render Free Postgres avoided:** Render deletes free Postgres instances after 30 days; Neon avoids this trap.
