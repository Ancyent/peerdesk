"""user viewer toolbar position preference

Revision ID: 0024
Revises: 0023

Nullable: NULL means the user never chose, and each viewer keeps its own
default. Nothing is backfilled.
"""
import sqlalchemy as sa
from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("toolbar_position", sa.String(length=8), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "toolbar_position")
