# Security & Financial Risk Design — PaySplit

> **Scope:** Sandbox / Test Mode MVP — **ARCHITECTURE APPROVED — IMPLEMENTATION AUTHORIZED** *(implementation & test execution remain pending Day 1–6 build)*
>
> **Note:** Not production-ready. Sandbox credentials (`sk_test_*`) and test identity data only.

---

## 1. JWT, Session Security & Reconciled Admin Identity Model

- **Shared `users` Identity Storage with Strict Auth/Portal Separation (Reconciled Across DB, API & Security):**
  - Customers and Administrators **share the PostgreSQL `users` table** (`role` IN `'USER' | 'ADMIN'`), constrained by `CHECK ((role = 'USER' AND admin_tier IS NULL) OR (role = 'ADMIN' AND admin_tier IN ('STANDARD_ADMIN', 'FINANCE_ADMIN')))`.
  - **Authentication & Portal Isolation:** Customer login (`POST /api/v1/auth/login`) rejects `role != 'USER'`; Admin login (`POST /api/v1/admin/auth/login`) and password reset (`/api/v1/admin/auth/forgot-password`, `/reset-password`) reject `role != 'ADMIN'`. Customer JWTs (`aud: "paysplit-web"`, `role: "USER"`) are rejected on all `/api/v1/admin/*` routes (`403`), and admin credentials do not access customer-facing financial mutation endpoints.
  - **Admin Privilege Freshness:** Every `/api/v1/admin/*` request re-reads `users.role`, `users.admin_tier`, and `users.is_active` from PostgreSQL (never trusting stale JWT claims alone if an administrator was demoted or deactivated).
- **Password Hashing:** `Argon2id` for both User and Admin accounts.
- **JWT Access Token (`15 min` TTL):**
  - Allowed signing algorithm: **explicitly `HS256` only** (reject `none`, `RS*`, and unconfigured `alg` headers).
  - Signed with dedicated `JWT_SECRET_KEY` (CSPRNG 256-bit secret stored in server env only).
  - Required validated claims: `iss` (`paysplit-api`), `aud` (`paysplit-web` for users; `paysplit-admin` for admins), `sub` (user UUID), `role` (`USER` | `ADMIN`), `jti` (unique token ID), `iat`, `exp`.
- **Refresh Sessions & Reuse Detection (`7 days` TTL):**
  - Opaque CSPRNG tokens (`secrets.token_urlsafe(48)`) stored as `SHA-256` hashes in `refresh_sessions` with `family_id` and `replaced_by_session_id`.
  - **Rotation & Reuse Detection:** Refreshing issues a new session in the same `family_id` and marks the old row `revoked_at`. Presenting an already-rotated/revoked token triggers **family-wide revocation** (`UPDATE refresh_sessions SET revoked_at = NOW(), revoked_reason = 'REUSE_DETECTED' WHERE family_id = ...`) and logs a critical security event in `audit_logs`.
  - **Password Reset / Password Change Invalidation:** Resetting or changing a User or Admin password atomically revokes **all** active `refresh_sessions` for that `user_id`.

---

## 2. Browser Authentication, Transport, CSRF, CORS & Rate Limiting

- **Access Token Storage:** Held **in JavaScript memory only** (React state/context—never `localStorage` or `sessionStorage`, preventing XSS token persistence across tabs/reloads).
  - **Refresh Token Transport (`SameSite=Strict` via Same-Origin Vercel Proxy):** Configure **`vercel.json` (`/api/v1/:path*` rewrite proxy)** so the Vercel React SPA and Render FastAPI backend share **one browser origin** for `HttpOnly; Secure; SameSite=Strict` refresh cookies and CSRF protection (`X-CSRF-Token` double-submit + strict `Origin`/`Referer` validation against `FRONTEND_ORIGIN`).
