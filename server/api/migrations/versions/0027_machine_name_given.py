"""machines: remember that a name was chosen by a person

Revision ID: 0027
Revises: 0026

An agent registers again at every start and sends its hostname as the name, so
a name given in the dashboard or with the install token would be lost at the
next restart. Names there today stay followed by the hostname, as before.
"""
import sqlalchemy as sa
from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("machines", sa.Column("name_given", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("machines", "name_given")
