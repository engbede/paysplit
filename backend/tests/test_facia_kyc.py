"""Unit tests for Facia KYC & Biometrics Liveness provider integration."""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import SandboxSafetyError, Settings
from app.core.rate_limit import rate_limiter
from app.core.security import create_access_token
from app.db.session import get_db_session
from app.main import create_app
from app.models.identity import KycVerification, User
from app.modules.kyc import router as kyc_router
from app.providers.deps import get_kyc_provider
from app.providers.facia import FaciaClient
from tests.test_security_crypto_and_exports import _make_test_settings


def test_facia_config_and_provider_wiring() -> None:
    cfg = _make_test_settings(kyc_provider="facia")
    app = create_app(cfg)
    req = SimpleNamespace(app=app)
    import asyncio

    provider = asyncio.run(get_kyc_provider(req, cfg))
    assert isinstance(provider, FaciaClient)

    with pytest.raises(SandboxSafetyError, match="Unsupported KYC_PROVIDER"):
        Settings(
            sandbox_mode=True,
            payment_provider="paystack",
            paystack_secret_key="sk_test_ok",
            paystack_public_key="pk_test_ok",
            kyc_provider="unknown_provider",
        )


async def test_facia_sandbox_and_live_transaction_flows(monkeypatch: Any) -> None:
    # 1. Sandbox fallback when facia_client_id / facia_client_secret are empty
    sbx_cfg = _make_test_settings(kyc_provider="facia", facia_client_id="", facia_client_secret="")
    sbx_client = FaciaClient(sbx_cfg)
    sub = await sbx_client.submit_identity(
        country_code="NG",
        id_type="BVN",
        id_number="12345678901",
        first_name="Ada",
        last_name="Okafor",
    )
    assert sub["provider_reference"].startswith("facia_sbx_")
    assert sub["status"] == "IN_PROGRESS"
    assert sub["challenge_code_required"] is False
    assert sub["liveness_required"] is True
    assert sub["verified_first_name"] == "Emmanuel"
    assert sub["verified_last_name"] == "Ngbede"

    code_res = await sbx_client.verify_challenge_code(provider_reference=sub["provider_reference"], code="123456")
    assert code_res["verified"] is True

    live_res = await sbx_client.verify_liveness(
        provider_reference=sub["provider_reference"],
        session_payload={"mode": "facia_liveness_session", "liveness_confirmed": True, "session_reference": "facia-1"},
    )
    assert live_res == {"liveness_passed": True, "status": "APPROVED"}

    # 2. Live Facia API flow with mocked AsyncClient transport
    calls: list[tuple[str, dict[str, Any]]] = []

    class _MockAsyncClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "_MockAsyncClient":
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        async def post(self, url: str, json: dict[str, Any] | None = None, headers: dict[str, str] | None = None) -> httpx.Response:
            calls.append((url, {"json": json, "headers": headers}))
            req = httpx.Request("POST", url)
            if url.endswith("/transaction/get-access-token"):
                return httpx.Response(200, json={"result": {"token": "facia_bearer_123"}}, request=req)
            if url.endswith("/transaction/create-transaction"):
                return httpx.Response(200, json={"result": {"reference_id": "facia_live_ref_999"}}, request=req)
            if url.endswith("/transaction/transaction-status"):
                return httpx.Response(200, json={"result": {"status": "verified", "is_live": True}}, request=req)
            raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr("app.providers.facia.httpx.AsyncClient", _MockAsyncClient)
    live_cfg = _make_test_settings(
        kyc_provider="facia",
        facia_client_id="cid_test_123",
        facia_client_secret="csec_test_456",
        facia_base_url="https://app.facia.ai/backend/api",
    )
    live_client = FaciaClient(live_cfg)
    live_sub = await live_client.submit_identity(
        country_code="GB",
        id_type="PASSPORT",
        id_number="A12345678",
        first_name="Ada",
        last_name="Okafor",
    )
    assert live_sub["provider_reference"] == "facia_live_ref_999"

    verified_res = await live_client.verify_liveness(
        provider_reference="facia_live_ref_999",
        session_payload={"mode": "facia_liveness_session", "liveness_confirmed": True},
    )
    assert verified_res == {"liveness_passed": True, "status": "APPROVED"}
    assert [c[0] for c in calls] == [
        "https://app.facia.ai/backend/api/transaction/get-access-token",
        "https://app.facia.ai/backend/api/transaction/create-transaction",
        "https://app.facia.ai/backend/api/transaction/get-access-token",
        "https://app.facia.ai/backend/api/transaction/transaction-status",
    ]