- **CSRF Protection:** Cookie-authenticated session routes (`/auth/refresh`, `/auth/logout`, `/admin/auth/refresh`, `/admin/auth/logout`) require an explicit CSRF header (`X-CSRF-Token` matching a readable CSRF cookie using constant-time comparison) **plus** strict `Origin`/`Referer` validation against `FRONTEND_ORIGIN`.
- **Account Closure & Portal-Scoped Reset Tokens (`password_reset_tokens.portal_scope`):** `password_reset_tokens` enforces `portal_scope IN ('USER', 'ADMIN')` so customer reset links cannot reset admin accounts and vice versa. `POST /api/v1/auth/close-account` (`FR-25`) requires `current_password` step-up verification and blocks closure with `409 Conflict` if any balance `> 0` or any transfer is `PENDING`/`UNCERTAIN`.
- **CORS Allowlist:** Explicit `FRONTEND_ORIGIN` allowlist (`allow_credentials=True` only for exact trusted origin; never wildcard `*`).
- **Rate Limiting:** Sliding-window/token-bucket throttling returning `429 Too Many Requests` (`RATE_LIMITED`) on `/auth/register`, `/auth/login`, `/auth/resend-verification`, `/auth/forgot-password`, `/admin/auth/login`, `/admin/auth/forgot-password`, `/kyc/submit`, `/beneficiaries/resolve`, and `/allocations/run-now`.
- **HTTPS & Security Headers:** Enforce HTTPS redirect/HSTS in deployment, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and strict `Content-Security-Policy` on frontend/API responses.

---

## 3. Cryptographic Key Separation, AES-256-GCM, Webhooks & Rotation

Every cryptographic purpose uses **strictly separate key material** (zero key reuse):

| Secret / Key Env Var | Purpose | Algorithm & Format | Rotation & Previous-Key Handling |
| :--- | :--- | :--- | :--- |
| `JWT_SECRET_KEY` | Access token signing | `HS256` (256-bit random) | Rotate during maintenance or dual-verify window |
| `KYC_HASH_PEPPER` | BVN/NIN deduplication hash | `HMAC-SHA256` (`hash_key_version`) | Versioned in `kyc_verifications.hash_key_version` |
| `BENEFICIARY_HASH_PEPPER` | Beneficiary NUBAN deduplication hash | `HMAC-SHA256` (`hash_key_version`) | **Separate from `KYC_HASH_PEPPER`**; versioned in `beneficiaries.hash_key_version` |
| `FIELD_ENCRYPTION_KEY` | Retrievable beneficiary account number | **AES-256-GCM** (`enc_key_version`) | Supports `FIELD_ENCRYPTION_PREVIOUS_KEYS` map `{version: key}` for zero-downtime decryption & lazy/batch re-encryption |
| `PAYSTACK_SECRET_KEY` | Paystack API auth (`sk_test_*`) & `x-paystack-signature` verification | `HMAC-SHA512` over raw request body | Timing-safe compare (`hmac.compare_digest`); **never** `sk_live_` in sandbox |
| `WORKER_CRON_SECRET` | Internal scheduler / worker drain auth | High-entropy random bearer / HMAC secret | Timing-safe validation on `POST /api/v1/internal/worker/drain` |

### AES-256-GCM Implementation Requirements (`beneficiaries.account_number_encrypted`)
- **Explicit Algorithm:** **AES-256-GCM** only (256-bit key; not interchangeable with Fernet).
- **Nonce / IV Handling:** Fresh 96-bit (12-byte) CSPRNG nonce (`os.urandom(12)`) generated per encryption; stored as `v{version}:{base64(nonce)}:{base64(ciphertext)}:{base64(tag)}`. Never reuse a nonce with the same key.
- **Authentication Tag & AAD (Pre-Generated UUID):** 128-bit GCM tag verified before returning plaintext; **generate `beneficiaries.id` UUID in Python prior to AES-256-GCM encryption** so Associated Authenticated Data **`AAD = f"{user_id}:{beneficiary_id}"`** is cryptographically bound on `INSERT` and ciphertext can never be transplanted across users or rows.
- **Rotation & Emergency Rotation:** Normal rotation increments `FIELD_ENCRYPTION_KEY_VERSION`, moves the prior key into `FIELD_ENCRYPTION_PREVIOUS_KEYS`, encrypts new writes with the current key, decrypts historical rows by version header, and re-encrypts via batch job. Emergency rotation immediately removes compromised key versions after emergency re-encryption from backup/audit verification and revokes affected sessions/secrets.
- **Authorized Decryption Access:** Decryption is restricted exclusively to backend service methods for owner-initiated bank/account validation (`FR-12`) or authorized post-KYC Paystack `POST /transferrecipient` sync—never exposed in list/detail/admin responses, receipts, statements, or logs.

