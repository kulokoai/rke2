"""Alembic environment. Runs ONLINE only (the appliance always has its DB up)
and connects with the admin DSN so created objects are owned by kuloko_admin,
never by the app role — that ownership split is what makes audit_log
genuinely append-only for kuloko_api."""

from logging.config import fileConfig

from alembic import context
from sqlalchemy import create_engine

from kuloko_api.config import get_settings
from kuloko_api.models import Base

# WP7: wire alembic.ini's logging config so migration runs are visible in the
# kuloko-api-migrate one-shot's logs ("Running upgrade 0002 -> 0003" etc.).
if context.config.config_file_name is not None:
    fileConfig(context.config.config_file_name)

target_metadata = Base.metadata


def run_migrations_online() -> None:
    # Sync psycopg engine; DSN built from env, never logged.
    engine = create_engine(get_settings().admin_dsn)
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()
    engine.dispose()


if context.is_offline_mode():
    raise SystemExit("Offline migrations are not supported on the appliance.")
run_migrations_online()
