"""Application configuration with fail-closed sandbox credential validation."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]


class SandboxSafetyError(RuntimeError):
    """Raised when SANDBOX_MODE=true detects live provider keys or unsafe sandbox configuration."""


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(REPO_ROOT / ".env"), str(REPO_ROOT / "backend" / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # Application
    app_env: str = "development"
    app_name: str = "PaySplit"
    api_v1_prefix: str = "/api/v1"
    sandbox_mode: bool = True
    wallet_to_salary_movement_enabled: bool = True

    # Database
    database_url: str = "postgresql+asyncpg://paysplit_app:paysplit_app@localhost:5432/paysplit"
    database_owner_url: str | None = None

    # Security & Cryptographic Secrets
    jwt_secret_key: str = "dev-only-jwt-secret-change-me"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7
    kyc_hash_pepper: str = "dev-only-kyc-pepper-change-me"
    kyc_hash_key_version: int = 1
    beneficiary_hash_pepper: str = "dev-only-beneficiary-pepper-change-me"
    beneficiary_hash_key_version: int = 1
    field_encryption_key: str = ""
    field_encryption_key_version: int = 1
    field_encryption_previous_keys: str = "{}"
    frontend_origin: str = "http://localhost:5173"
    worker_cron_secret: str = "dev-only-worker-cron-secret"

    # Active Payment Provider Selection ('monnify' | 'paystack')
    payment_provider: str = "paystack"

    # Monnify
    monnify_base_url: str = "https://sandbox.monnify.com"
    monnify_api_key: str = "MK_TEST_replace_me"
    monnify_secret_key: str = "replace_me"
    monnify_contract_code: str = ""
    monnify_source_wallet_account: str = ""

    # Paystack
    paystack_secret_key: str = "sk_test_replace_me"
    paystack_public_key: str = "pk_test_replace_me"
    paystack_base_url: str = "https://api.paystack.co"
    paystack_dva_preferred_bank: str = "test-bank"

    # Active KYC Provider Selection ('bytid' | 'dojah' | 'facia')
    kyc_provider: str = "dojah"

    # Bytid KYC & Liveness
    bytid_api_key: str = "uvk_test_replace_me"
    bytid_base_url: str = "https://api.bytid.com/v1"
    bytid_webhook_secret: str = ""

    # Dojah KYC, Liveness & SMS OTP
    sms_provider: str = "dojah"
    dojah_app_id: str = ""
    dojah_private_key: str = ""
    dojah_base_url: str = "https://sandbox.dojah.io"
    dojah_sender_id: str = "PaySplit"

    # Facia KYC & Biometrics Liveness
    facia_client_id: str = ""
    facia_client_secret: str = ""
    facia_base_url: str = "https://app.facia.ai/backend/api"

    # Email
    email_provider: str = "brevo"
    email_from_address: str = "noreply@example.com"
    email_from_name: str = "PaySplit Sandbox"
    brevo_api_key: str = ""
    brevo_sandbox_drop: bool = True
    resend_api_key: str = ""

    # Monetary bounds
    max_single_salary_kobo: int = Field(default=922_337_203_685_477)

    @model_validator(mode="after")
    def _validate_sandbox_keys(self) -> "Settings":
        self.assert_sandbox_safety()
        return self

    def assert_sandbox_safety(self) -> None:
        """Fail closed at config load and app boot if SANDBOX_MODE=true encounters live keys or unsafe URLs."""
        pay_prov = (self.payment_provider or "paystack").strip().lower()
        if pay_prov not in {"monnify", "paystack"}:
            raise SandboxSafetyError(f"Unsupported PAYMENT_PROVIDER={self.payment_provider!r}; expected 'monnify' or 'paystack'.")

        kyc_prov = (self.kyc_provider or "dojah").strip().lower()
        if kyc_prov not in {"bytid", "dojah", "facia"}:
            raise SandboxSafetyError(
                f"Unsupported KYC_PROVIDER={self.kyc_provider!r}; expected 'bytid', 'dojah', or 'facia'."
            )

        if not self.sandbox_mode:
            return

        # Always reject live prefixes across any configured credentials when SANDBOX_MODE=true
        sk = (self.paystack_secret_key or "").strip()
        pk = (self.paystack_public_key or "").strip()
        for name, val in (("PAYSTACK_SECRET_KEY", sk), ("PAYSTACK_PUBLIC_KEY", pk)):
            lowered = val.lower()
            if "sk_live_" in lowered or "pk_live_" in lowered:
                raise SandboxSafetyError(
                    f"Fail-closed boot abort: SANDBOX_MODE=true detected live credential prefix in {name}."
                )

        monnify_key = (self.monnify_api_key or "").strip()
        if monnify_key.upper().startswith("MK_PROD_"):
            raise SandboxSafetyError(
                "Fail-closed boot abort: SANDBOX_MODE=true detected production prefix MK_PROD_ in MONNIFY_API_KEY."
            )

        bytid_key = (self.bytid_api_key or "").strip()
        if bytid_key.lower().startswith("uvk_live_"):
            raise SandboxSafetyError(
                "Fail-closed boot abort: SANDBOX_MODE=true detected live prefix uvk_live_ in BYTID_API_KEY."
            )

        if pay_prov == "monnify":
            monnify_url = (self.monnify_base_url or "").strip().rstrip("/").lower()
            if monnify_url != "https://sandbox.monnify.com":
                raise SandboxSafetyError(
                    "Fail-closed boot abort: SANDBOX_MODE=true requires MONNIFY_BASE_URL='https://sandbox.monnify.com'."
                )
        else:
            if not sk.startswith("sk_test_"):
                raise SandboxSafetyError(
                    "Fail-closed boot abort: SANDBOX_MODE=true requires PAYSTACK_SECRET_KEY to start with 'sk_test_'."
                )
            if not pk.startswith("pk_test_"):
                raise SandboxSafetyError(
                    "Fail-closed boot abort: SANDBOX_MODE=true requires PAYSTACK_PUBLIC_KEY to start with 'pk_test_'."
                )

    @property
    def alembic_database_url(self) -> str:
        """Return owner URL when configured, otherwise async DATABASE_URL."""
        return self.database_owner_url or self.database_url


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