def test_kyc_submit_records_facia_provider_for_ng_and_intl(monkeypatch: Any) -> None:
    rate_limiter.clear()
    cfg = _make_test_settings(kyc_provider="facia")
    app = create_app(cfg)
    uid = uuid.uuid4()
    fake_user = User(
        id=uid,
        first_name="Emmanuel",
        last_name="Ngbede",
        email="emmanuel.facia@example.com",
        password_hash="hashed",
        role="USER",
        email_verified=True,
        kyc_status="NOT_STARTED",
        onboarding_step="PROFILE_AND_KYC",
        is_active=True,
    )
    added_kyc_rows: list[KycVerification] = []

    class _ScalarRes:
        def __init__(self, val: Any) -> None:
            self._val = val

        def scalar_one_or_none(self) -> Any:
            return self._val

    class _FakeDb:
        def add(self, obj: Any) -> None:
            if isinstance(obj, KycVerification):
                added_kyc_rows.append(obj)

        async def execute(self, stmt: Any, *_args: Any, **_kwargs: Any) -> _ScalarRes:
            if "FROM kyc_verifications" in str(stmt):
                return _ScalarRes(None)
            return _ScalarRes(fake_user)

        async def commit(self) -> None:
            return None

    async def _override_db():
        yield _FakeDb()

    async def _noop_audit(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(kyc_router, "record_audit_log", _noop_audit)
    app.dependency_overrides[get_db_session] = _override_db

    token, _ = create_access_token(settings=cfg, user_id=uid, role="USER", audience="paysplit-web")
    client = TestClient(app)

    for payload in (
        {"country_code": "NG", "id_type": "BVN", "id_number": "12345678901", "consent_accepted": True},
        {"country_code": "GB", "id_type": "PASSPORT", "id_number": "P99887766", "consent_accepted": True},
    ):
        resp = client.post(
            "/api/v1/kyc/submit",
            headers={"Authorization": f"Bearer {token}"},
            json=payload,
        )
        assert resp.status_code == 202
        assert resp.json()["liveness_required"] is True

    assert [row.provider for row in added_kyc_rows] == ["facia", "facia"]


def test_kyc_submit_rejects_duplicate_identity_across_accounts_and_already_approved(monkeypatch: Any) -> None:
    from app.core.security import hmac_kyc_identifier

    rate_limiter.clear()
    cfg = _make_test_settings(kyc_provider="facia")
    app = create_app(cfg)

    user_a_id = uuid.uuid4()
    user_b_id = uuid.uuid4()
    users_by_id = {
        user_a_id: User(
            id=user_a_id,
            first_name="Ada",
            last_name="Okafor",
            email="user.a@example.com",
            password_hash="hashed",
            role="USER",
            email_verified=True,
            kyc_status="IN_PROGRESS",
            onboarding_step="KYC_LIVENESS",
            is_active=True,
        ),
        user_b_id: User(
            id=user_b_id,
            first_name="Bola",
            last_name="Ade",
            email="user.b@example.com",
            password_hash="hashed",
            role="USER",
            email_verified=True,
            kyc_status="NOT_STARTED",
            onboarding_step="PROFILE_AND_KYC",
            is_active=True,
        ),
    }

    shared_nin = "12345678901"
    shared_hash = hmac_kyc_identifier(settings=cfg, country_code="NG", id_type="NIN", id_number=shared_nin)
    kyc_rows: list[KycVerification] = [
        KycVerification(
            id=uuid.uuid4(),
            user_id=user_a_id,
            country_code="NG",
            provider="facia",
            id_type="NIN",
            id_number_hash=shared_hash,
            hash_key_version=1,
            id_number_masked="*******8901",
            liveness_required=True,
            liveness_passed=False,
            challenge_code_required=False,
            status="IN_PROGRESS",
            provider_reference="facia_sbx_existing",
        )
    ]

    provider_calls = 0

    class _SpyKycProvider:
        async def submit_identity(self, **_kwargs: Any) -> dict[str, Any]:
            nonlocal provider_calls
            provider_calls += 1
            return {
                "provider_reference": f"facia_sbx_{provider_calls}",
                "status": "IN_PROGRESS",
                "challenge_code_required": False,
                "liveness_required": True,
                "verified_first_name": "Ada",
                "verified_last_name": "Okafor",
            }

    app.state.kyc_provider = _SpyKycProvider()

    class _ScalarRes:
        def __init__(self, val: Any) -> None:
            self._val = val

        def scalar_one_or_none(self) -> Any:
            return self._val

    class _StatefulFakeDb:
        def add(self, obj: Any) -> None:
            if isinstance(obj, KycVerification):
                kyc_rows.append(obj)

        async def execute(self, stmt: Any, *_args: Any, **_kwargs: Any) -> _ScalarRes:
            compiled = stmt.compile()
            sql = str(compiled)
            params = compiled.params
            if "FROM kyc_verifications" in sql:
                id_hash = params["id_number_hash_1"]
                caller_uid = params["user_id_1"]
                allowed_statuses = set(params["status_1"])
                match = next(
                    (
                        r.id
                        for r in kyc_rows
                        if r.id_number_hash == id_hash
                        and r.user_id != caller_uid
                        and r.status in allowed_statuses
                    ),
                    None,
                )
                return _ScalarRes(match)
            uid_param = next(iter(params.values()))
            return _ScalarRes(users_by_id.get(uid_param))

        async def commit(self) -> None:
            return None

    async def _override_db():
        yield _StatefulFakeDb()

    async def _noop_audit(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(kyc_router, "record_audit_log", _noop_audit)
    app.dependency_overrides[get_db_session] = _override_db

    client = TestClient(app)
    token_a, _ = create_access_token(settings=cfg, user_id=user_a_id, role="USER", audience="paysplit-web")
    token_b, _ = create_access_token(settings=cfg, user_id=user_b_id, role="USER", audience="paysplit-web")

    nin_payload = {"country_code": "NG", "id_type": "NIN", "id_number": shared_nin, "consent_accepted": True}

    # 1. Second user submitting User A's NIN must fail with 409 DUPLICATE_IDENTITY before provider call
    dup_resp = client.post("/api/v1/kyc/submit", headers={"Authorization": f"Bearer {token_b}"}, json=nin_payload)
    assert dup_resp.status_code == 409
    assert dup_resp.json()["error"]["code"] == "DUPLICATE_IDENTITY"
    assert provider_calls == 0

    # 2. Original User A retrying with their own NIN while IN_PROGRESS still succeeds
    retry_resp = client.post("/api/v1/kyc/submit", headers={"Authorization": f"Bearer {token_a}"}, json=nin_payload)
    assert retry_resp.status_code == 202
    assert provider_calls == 1

    # 3. Once User A is APPROVED, further submissions return 409 Conflict without calling provider
    users_by_id[user_a_id].kyc_status = "APPROVED"
    approved_resp = client.post("/api/v1/kyc/submit", headers={"Authorization": f"Bearer {token_a}"}, json=nin_payload)
    assert approved_resp.status_code == 409
    assert approved_resp.json()["error"]["message"] == "Your account identity is already verified."
    assert provider_calls == 1


def test_submit_kyc_enforces_name_matching_and_returns_masked_name(monkeypatch: Any) -> None:
    from app.core.security import mask_person_name
    from app.providers.bytid import BytidClient
    from app.providers.dojah_email import DojahClient

    assert mask_person_name("Emeka", "Nwosu") == "E**** N****"

    rate_limiter.clear()
    cfg = _make_test_settings(kyc_provider="dojah")
    app = create_app(cfg)

    user_id = uuid.uuid4()
    user = User(
        id=user_id,
        first_name="Emeka",
        last_name="Nwosu",
        email="emeka@example.com",
        password_hash="hashed",
        role="USER",
        email_verified=True,
        kyc_status="NOT_STARTED",
        onboarding_step="PROFILE_AND_KYC",
        is_active=True,
    )

    class _NamedProvider:
        def __init__(self, first_name: str | None, last_name: str | None) -> None:
            self.first_name = first_name
            self.last_name = last_name

        async def submit_identity(self, **_kwargs: Any) -> dict[str, Any]:
            return {
                "provider_reference": "dojah_named_ref",
                "status": "IN_PROGRESS",
                "challenge_code_required": False,
                "liveness_required": True,
                "verified_first_name": self.first_name,
                "verified_last_name": self.last_name,
            }

    added_rows: list[Any] = []
    committed = 0

    class _FakeDb:
        def add(self, row: Any) -> None:
            added_rows.append(row)

        async def execute(self, stmt: Any) -> Any:
            sql_text = str(stmt)

            class _Res:
                def __init__(self, val: Any) -> None:
                    self._val = val

                def scalar_one_or_none(self) -> Any:
                    return self._val

            if "FROM kyc_verifications" in sql_text:
                return _Res(None)
            return _Res(user)

        async def commit(self) -> None:
            nonlocal committed
            committed += 1

    async def _override_db():
        yield _FakeDb()

    async def _noop_audit(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(kyc_router, "record_audit_log", _noop_audit)
    app.dependency_overrides[get_db_session] = _override_db

    client = TestClient(app)
    token, _ = create_access_token(settings=cfg, user_id=user_id, role="USER", audience="paysplit-web")
    payload = {"country_code": "NG", "id_type": "BVN", "id_number": "22234918239", "consent_accepted": True}

    # 1. Mismatched legal name rejects with 422 IDENTITY_NAME_MISMATCH and writes nothing
    app.state.kyc_provider = _NamedProvider("Tunde", "Bakare")
    mismatch_resp = client.post("/api/v1/kyc/submit", headers={"Authorization": f"Bearer {token}"}, json=payload)
    assert mismatch_resp.status_code == 422
    assert mismatch_resp.json()["error"]["code"] == "IDENTITY_NAME_MISMATCH"
    assert len(added_rows) == 0
    assert committed == 0

    # 1b. Partial match (first name matches, last name differs) must also reject with 422 IDENTITY_NAME_MISMATCH
    app.state.kyc_provider = _NamedProvider("EMEKA", "OKONKWO")
    partial_resp = client.post("/api/v1/kyc/submit", headers={"Authorization": f"Bearer {token}"}, json=payload)
    assert partial_resp.status_code == 422
    assert partial_resp.json()["error"]["code"] == "IDENTITY_NAME_MISMATCH"
    assert len(added_rows) == 0
    assert committed == 0

    # 1c. Missing/incomplete legal name for NG BVN/NIN must fail closed with 422 IDENTITY_UNVERIFIED
    app.state.kyc_provider = _NamedProvider("Emeka", None)
    unverified_resp = client.post("/api/v1/kyc/submit", headers={"Authorization": f"Bearer {token}"}, json=payload)
    assert unverified_resp.status_code == 422
    assert unverified_resp.json()["error"]["code"] == "IDENTITY_UNVERIFIED"
    assert len(added_rows) == 0
    assert committed == 0

    # 2. Full first+last match (case-insensitive) passes and returns verified_name_masked without raw BVN/NIN
    app.state.kyc_provider = _NamedProvider("EMEKA", "nwosu")
    match_resp = client.post("/api/v1/kyc/submit", headers={"Authorization": f"Bearer {token}"}, json=payload)
    assert match_resp.status_code == 202
    data = match_resp.json()
    assert data["verified_name_masked"] == "E**** N****"
    assert "22234918239" not in str(data)
    assert committed == 1

    # 3. Verify DojahClient and BytidClient propagate verified_first_name / verified_last_name
    class _MockAsyncClient:
        def __init__(self, json_body: dict[str, Any]) -> None:
            self._json = json_body

        async def __aenter__(self) -> "_MockAsyncClient":
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        async def get(self, *_args: Any, **_kwargs: Any) -> Any:
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: self._json)

        async def post(self, *_args: Any, **_kwargs: Any) -> Any:
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: self._json)

    import asyncio

    monkeypatch.setattr(
        "app.providers.dojah_email.httpx.AsyncClient",
        lambda **_kw: _MockAsyncClient({"entity": {"reference": "dj-1", "first_name": "Emeka", "last_name": "Nwosu"}}),
    )
    dj_res = asyncio.run(
        DojahClient(cfg).submit_identity(
            country_code="NG", id_type="NIN", id_number="12345678901", first_name="Emeka", last_name="Nwosu"
        )
    )
    assert dj_res["verified_first_name"] == "Emeka"
    assert dj_res["verified_last_name"] == "Nwosu"

    monkeypatch.setattr(
        "app.providers.bytid.httpx.AsyncClient",
        lambda **_kw: _MockAsyncClient({"data": {"reference": "by-1", "firstName": "Emeka", "lastName": "Nwosu"}}),
    )
    by_res = asyncio.run(
        BytidClient(cfg).submit_identity(
            country_code="NG", id_type="BVN", id_number="22234918239", first_name="Emeka", last_name="Nwosu"
        )
    )
    assert by_res["verified_first_name"] == "Emeka"
    assert by_res["verified_last_name"] == "Nwosu"


def test_nigerian_11_digit_validation_and_hybrid_facia_sandbox_flow(monkeypatch: Any) -> None:
    rate_limiter.clear()
    cfg = _make_test_settings(kyc_provider="facia")
    app = create_app(cfg)

    user1_id = uuid.uuid4()
    user2_id = uuid.uuid4()
    users = {
        user1_id: User(
            id=user1_id,
            first_name="Emmanuel",
            last_name="Ngbede",
            email="emmanuel@example.com",
            password_hash="hashed",
            role="USER",
            email_verified=True,
            kyc_status="NOT_STARTED",
            onboarding_step="PROFILE_AND_KYC",
            is_active=True,
        ),
        user2_id: User(
            id=user2_id,
            first_name="Ngozi",
            last_name="Eze",
            email="ngozi@example.com",
            password_hash="hashed",
            role="USER",
            email_verified=True,
            kyc_status="NOT_STARTED",
            onboarding_step="PROFILE_AND_KYC",
            is_active=True,
        ),
    }
    kyc_rows: list[KycVerification] = []

    class _StatefulHybridDb:
        def add(self, obj: Any) -> None:
            if isinstance(obj, KycVerification):
                kyc_rows.append(obj)

        async def execute(self, stmt: Any) -> Any:
            compiled = stmt.compile()
            params = compiled.params
            sql_text = str(stmt)

            class _Res:
                def __init__(self, val: Any) -> None:
                    self._val = val

                def scalar_one_or_none(self) -> Any:
                    return self._val

            if "FROM kyc_verifications" in sql_text:
                if "kyc_verifications.id =" in sql_text:
                    vid = params.get("id_1")
                    uid = params.get("user_id_1")
                    row = next((r for r in kyc_rows if r.id == vid and r.user_id == uid), None)
                    return _Res(row)
                if "kyc_verifications.user_id !=" in sql_text:
                    id_hash = params.get("id_number_hash_1")
                    caller_uid = params.get("user_id_1")
                    statuses = params.get("status_1") or []
                    row_id = next(
                        (
                            r.id
                            for r in kyc_rows
                            if r.id_number_hash == id_hash and r.user_id != caller_uid and r.status in statuses
                        ),
                        None,
                    )
                    return _Res(row_id)
                return _Res(None)

            uid_param = next(iter(params.values()))
            return _Res(users.get(uid_param))

        async def commit(self) -> None:
            return None

    async def _override_db():
        yield _StatefulHybridDb()

    async def _noop_audit(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(kyc_router, "record_audit_log", _noop_audit)
    app.dependency_overrides[get_db_session] = _override_db

    client = TestClient(app)
    token1, _ = create_access_token(settings=cfg, user_id=user1_id, role="USER", audience="paysplit-web")
    token2, _ = create_access_token(settings=cfg, user_id=user2_id, role="USER", audience="paysplit-web")

    # 1. Non-11-digit Nigerian NIN/BVN rejected with 422
    for bad_id in ("12345", "123456789012", "12345abc901"):
        bad_resp = client.post(
            "/api/v1/kyc/submit",
            headers={"Authorization": f"Bearer {token1}"},
            json={"country_code": "NG", "id_type": "NIN", "id_number": bad_id, "consent_accepted": True},
        )
        assert bad_resp.status_code == 422

    # 2. Unknown / unregistered NINs (00000000000, 99999999999, 55555555555, 11111111101) -> 422 IDENTITY_NOT_FOUND
    rate_limiter.clear()
    for missing_id in ("00000000000", "99999999999", "55555555555", "11111111101"):
        nf_resp = client.post(
            "/api/v1/kyc/submit",
            headers={"Authorization": f"Bearer {token1}"},
            json={"country_code": "NG", "id_type": "NIN", "id_number": missing_id, "consent_accepted": True},
        )
        assert nf_resp.status_code == 422
        assert nf_resp.json()["error"]["code"] == "IDENTITY_NOT_FOUND"

    # 2b. Mismatched owner NINs (22222222222 Chinedu Okafor, 33333333333 Amina Bello) -> 422 IDENTITY_NAME_MISMATCH
    rate_limiter.clear()
    for mismatch_id in ("22222222222", "33333333333"):
        mismatch_resp = client.post(
            "/api/v1/kyc/submit",
            headers={"Authorization": f"Bearer {token1}"},
            json={"country_code": "NG", "id_type": "NIN", "id_number": mismatch_id, "consent_accepted": True},
        )
        assert mismatch_resp.status_code == 422
        assert mismatch_resp.json()["error"]["code"] == "IDENTITY_NAME_MISMATCH"
    assert len(kyc_rows) == 0

    # 3. Valid sandbox test NIN (12345678901 -> Emmanuel Ngbede) passes and Facia liveness approves cleanly (200 APPROVED)
    rate_limiter.clear()
    valid_nin = "12345678901"
    sub_resp = client.post(
        "/api/v1/kyc/submit",
        headers={"Authorization": f"Bearer {token1}"},
        json={"country_code": "NG", "id_type": "NIN", "id_number": valid_nin, "consent_accepted": True},
    )
    assert sub_resp.status_code == 202
    sub_data = sub_resp.json()
    assert sub_data["verified_name_masked"] == "E******* N*****"

    live_resp = client.post(
        "/api/v1/kyc/liveness",
        headers={"Authorization": f"Bearer {token1}"},
        json={
            "verification_id": sub_data["verification_id"],
            "session_payload": {
                "mode": "facia_liveness_session",
                "liveness_confirmed": True,
                "session_reference": "facia-shot-1",
            },
        },
    )
    assert live_resp.status_code == 200
    assert live_resp.json()["kyc_status"] == "APPROVED"
    assert live_resp.json()["liveness_passed"] is True
    assert users[user1_id].kyc_status == "APPROVED"

    # 4. Reusing already-verified NIN on a second user account rejected with 409 DUPLICATE_IDENTITY
    dup_resp = client.post(
        "/api/v1/kyc/submit",
        headers={"Authorization": f"Bearer {token2}"},
        json={"country_code": "NG", "id_type": "NIN", "id_number": valid_nin, "consent_accepted": True},
    )
    assert dup_resp.status_code == 409
    assert dup_resp.json()["error"]["code"] == "DUPLICATE_IDENTITY"

    # 5. Hybrid registry delegation when DOJAH or BYTID keys are configured
    import asyncio

    class _MockHttpClient:
        def __init__(self, body: dict[str, Any]) -> None:
            self._body = body

        async def __aenter__(self) -> "_MockHttpClient":
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        async def get(self, *_args: Any, **_kwargs: Any) -> Any:
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: self._body)

        async def post(self, *_args: Any, **_kwargs: Any) -> Any:
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: self._body)

    monkeypatch.setattr(
        "app.providers.dojah_email.httpx.AsyncClient",
        lambda **_kw: _MockHttpClient({"entity": {"reference": "dj-hybrid", "first_name": "Other", "last_name": "Person"}}),
    )
    dojah_hybrid_cfg = _make_test_settings(
        kyc_provider="facia",
        dojah_app_id="app_live_test",
        dojah_private_key="priv_live_test",
    )
    dojah_hybrid_res = asyncio.run(
        FaciaClient(dojah_hybrid_cfg).submit_identity(
            country_code="NG",
            id_type="NIN",
            id_number="70123456789",
            first_name="Chidi",
            last_name="Okonkwo",
        )
    )
    assert dojah_hybrid_res["verified_first_name"] == "Other"
    assert dojah_hybrid_res["verified_last_name"] == "Person"
    assert dojah_hybrid_res["provider_reference"].startswith("facia_sbx_")

    monkeypatch.setattr(
        "app.providers.bytid.httpx.AsyncClient",
        lambda **_kw: _MockHttpClient({"data": {"reference": "by-hybrid", "firstName": "Chidi", "lastName": "Okonkwo"}}),
    )
    bytid_hybrid_cfg = _make_test_settings(
        kyc_provider="facia",
        bytid_api_key="uvk_test_real_registry_key",
    )
    bytid_hybrid_res = asyncio.run(
        FaciaClient(bytid_hybrid_cfg).submit_identity(
            country_code="NG",
            id_type="BVN",
            id_number="22234918239",
            first_name="Chidi",
            last_name="Okonkwo",
        )
    )
    assert bytid_hybrid_res["verified_first_name"] == "Chidi"
    assert bytid_hybrid_res["verified_last_name"] == "Okonkwo"
    assert bytid_hybrid_res["provider_reference"].startswith("facia_sbx_")
