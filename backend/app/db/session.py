"""Database session and dependency providers for FastAPI."""

from __future__ import annotations

from collections.abc import AsyncIterator

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.db.base import build_async_engine, build_session_factory

_engine_cache: dict[str, tuple[AsyncEngine, async_sessionmaker[AsyncSession]]] = {}


def get_session_factory(settings: Settings | None = None) -> async_sessionmaker[AsyncSession]:
    cfg = settings or get_settings()
    url = cfg.database_url
    if url not in _engine_cache:
        engine = build_async_engine(url)
        factory = build_session_factory(engine)
        _engine_cache[url] = (engine, factory)
    return _engine_cache[url][1]


async def get_app_settings(request: Request) -> Settings:
    app_settings = getattr(request.app.state, "settings", None)
    return app_settings if isinstance(app_settings, Settings) else get_settings()


async def get_db_session(request: Request, settings: Settings = Depends(get_app_settings)) -> AsyncIterator[AsyncSession]:
    custom_factory = getattr(request.app.state, "session_factory", None)
    factory = custom_factory or get_session_factory(settings)
    async with factory() as session:
        yield session
