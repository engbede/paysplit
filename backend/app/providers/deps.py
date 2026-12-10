"""FastAPI dependency factories for external provider adapters."""

from __future__ import annotations

from fastapi import Depends, Request

from app.core.config import Settings
from app.db.session import get_app_settings
from app.providers.base import EmailProvider, KycProvider, PaymentProvider
from app.providers.bytid import BytidClient
from app.providers.dojah_email import DojahClient, TransactionalEmailClient
from app.providers.facia import FaciaClient
from app.providers.monnify import MonnifyClient
from app.providers.paystack import PaystackClient


async def get_payment_provider(
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> PaymentProvider:
    override = getattr(request.app.state, "payment_provider", None)
    if override is not None:
        return override
    if settings.payment_provider.strip().lower() == "monnify":
        return MonnifyClient(settings)
    return PaystackClient(settings)


async def get_kyc_provider(
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> KycProvider:
    override = getattr(request.app.state, "kyc_provider", None)
    if override is not None:
        return override
    prov = settings.kyc_provider.strip().lower()
    if prov == "bytid":
        return BytidClient(settings)
    if prov == "facia":
        return FaciaClient(settings)
    return DojahClient(settings)


async def get_email_provider(
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> EmailProvider:
    override = getattr(request.app.state, "email_provider", None)
    return override if override is not None else TransactionalEmailClient(settings)
