# Provider Integration Plan — PaySplit (Sandbox Only)

> **Verification Policy:** All capabilities, fees, and free-tier limits below reflect verified provider documentation researched during architecture discovery. No API credentials, sandbox responses, or successful integration tests have been fabricated.

---

## 1. Provider Selection Summary

| Capability | Primary Provider | Fallback Provider | Sandbox Available? |
| :--- | :--- | :--- | :--- |
| **Authentication & Email Verification** | FastAPI Native (Argon2id + JWT + hashed tokens) | — | N/A (local/app) |
| **Transactional Email** | **Brevo** (or **Resend**) | Resend / Brevo | Yes |
| **Nigerian KYC & Liveness** | **Dojah** | **Youverify** / **Prembly** | Yes |
| **Virtual Salary Collection Accounts (DVA)** | **Paystack** Test Mode | **Monnify** Sandbox | Yes |
| **Beneficiary Bank Transfers** | **Paystack** Transfers API (Test Mode) | **Monnify** Sandbox | Yes |

---

## 2. Verified Provider Details

### 2.1 Virtual Salary Collection Accounts & Beneficiary Bank Transfers — Paystack (Test Mode)
- **Sandbox Capabilities:**
  - Dedicated Virtual Accounts (DVA) supported in Test Mode using `sk_test_...` and `"preferred_bank": "test-bank"` in the DVA request payload (requires customer `email`, `first_name`, `last_name`, `phone`).
  - Paystack provides a **Demo Bank App / test transfer utilities** to simulate incoming customer transfers into a test DVA and trigger `charge.success` webhooks.
  - Outbound Transfers API supports `POST /transferrecipient`, `POST /transfer` (with unique `reference` for idempotency), OTP finalization (`POST /transfer/finalize_transfer` using Paystack test OTP, or OTP disabled in test dashboard settings), `GET /transfer/verify/{reference}`, and transfer webhooks (`transfer.success`, `transfer.failed`, `transfer.reversed`) signed with `x-paystack-signature` (`HMAC-SHA512`).
- **Credentials Required:**
  - Paystack account with Test Mode active -> `PAYSTACK_SECRET_KEY` (`sk_test_...`) and `PAYSTACK_PUBLIC_KEY` (`pk_test_...`).
  - Public HTTPS webhook URL (e.g., `ngrok` locally, or Render URL when deployed).
- **Fees & Restrictions (Verified):**
  - **Test Mode:** Completely free (`₦0`); no real money moves.
  - **Live Mode Reference Fees (Nigeria):** DVA collection: `1%` capped at `₦300`; Outbound transfers: `₦10` (`<= ₦5,000`), `₦25` (`₦5,001–₦50,000`), `₦50` (`> ₦50,000`) plus `₦50` stamp duty on transfers `>= ₦10,000` (excluding registered payroll merchants).
  - **Key Constraint:** In Nigeria, Paystack **Starter Businesses** (unregistered) face live restrictions on DVA scaling and Transfer API payouts until upgraded to a **Registered Business** with compliance review. **Test Mode** still permits end-to-end sandbox testing of both DVA and Transfers.
- **Fallback (Monnify Sandbox):**
  - Base URL `https://sandbox.monnify.com`, requires `apiKey`, `secretKey`, and `contractCode` via OAuth `/api/v1/auth/login`, and includes a built-in **Monnify Bank Simulator**.

### 2.2 Nigerian KYC & Liveness — Dojah (Primary) / Youverify (Fallback)
- **Sandbox Capabilities (Dojah):**
  - Supports Nigerian **BVN** and **NIN** database lookup APIs plus **facial recognition / selfie-to-ID liveness matching**.
  - Free sandbox environment (`https://sandbox.dojah.io`) with test credentials and zero charges for development.
- **Credentials Required (Dojah):**
  - Developer portal account -> `DOJAH_APP_ID` and `DOJAH_PRIVATE_KEY` (sandbox keys).
- **Fees & Restrictions:**
  - Sandbox: free for development/testing with synthetic/test data.
  - Live Pay-as-you-go: starts around `$0.04–$0.06` per API call depending on endpoint/tier.
  - **Important Constraint:** Sandbox responses validate request contracts and simulated verification states, **not** live NIMC/NIBSS uptime or regulatory KYC licensing.
- **Fallback (Youverify / Prembly):**
  - **Youverify:** Dedicated sandbox API keys with predefined synthetic test BVN/NIN strings for predictable responses.
  - **Prembly (Identitypass):** Free sandbox mode via developer dashboard for BVN/NIN + 3D liveness checks.

### 2.3 Transactional Email — Brevo (Primary) / Resend (Alternative)
- **Brevo (Verified):**
  - **Free Tier:** `300 emails/day` (`$0/month`, no credit card required; unused daily quota does not roll over; emails include Brevo branding).
  - **Sandbox Mode:** Sending `"X-Sib-Sandbox": "drop"` in the request `headers` field to `POST https://api.brevo.com/v3/smtp/email` validates payload/auth and returns `201 Success` with a mock `messageId` without dispatching real mail.
  - **Credentials Required:** `BREVO_API_KEY` (`api-key` header) + verified sender email.
- **Resend (Verified Alternative):**
  - **Free Tier:** `3,000 emails/month`, `100 emails/day`, `10 req/sec`, up to 3 verified domains.
  - **Sandbox Test Addresses:** `delivered@resend.dev`, `bounced@resend.dev`, `complained@resend.dev`, `suppressed@resend.dev` (plus `+label` variants) allow real API calls without domain reputation risk (still count toward daily/monthly quota). Sending to arbitrary real addresses requires domain DNS verification.
  - **Credentials Required:** `RESEND_API_KEY`.

### 2.4 Free-Tier Deployment Hosting (Verified Limits)
| Layer | Service | Free-Tier Limits & Caveats |
| :--- | :--- | :--- |
| **Frontend** | **Vercel (Hobby)** | `$0/mo`, non-commercial use, `100 GB` transfer/mo, auto-paused if limits exceeded |
| **Backend API** | **Render (Free Web Service)** | `$0/mo`, `512 MB` RAM, **spins down after 15 min inactivity** (cold-start delay on first request/webhook) |
| **Database** | **Neon (Free Tier)** | `$0/mo`, `1 GB` storage/project, `100 CU-hours/mo`, scales to zero after 5 min, **persistent (no 30-day expiry)** |

*Note: Render's free PostgreSQL tier expires and deletes databases after 30 days—rejected in favor of Neon.*

---

## 3. Clean Adapter Interfaces & Testing Discipline

```python
# Conceptual interface boundaries in backend/app/integrations/base.py
class KYCProvider(Protocol):
    async def verify_identity_and_liveness(self, ...) -> KYCVerificationResult: ...

class VirtualAccountProvider(Protocol):
    async def create_dedicated_account(self, ...) -> VirtualAccountResult: ...

class TransferProvider(Protocol):
    async def create_recipient(self, ...) -> RecipientResult: ...
    async def initiate_transfer(self, ...) -> TransferResult: ...
    async def verify_transfer(self, reference: str) -> TransferResult: ...

class EmailProvider(Protocol):
    async def send_email(self, ...) -> EmailSendResult: ...
```

- **Unit & CI Tests:** Use deterministic in-memory test doubles to verify domain logic (ledger balance, idempotency, out-of-order webhooks, reversals).
- **Sandbox Integration Proof:** Separate end-to-end verification tests run against live sandbox endpoints (`Paystack sk_test_`, `Dojah sandbox`, `Brevo sandbox`/`Resend test addresses`) only when real sandbox keys are configured—and test doubles will never be misrepresented as live provider proof.