---

## 4. KYC Consent, Data Retention, Redaction & Authorization Tiers

- **KYC Consent & Retention Policy (`FR-04`, `OD-07`, `PRD §11.1`):**
  - Explicit user consent notice and acknowledgment are captured before transmitting identity data (`BVN`/`NIN`, international `GH`/`GB`/`US` `PASSPORT`/`NATIONAL_ID` metadata in `international_fields_json`, or liveness session) to Dojah Sandbox (`STAGE_1_PROBE_GATE` `OD-06`).
  - Raw selfie images, biometric vectors, binary document blobs, and raw identity numbers are **never** retained in PostgreSQL. Only `id_number_hash` (`KYC_HASH_PEPPER`), `id_number_masked` (`***8901`), metadata/consent/liveness pass flags, `provider_reference`, and status timestamps are stored. Financial/audit records are retained per financial traceability rules while revoked/expired identity verification artifacts are purged or anonymized when no longer required.
- **Redaction Rules & Export Sanitization:**
  - **BVN / NIN:** Never logged, never returned unmasked—only HMAC hash + `***8901`.
  - **Beneficiary Account Numbers:** Masked (`******7890`) in all user & admin list/detail/transaction/statement responses.
  - **Webhook Payloads, Audit Metadata & Logs:** PII, auth headers, JWTs, refresh cookies, passwords, raw BVN/NIN, unmasked NUBANs, and API/HMAC secrets are stripped before storing `webhook_events.payload_redacted_json` or `audit_logs.details_json` and never written to structured logs.
  - **CSV Formula Injection Neutralization:** Leading `=`, `+`, `-`, `@`, `\t`, `\r` characters in user-controlled strings are neutralized (`'` prefix) in CSV statement exports.
- **Sandbox/Live Credential Separation (`Fail-Closed Startup`):**
  - When `SANDBOX_MODE=true`, application startup validates that `PAYSTACK_SECRET_KEY` starts with `sk_test_` and `PAYSTACK_PUBLIC_KEY` starts with `pk_test_`, immediately aborting startup if any `sk_live_` / `pk_live_` or production credential prefix is detected.
- **Database Ledger Tenant Isolation (`ledger_entries.user_id`):** `ledger_entries.user_id` is populated via a `BEFORE INSERT` trigger from `wallets.user_id` (`NULL` for `SYSTEM` control accounts), and the `DEFERRABLE` commit trigger asserts `COUNT(DISTINCT user_id) <= 1` per `journal_id`—blocking accidental cross-user postings at the PostgreSQL boundary.
- **Projection & Ledger Tampering:** Dedicated `paysplit_owner` DDL role owns tables & `SECURITY DEFINER` (`SET search_path = pg_catalog`, `REVOKE EXECUTE FROM PUBLIC`) triggers; idempotent `CREATE ROLE paysplit_app` bootstrap DDL provisions the restricted runtime role in Neon/CI, blocking direct `UPDATE` on ledger/reversal/restoration/refund/adjustment tables and `total_reversed_kobo` / `restored_kobo` columns (no caller-settable GUC auth boundary).
- **Pre-KYC vs. KYC-Approved Gate (`FR-06`):**
  - `require_email_verified_user` permits pre-KYC configuration (`Wallets`, `Beneficiaries`, `DRAFT` rules, profile, dashboard view) without calling Paystack recipient/DVA disbursement endpoints.
  - `require_eligible_user` (`kyc_status == 'APPROVED'`) gates DVA provisioning, Paystack recipient sync, rule activation (`DRAFT -> ACTIVE`), `Run Now`, payouts, and `WALLET_TO_SALARY`.
