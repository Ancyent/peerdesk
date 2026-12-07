"""Account-wide settings (admin page "Settings"). Every member reads them —
the machines page needs the inactivity threshold to split its tabs — but only
an admin changes them."""
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from access import assert_admin
from deps import get_current_membership, get_db
from machine_lifecycle import effective_inactive_after_days
from models import Account, Membership
from schemas import AccountSettingsOut, AccountSettingsUpdate

router = APIRouter(prefix="/account-settings", tags=["account-settings"])


def _out(account: Account) -> AccountSettingsOut:
    return AccountSettingsOut(inactive_after_days=effective_inactive_after_days(account.inactive_after_days))


@router.get("", response_model=AccountSettingsOut)
async def get_account_settings(
    db: AsyncSession = Depends(get_db),
    membership: Membership = Depends(get_current_membership),
):
    return _out(await db.get(Account, membership.account_id))


@router.patch("", response_model=AccountSettingsOut)
async def update_account_settings(
    body: AccountSettingsUpdate,
    db: AsyncSession = Depends(get_db),
    membership: Membership = Depends(get_current_membership),
):
    assert_admin(membership)
    account = await db.get(Account, membership.account_id)
    account.inactive_after_days = body.inactive_after_days
    await db.commit()
    return _out(account)
