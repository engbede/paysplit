# Provider Integration Plan — PaySplit (Sandbox Only)

> **Verification Policy:** Capabilities, fees, and free-tier limits below reflect verified provider documentation. No API credentials, sandbox responses, or successful integration runs have been fabricated.

---

## 1. Provider Matrix

| Capability | Primary Provider | Fallback Provider | Sandbox Mode |
| :--- | :--- | :--- | :--- |
| **Authentication & Password Reset** | FastAPI Native (Argon2id + JWT + hashed tokens) | — | Local / DB-backed |
| **Transactional Email & Alerts** | **Brevo** | **Resend** | Yes |
| **Nigerian KYC (BVN/NIN) & Liveness** | **Dojah Sandbox** | **Youverify** / **Prembly** | Yes |
| **Virtual Salary Collection (DVA)** | **Paystack Test Mode** | **Monnify Sandbox** | Yes |
| **Bank List & Account Lookup** | **Paystack Test Mode** (`/bank`, `/bank/resolve`) | **Monnify Sandbox** | Yes |
| **Beneficiary Bank Transfers** | **Paystack Transfers API (Test Mode)** | **Monnify Sandbox** | Yes |

---

## 2. Verified Capabilities, Credentials & Constraints

### 2.1 Paystack (Test Mode) — DVA, Bank Lookup, Transfers & Admin Test-Pay-In
- **DVA (`preferred_bank: "test-bank"`):**
  - Requires customer `email`, `first_name`, `last_name`, `phone`.
  - Paystack Test Mode (`sk_test_...`) provides simulated incoming transfers via the Paystack Demo Bank App / test utilities, triggering `charge.success` webhooks (`x-paystack-signature` HMAC-SHA512).
- **Bank List & Account Name Lookup:**
  - `GET /bank?country=nigeria` and `GET /bank/resolve?account_number=...&bank_code=...` for beneficiary validation before saving.
- **Outbound Transfers:**
  - `POST /transferrecipient`, `POST /transfer` (with unique `reference`), `POST /transfer/finalize_transfer` (when status is `otp` in test mode), `GET /transfer/verify/{reference}` (reconciliation), and webhooks `transfer.success`, `transfer.failed`, `transfer.reversed`.
- **Admin Test-Pay-In Confirmation Rule:**
  - Even in Admin test-pay-in flows for verified users with provisioned DVAs, PaySplit **must not** mark the pay-in as `CONFIRMED` until authoritative provider confirmation (Paystack webhook or `GET /transaction/verify/{reference}`) succeeds.
- **Wallet-to-Salary Movement Constraint:**
  - Moving funds from an internal Wallet back to `SALARY_CLEARING` is **disabled by default** (`WALLET_TO_SALARY_MOVEMENT_ENABLED=false`) and enabled only if provider and operating-model support is confirmed.
- **Fees & Starter Business Constraint (Verified):**
  - Test Mode = `₦0`.
  - Live Nigeria fees: DVA collection `1%` capped at `₦300`; Transfers `₦10` (`<= ₦5,000`), `₦25` (`₦5,001–₦50,000`), `₦50` (`> ₦50,000`) + `₦50` stamp duty (`>= ₦10,000`). Live DVA scaling/payouts require Registered Business verification; Test Mode supports full end-to-end simulation.

### 2.2 Dojah Sandbox — Nigerian BVN/NIN & Liveness (with International Extensibility)
- **Sandbox (`https://sandbox.dojah.io`):** Free sandbox with `DOJAH_APP_ID` and `DOJAH_PRIVATE_KEY`; supports Nigerian BVN/NIN lookups and facial selfie-to-ID liveness matching.
- **International Fields:** `kyc_verifications` supports `country_code`, extensible `id_type` (`BVN | NIN | PASSPORT | NATIONAL_ID`), and `international_fields_json` for supported countries/documents, while Nigerian BVN/NIN + liveness remains the verified sandbox primary path.
- **Live Pricing Reference:** Pay-as-you-go starts around `$0.04–$0.06` per API call.

### 2.3 Transactional Email — Brevo / Resend
- **Brevo:** `300 emails/day` free (`$0/mo`, Brevo branding). Sandbox header `"X-Sib-Sandbox": "drop"` returns `201 Success` with mock `messageId` without sending live mail.
- **Resend:** `3,000 emails/month`, `100 emails/day` free. Built-in sandbox addresses (`delivered@resend.dev`, `bounced@resend.dev`, `complained@resend.dev`, `suppressed@resend.dev`). Sending to arbitrary external addresses requires DNS domain verification.

### 2.4 Free-Tier Deployment Limits
- **Vercel Hobby (Frontend):** `$0/mo`, non-commercial use, `100 GB`/mo transfer.
- **Render Free Web Service (Backend):** `$0/mo`, `512 MB` RAM, spins down after `15 min` inactivity.
- **Neon Free Postgres (Database):** `$0/mo`, `1 GB` storage/project, `100 CU-hours`/mo, persistent (avoids Render Postgres's 30-day expiry).

---

## 3. Adapter Interfaces & Honesty Policy

All external calls go through typed Python `Protocol` interfaces (`KYCProvider`, `VirtualAccountProvider`, `BankDirectoryProvider`, `TransferProvider`, `EmailProvider`).
- Unit tests run against deterministic in-memory test doubles.
- Integration verification runs against real sandbox endpoints (`Paystack sk_test_`, `Dojah sandbox`, `Brevo/Resend sandbox`). Test doubles are never reported as proof of live provider integration.
