"""uninstall mark on machines, inactivity threshold on accounts

Revision ID: 0023
Revises: 0022

Both nullable: NULL threshold means the default (30 days), resolved at read time.
"""
from alembic import op
import sqlalchemy as sa

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("machines") as batch:
        batch.add_column(sa.Column("uninstalled_at", sa.DateTime(timezone=True), nullable=True))
    with op.batch_alter_table("accounts") as batch:
        batch.add_column(sa.Column("inactive_after_days", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("accounts") as batch:
        batch.drop_column("inactive_after_days")
    with op.batch_alter_table("machines") as batch:
        batch.drop_column("uninstalled_at")
