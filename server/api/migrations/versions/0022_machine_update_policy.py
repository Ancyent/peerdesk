"""per-machine agent update policy and reported agent version

Revision ID: 0022
Revises: 0021

All three columns are nullable: NULL policy means "use the default"
(auto_update on, check every 24h), resolved at read time.
"""
from alembic import op
import sqlalchemy as sa

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("machines") as batch:
        batch.add_column(sa.Column("auto_update", sa.Boolean(), nullable=True))
        batch.add_column(sa.Column("update_check_interval", sa.String(8), nullable=True))
        batch.add_column(sa.Column("agent_version", sa.String(32), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("machines") as batch:
        batch.drop_column("agent_version")
        batch.drop_column("update_check_interval")
        batch.drop_column("auto_update")
