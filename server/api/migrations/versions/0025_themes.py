"""themes: uploaded theme packages, one row per installed theme per account

Revision ID: 0025
Revises: 0024

The files themselves live on the theme volume (THEMES_DIR); the row records
where (storage_key), what was validated (checksum, the surface it was validated
against) and who installed it. At most one row per account is active, enforced
by a partial unique index.
"""
import sqlalchemy as sa
from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "themes",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("account_id", sa.String(), nullable=False),
        sa.Column("theme_key", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("version", sa.String(length=40), nullable=False),
        sa.Column("author_name", sa.String(length=80), nullable=False),
        sa.Column("schema_version", sa.Integer(), nullable=False),
        sa.Column("surface_version", sa.Integer(), nullable=False),
        sa.Column("validated_surface", sa.Integer(), nullable=False),
        sa.Column("checksum", sa.String(length=64), nullable=False),
        sa.Column("storage_key", sa.String(length=32), nullable=False),
        sa.Column("files_json", sa.Text(), nullable=False),
        sa.Column("manifest_json", sa.Text(), nullable=False),
        sa.Column("total_bytes", sa.BigInteger(), nullable=False),
        sa.Column("archive_bytes", sa.BigInteger(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_by_id", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("account_id", "theme_key", name="uq_themes_account_theme_key"),
    )
    op.create_index(op.f("ix_themes_account_id"), "themes", ["account_id"])
    op.create_index(
        "uq_themes_one_active_per_account", "themes", ["account_id"], unique=True,
        postgresql_where=sa.text("is_active"), sqlite_where=sa.text("is_active"),
    )


def downgrade() -> None:
    op.drop_index("uq_themes_one_active_per_account", table_name="themes")
    op.drop_index(op.f("ix_themes_account_id"), table_name="themes")
    op.drop_table("themes")
