"""themes: invalid flag for re-validation; branding: nullable override fields

Revision ID: 0026
Revises: 0025

Two changes that make theme packages and Branding compose:

* themes.invalid_at / themes.invalid_issues_json. When the server's theme
  surface changes, every installed theme is validated again from its retained
  source archive. A theme that no longer passes is deactivated and flagged
  here rather than served broken or deleted behind the admin's back.

* branding.brand_name and branding.accent_color become nullable. Branding is
  now an override layer over the active theme: NULL means "inherit from the
  active theme, or the built-in default". The values that were only ever the
  product default become NULL: the name 'PeerDesk', the current default
  accent '#22c5b0', and the old model default '#2563eb' (0021 already
  treated it as "never customised" and repaired it to '#22c5b0'; the model
  kept writing it for rows created since, which is the same bug again).
  With no theme active this renders exactly as the default did.
"""
import sqlalchemy as sa
from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("themes", sa.Column("invalid_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("themes", sa.Column("invalid_issues_json", sa.Text(), nullable=True))

    op.alter_column(
        "branding", "brand_name",
        existing_type=sa.String(100), nullable=True, server_default=None,
    )
    op.alter_column(
        "branding", "accent_color",
        existing_type=sa.String(7), nullable=True, server_default=None,
    )
    op.execute("UPDATE branding SET brand_name = NULL WHERE brand_name = 'PeerDesk'")
    op.execute(
        "UPDATE branding SET accent_color = NULL "
        "WHERE lower(accent_color) IN ('#22c5b0', '#2563eb')"
    )


def downgrade() -> None:
    op.execute("UPDATE branding SET brand_name = 'PeerDesk' WHERE brand_name IS NULL")
    op.execute("UPDATE branding SET accent_color = '#22c5b0' WHERE accent_color IS NULL")
    op.alter_column(
        "branding", "accent_color",
        existing_type=sa.String(7), nullable=False, server_default="#2563eb",
    )
    op.alter_column(
        "branding", "brand_name",
        existing_type=sa.String(100), nullable=False, server_default="PeerDesk",
    )
    op.drop_column("themes", "invalid_issues_json")
    op.drop_column("themes", "invalid_at")
