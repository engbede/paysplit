# PaySplit — Tool & Architecture Choice Write-Up

**Product:** PaySplit (Automated Salary Allocation & Goal Savings FinTech Platform)  
**Assessment Deliverable:** Tool-Choice Engineering Rationale  
**Date:** December 2026

---

## 1. Architectural Pattern: Modular Monolith over Microservices

PaySplit uses a **single deployable modular monolith** organized into **13 explicit internal domain modules** (`identity`, `kyc`, `collections`, `wallets`, `beneficiaries`, `rules`, `allocation`, `ledger`, `payouts`, `reconciliation`, `notifications`, `administration`, `audit`) backed by a single PostgreSQL database.

- **Why not microservices?** Salary inflows, rule evaluation, balance reservation, double-entry ledger posting, and `outbox_jobs` enqueueing must occur in **one ACID transaction** (`BEGIN ... COMMIT`). Splitting those boundaries across independent services would introduce distributed two-phase commit or saga compensation hazards during payday spikes—unnecessary overhead given a single-team assessment deadline and Render Free (`512 MB` RAM) runtime constraints.
- **Why strict module boundaries anyway?** Only the `ledger` service posts `ledger_journals` and `ledger_entries`; only `reconciliation` resolves `UNCERTAIN` payout states; and all financial workflows follow a canonical **12-table ascending `SELECT ... FOR UPDATE` lock hierarchy** to avoid deadlock inversions.

---

## 2. Backend Stack: Python 3.12 + FastAPI + SQLAlchemy + Alembic + PostgreSQL

| Choice | Why Selected | Alternative Rejected |
|---|---|---|
| **Python 3.12 + FastAPI** | Native `async/await`, first-class OpenAPI 3.1 schema generation, concise financial domain modeling, rapid delivery for 75 endpoints. | Node/Express (weaker decimal/integer typing discipline without TS overhead); Go sidecar (violates single-deployable constraint under tight hosting limits). |
| **PostgreSQL (Neon)** | Strict `BIGINT` storage for kobo, `DEFERRABLE INITIALLY DEFERRED` constraint triggers (`COUNT >= 2`, `SUM(CREDIT) = SUM(DEBIT)`, `COUNT(DISTINCT user_id) <= 1`), `FOR UPDATE SKIP LOCKED` outbox workers, and `SECURITY DEFINER` role/column privilege separation (`paysplit_owner` vs `paysplit_app`). | SQLite (lacks row-level locking, `SKIP LOCKED`, role/privilege isolation, and deferred cross-row ledger triggers). |
| **SQLAlchemy 2 + Alembic** | Declarative 28-entity schema with explicit `BIGINT` bounds + versioned forward/rollback migrations (`0001_initial_schema.py`). | Raw ad-hoc SQL scripts (harder to track deterministic up/down state in CI and Neon). |
| **Pydantic v2** | Strict decimal-string kobo validation (`^(0|[1-9][0-9]*)$`) preventing floating-point coercion at API boundaries. | Standard JSON floats (IEEE-754 precision loss on kobo/Naira rounding). |

---

## 3. Financial Safety, Security & Document Tooling

| Library / Primitive | Role & Rationale |
|---|---|
| **`BigInt` (FE) + Integer Kobo & Basis Points (BE)** | Eliminates floating-point drift. Percentage calculations strictly use integer floor arithmetic `(principal_kobo * percentage_bps) // 10000`, keeping remainders in `USER:SALARY_CLEARING`. |
| **`argon2-cffi` (Argon2id)** | Memory-hard password hashing resistant to GPU cracking for both customer (`paysplit-web`) and admin (`paysplit-admin`) portals. |
| **`cryptography` (AES-256-GCM + HMAC-SHA256)** | Encrypts beneficiary bank accounts with authenticated `AAD = f"{user_id}:{beneficiary_id}"` (pre-generated UUID before `INSERT`) and enforces separate domain keys (`KYC_HASH_PEPPER`, `BENEFICIARY_HASH_PEPPER`) for blind-index uniqueness without exposing plaintext BVN/NIN or NUBANs. |
| **In-Memory JWT + `HttpOnly` Refresh Cookies + CSRF** | Access tokens stay in JS module memory (zero `localStorage` / `sessionStorage` tokens), mitigating XSS exfiltration while `SameSite=Strict` cookies and `X-CSRF-Token` headers protect cookie refreshes. |
| **`fpdf2` (PDF Statements)** | Pure-Python PDF generation keeping memory usage small (`< 15 MB`) inside Render Free's `512 MB` RAM limit without needing headless Chromium or WeasyPrint system libraries. |

---

## 4. Frontend Stack: HTML5 + CSS3 + JavaScript + React + Vite

- **Vite + React 18 (JavaScript):** Fast HMR builds, minimal bundle footprint, zero runtime CSS-in-JS memory overhead, and strict compatibility with the approved HTML5/CSS3/React/Vite baseline.
- **Modular Vanilla CSS3 (`tokens.css`, `base.css`, `layout.css`, `components.css`, `animations.css`):** Full control over accessible focus rings, high-contrast status badges (ensuring `UNCERTAIN` bank outcomes render calmly in blue rather than red failure styling), and `1280px` desktop table vs `375px` mobile card-list responsiveness with zero horizontal overflow.

---

## 5. Providers & Free-Tier Hosting Architecture

- **Paystack (Collections, DVA, Bank Resolution, Payouts):** Official Nigerian DVA and NUBAN payout rails; webhooks verified via `X-Paystack-Signature` (`HMAC-SHA512`) and deduplicated via `webhook_events`.
- **Dojah (KYC & Liveness):** Supports Nigerian BVN/NIN verification + liveness sessions alongside international (`GH`/`GB`/`US`) passport/national ID metadata verification without storing raw identity document binaries.
- **Brevo / Resend (Email Outbox):** Transactional verification, reset, and salary-split alert delivery drained asynchronously from fenced `outbox_jobs` workers (`claim_generation` + `claim_fencing_token`).
- **Vercel Hobby (`frontend/vercel.json`) + Render Free (`render.yaml`) + Neon Free:** `vercel.json` rewrites `/api/v1/:path*` directly to `https://paysplit-api.onrender.com/api/v1/:path*` so browser requests share one origin, allowing strict `SameSite=Strict` refresh cookies without cross-site cookie rejections. All environments run fail-closed under `SANDBOX_MODE=true`.