- **Admin Tiered Authorization & Step-Up Authentication (`FR-29`–`FR-33`):**
  - `STANDARD_ADMIN`: read-only inspection of platform overview KPIs, users, masked beneficiaries/destinations, salary transactions, split executions, conflicts list, outbox status, email-job replay, and `audit_logs`.
  - `FINANCE_ADMIN`: required for `POST /admin/test-payin`, `POST /reconciliation/run`, financial/webhook `outbox_jobs` replay, and `POST /reconciliation/conflicts/{id}/resolve` (**with mandatory step-up password re-confirmation** and `audit_logs` entry).

---

## 5. Enforcement Classification & Verification Matrix *(Architecture Approved — Ready for Day 1–6 Test Execution)*

| Security Domain | Enforcement Layer | Approved Mechanism / Verification Target |
| :--- | :--- | :--- |
| **Resource Ownership & IDOR** | **Database + Application** | DB composite ownership FKs (`(target_id, user_id)`) + backend `user_id == current_user.id` scoping returning `403`/`404` |
| **User / Admin Role & Tier Integrity** | **Database + Application** | DB `CHECK` on `users(role, admin_tier)` + strict portal `aud`/`role` separation + `password_reset_tokens.portal_scope` + DB-fresh `admin_tier` check + step-up password on conflict resolution & `/auth/close-account` |
| **Session Expiry, Refresh Reuse & Password Reset** | **Application + Database** | `HS256`-only 15m JWT + `refresh_sessions` `family_id` revocation on reuse or password change/reset + `portal_scope` enforcement |
| **CSRF, CORS, Rate Limiting & Headers** | **Application** | Same-origin `vercel.json` `/api/v1/:path*` proxy (`SameSite=Strict`) + double-submit `X-CSRF-Token` + `Origin` check + exact `FRONTEND_ORIGIN` allowlist + `429` burst limits + CSP/HSTS/nosniff |
| **Webhook Forgery & Worker Cron Auth** | **Application + Database** | Timing-safe `x-paystack-signature` (`HMAC-SHA512`) + `webhook_events UNIQUE` deduplication; timing-safe `WORKER_CRON_SECRET` on `/internal/worker/drain` |
| **Beneficiary Encryption & Pepper Separation** | **Application** | Python pre-generated `beneficiaries.id` UUID + **AES-256-GCM** (`96-bit` nonce, `128-bit` tag, `user_id:beneficiary_id` AAD, key versioning) + separate `KYC_HASH_PEPPER` and `BENEFICIARY_HASH_PEPPER` |
| **Projection & Ledger Tampering + Tenant Isolation** | **Database (Requires Live PG Role & Trigger Tests)** | `paysplit_owner` DDL ownership + idempotent `CREATE ROLE paysplit_app` bootstrap DDL + `SECURITY DEFINER` (`SET search_path = pg_catalog`, `REVOKE EXECUTE FROM PUBLIC`) triggers + `ledger_entries.user_id` `BEFORE INSERT` trigger & `COUNT(DISTINCT user_id) <= 1` `DEFERRABLE` check; `paysplit_app` lacks `UPDATE` on immutable tables and derived projection columns |
| **Secrets Hygiene & Fail-Closed Sandbox** | **Operational + Startup Guard** | Platform env vars only (never Git), startup abort on `sk_live_`/`pk_live_`, redaction filters, `pip-audit`/`npm audit`, key rotation runbook |
