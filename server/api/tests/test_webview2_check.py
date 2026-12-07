import importlib.util
import sys
from pathlib import Path

_SPEC = importlib.util.spec_from_file_location(
    "webview2_check",
    Path(__file__).resolve().parents[3] / "deploy" / "builder" / "webview2_check.py",
)
_MOD = importlib.util.module_from_spec(_SPEC)
sys.modules["webview2_check"] = _MOD
_SPEC.loader.exec_module(_MOD)
parse = _MOD.parse
differences = _MOD.differences

GUID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

# Shaped exactly like `msiinfo export`: a column-name row, a column-type row, a
# table-name row, then data. Transcribed from the real CI-built MSI, so the
# fixture cannot quietly drift into agreeing with a wrong parser.
#
# That claim was once false, which is worth recording because of how it failed.
# The CustomAction Target below was originally trimmed to match what our own
# build emitted -- it was missing the reference's TLS 1.2 clause entirely (407
# bytes of reference against 312 of ours) -- and because `differences()` only
# inspects a handful of substrings of Target, the gate could not see the gap.
# The fixture and the checker agreed with each other rather than with the
# artifact, and this file's happy-path test passed throughout.
#
# So: these rows are machine-extracted, not retyped. To re-verify or refresh
# them against a shipped reference MSI, run
#
#   msiinfo export peerdesk-viewer-windows-<version>-x64.msi CustomAction
#
# in the builder image (msiinfo is not on the host) and copy the row verbatim,
# doubling backslashes for the Python literal and changing nothing else. A
# difference between that output and this fixture is a finding, not a nuisance
# to be edited away -- and if a difference is deliberately not carried across
# into our installers, say so here with the reason.
REGLOCATOR = f"""Signature_\tRoot\tKey\tName\tType
s72\ti2\ts255\tS255\tI2
RegLocator\tSignature_
Webview2VersionSystemx64\t2\tSOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{GUID}\tpv\t18
Webview2VersionSystemx86\t2\tSOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{GUID}\tpv\t18
Webview2VersionUser\t1\tSOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{GUID}\tpv\t18
"""

APPSEARCH = """Property\tSignature_
s72\ts72
AppSearch\tProperty\tSignature_
INSTALLED_WEBVIEW2_VERSION\tWebview2VersionSystemx64
INSTALLED_WEBVIEW2_VERSION\tWebview2VersionSystemx86
INSTALLED_WEBVIEW2_VERSION\tWebview2VersionUser
"""

CUSTOMACTION = """Action\tType\tSource\tTarget\tExtendedType
s72\ti2\tS72\tS255\tI4
CustomAction\tAction
DownloadAndInvokeBootstrapper\t1058\tINSTALLDIR\tpowershell.exe -NoProfile -windowstyle hidden try [\\{] [\\[]Net.ServicePointManager[\\]]::SecurityProtocol = [\\[]Net.SecurityProtocolType[\\]]::Tls12 [\\}] catch [\\{][\\}]; Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile "$env:TEMP\\MicrosoftEdgeWebview2Setup.exe" ; Start-Process -FilePath "$env:TEMP\\MicrosoftEdgeWebview2Setup.exe" -ArgumentList ('/silent', '/install') -Wait\t
"""

# The bracket/brace escaping above is not noise and must not be "cleaned up":
# CustomAction.Target is a Formatted column, so a literal "[" is written
# "[\\[]" and a literal "{" is written "[\\{]". Unescaped, MSI would read
# "[Net.ServicePointManager]" as a property reference and substitute it away.

# RemoveExistingProducts sits at 1501 here because that is where the reference
# puts it: after InstallInitialize (1500), i.e. inside the install
# transaction, so that a failure at 6599 rolls back the removal of the
# previous version rather than leaving the machine with neither.
SEQUENCE = """Action\tCondition\tSequence
s72\tS255\tI2
InstallExecuteSequence\tAction
AppSearch\t\t50
InstallInitialize\t\t1500
RemoveExistingProducts\t\t1501
DownloadAndInvokeBootstrapper\tNOT(REMOVE OR INSTALLED_WEBVIEW2_VERSION)\t6599
InstallFinalize\t\t6600
"""


def _dumps(**overrides):
    d = {
        "RegLocator": REGLOCATOR,
        "AppSearch": APPSEARCH,
        "CustomAction": CUSTOMACTION,
        "InstallExecuteSequence": SEQUENCE,
    }
    d.update(overrides)
    return d


def test_the_official_installer_has_no_differences():
    assert differences(parse(_dumps())) == []


def test_a_missing_registry_search_is_reported():
    trimmed = "\n".join(
        line for line in REGLOCATOR.splitlines() if "Webview2VersionUser" not in line
    ) + "\n"
    diffs = differences(parse(_dumps(RegLocator=trimmed)))
    assert diffs != []
    # Name the search that went missing. The old form of this assertion also
    # accepted `"1" in d`, which almost any message satisfies -- "type 18"
    # alone contains a "1" -- so it passed on diffs about something else
    # entirely. The per-user view is the one dropped here, so HKCU is what the
    # report has to mention.
    assert any("HKCU" in d for d in diffs), diffs
    assert not any("HKLM" in d for d in diffs), diffs


def test_the_64_bit_locator_flag_is_checked():
    """Type 2 is raw; 18 is raw plus the 64-bit flag. Dropping the flag leaves
    XML that reads correctly and a search that looks at the wrong registry
    view. This is the single most likely mistake, so it must be caught."""
    wrong = REGLOCATOR.replace("\tpv\t18", "\tpv\t2")
    diffs = differences(parse(_dumps(RegLocator=wrong)))
    assert any("18" in d for d in diffs), diffs


def test_a_wrong_guid_is_reported():
    wrong = REGLOCATOR.replace(GUID, "{00000000-0000-0000-0000-000000000000}")
    assert differences(parse(_dumps(RegLocator=wrong))) != []


def test_a_search_filling_the_wrong_property_is_reported():
    wrong = APPSEARCH.replace("INSTALLED_WEBVIEW2_VERSION", "SOMETHING_ELSE")
    diffs = differences(parse(_dumps(AppSearch=wrong)))
    assert any("INSTALLED_WEBVIEW2_VERSION" in d for d in diffs), diffs


def test_a_changed_download_url_is_reported():
    wrong = CUSTOMACTION.replace("LinkId=2124703", "LinkId=9999999")
    assert differences(parse(_dumps(CustomAction=wrong))) != []


def test_dropping_silent_install_is_reported():
    """Without /silent the runtime installer shows UI during an unattended
    install, which is how a silent deployment hangs on an invisible dialog."""
    wrong = CUSTOMACTION.replace("('/silent', '/install')", "('/install')")
    assert differences(parse(_dumps(CustomAction=wrong))) != []


def test_an_action_that_ignores_its_return_code_is_reported():
    """Type 1058 is 34 (an EXE whose working directory comes from a Directory:
    msidbCustomActionTypeExe 2 | msidbCustomActionTypeDirectory 32) plus 1024
    (msidbCustomActionTypeInScript, i.e. deferred). It sets neither the
    ignore-return bit (64) nor the async bit (128). Setting either means a
    failed bootstrapper leaves an installed application that cannot start,
    which is worse than a failed install.

    Note 1058 does *not* set 2048 (msidbCustomActionTypeNoImpersonate): the
    reference action runs impersonated. Ours is 3122 (50 | 1024 | 2048) and so
    runs as LocalSystem -- a deliberate, documented divergence, not an
    accident. See the CustomAction in
    deploy/builder/installers/peerdesk-viewer.wxs."""
    wrong = CUSTOMACTION.replace("\t1058\t", "\t1122\t")  # 1058 + 64
    diffs = differences(parse(_dumps(CustomAction=wrong)))
    assert diffs != [], "an action that ignores its return code must be reported"
    assert any("64" in d for d in diffs), diffs


def test_an_immediate_action_is_reported():
    """Dropping Execute="deferred" clears bit 1024, turning 3122 into 2098 --
    whose ignore-return (64) and async (128) bits are both still clear, so
    every other Type assertion here still passes. An immediate action at 6599
    runs unelevated and cannot install a machine-wide runtime."""
    wrong = CUSTOMACTION.replace("\t1058\t", "\t2098\t")
    diffs = differences(parse(_dumps(CustomAction=wrong)))
    assert any("1024" in d for d in diffs), diffs


def test_our_own_action_type_is_accepted():
    """3122 = 50 | 1024 | 2048 is what wixl emits for the Property-sourced
    form, and it must not be reported: it differs from the reference's 1058 in
    the source form (Directory is not buildable with wixl) and in
    impersonation (deliberate for a perMachine install)."""
    ours = CUSTOMACTION.replace("\t1058\t", "\t3122\t")
    assert differences(parse(_dumps(CustomAction=ours))) == []


def test_the_reference_target_carries_the_tls_clause():
    """A tripwire on the fixture itself, not on the parser. The clause was
    once absent from this fixture, from both installer definitions, and from
    the checker's expectations simultaneously -- which is precisely why
    nothing failed. 407 is the reference Target's length in bytes; ours was
    312 without it."""
    target = CUSTOMACTION.splitlines()[3].split("\t")[3]
    assert len(target) == 407, len(target)
    assert "::SecurityProtocol" in target
    assert "::Tls12" in target


def test_a_target_without_the_tls_clause_is_reported():
    """A host whose PowerShell defaults to TLS 1.0 cannot fetch the
    bootstrapper over HTTPS at all, and Return="check" makes that a failed
    install rather than a degraded one."""
    wrong = CUSTOMACTION.replace(
        "try [\\{] [\\[]Net.ServicePointManager[\\]]::SecurityProtocol = "
        "[\\[]Net.SecurityProtocolType[\\]]::Tls12 [\\}] catch [\\{][\\}]; ",
        "",
    )
    assert "SecurityProtocol" not in wrong, "the fixture edit did not apply"
    diffs = differences(parse(_dumps(CustomAction=wrong)))
    assert any("TLS 1.2" in d for d in diffs), diffs


def test_an_unsequenced_appsearch_action_is_reported():
    """The AppSearch *table* only says which property a search fills. The
    AppSearch *standard action* is what runs the searches. Without it
    INSTALLED_WEBVIEW2_VERSION is never set, so the condition is always true
    and the bootstrapper runs on every install -- including on machines that
    already have the runtime, and failing outright on offline ones."""
    wrong = "\n".join(
        line for line in SEQUENCE.splitlines() if not line.startswith("AppSearch\t")
    ) + "\n"
    diffs = differences(parse(_dumps(InstallExecuteSequence=wrong)))
    assert any("AppSearch" in d for d in diffs), diffs


def test_a_weakened_condition_is_reported():
    """Losing REMOVE means the bootstrapper runs during uninstall."""
    wrong = SEQUENCE.replace(
        "NOT(REMOVE OR INSTALLED_WEBVIEW2_VERSION)", "NOT INSTALLED_WEBVIEW2_VERSION"
    )
    assert differences(parse(_dumps(InstallExecuteSequence=wrong))) != []


def test_an_msi_with_no_webview2_machinery_at_all_is_reported():
    """The state of our installer before this work: tables present, none of
    them carrying a WebView2 row."""
    empty = {k: v.splitlines()[0] + "\n" for k, v in _dumps().items()}
    diffs = differences(parse(empty))
    assert len(diffs) >= 3, diffs


def test_an_action_outside_the_install_transaction_is_reported():
    """`wixl` mis-resolves Before="InstallFinalize" to a nondeterministic
    sequence number that can land outside the install transaction, e.g. 1402
    (RemoveExistingProducts+1). A deferred, non-impersonated action scheduled
    there cannot write its script record; Windows Installer fails it with
    error 2762, and because Return="check" is set that aborts and rolls back
    the whole install. A row merely existing with the right condition is not
    enough -- its Sequence number must fall strictly between
    InstallInitialize and InstallFinalize."""
    wrong = SEQUENCE.replace("\t6599\n", "\t1402\n")
    diffs = differences(parse(_dumps(InstallExecuteSequence=wrong)))
    assert diffs != [], "an action scheduled outside the install transaction must be reported"


def test_a_missing_table_does_not_crash():
    """wixl omits a table entirely when nothing populates it, so absence is the
    normal shape of 'not implemented', not an error condition."""
    diffs = differences(parse({"RegLocator": REGLOCATOR}))
    assert diffs != []


def test_remove_existing_products_outside_the_transaction_is_reported():
    """wixl's default for RemoveExistingProducts under MajorUpgrade is 1401,
    before InstallInitialize (1500). Nothing else this module checks changes
    when it lands there, while a failed WebView2 step on an upgrade then leaves
    the machine with neither version."""
    wrong = SEQUENCE.replace("RemoveExistingProducts\t\t1501", "RemoveExistingProducts\t\t1401")
    assert wrong != SEQUENCE, "the fixture edit did not apply"
    diffs = differences(parse(_dumps(InstallExecuteSequence=wrong)))
    assert any("RemoveExistingProducts" in d and "1401" in d for d in diffs), diffs


def test_an_unsequenced_remove_existing_products_is_reported():
    """Without MajorUpgrade, wixl adds no RemoveExistingProducts row of its
    own, so deleting the override from our .wxs removes the action entirely:
    every upgrade would then install beside the previous version."""
    wrong = "\n".join(
        line for line in SEQUENCE.splitlines()
        if not line.startswith("RemoveExistingProducts\t")
    ) + "\n"
    diffs = differences(parse(_dumps(InstallExecuteSequence=wrong)))
    assert any("RemoveExistingProducts is not sequenced" in d for d in diffs), diffs


# Machine-extracted from an MSI built from deploy/builder/installers/
# peerdesk-viewer.wxs with `wixl -D Version=0.6.90` (msiinfo export; its CRLF
# line endings dropped). Not a reference installer's: the official one allows
# downgrades and ours refuses them, so upgrade_differences states its rules
# rather than comparing against Tauri's output.
UPGRADE = """UpgradeCode\tVersionMin\tVersionMax\tLanguage\tAttributes\tRemove\tActionProperty
s38\tS20\tS20\tS255\ti4\tS255\ts72
Upgrade\tUpgradeCode\tVersionMin\tVersionMax\tLanguage\tAttributes
{6F1B3C4E-9A2D-4D5E-8B7A-1C2D3E4F5A6B}\t0.6.90\t\t\t2\t\tWIX_DOWNGRADE_DETECTED
{6F1B3C4E-9A2D-4D5E-8B7A-1C2D3E4F5A6B}\t0.0.0\t\t\t256\t\tWIX_UPGRADE_DETECTED
"""

LAUNCHCONDITION = """Condition\tDescription
s255\tl255
LaunchCondition\tCondition
NOT WIX_DOWNGRADE_DETECTED\tA newer version of PeerDesk is already installed.
"""

PROPERTY = """Property\tValue
s72\tl0
Property\tProperty
ProductCode\t{E971BCCC-C736-4B03-A736-81EA2C316EE2}
ProductVersion\t0.6.90
UpgradeCode\t{6f1b3c4e-9a2d-4d5e-8b7a-1c2d3e4f5a6b}
"""

upgrade_differences = _MOD.upgrade_differences

_OUR_UPGRADE_ROW = "{6F1B3C4E-9A2D-4D5E-8B7A-1C2D3E4F5A6B}\t0.0.0\t\t\t256\t\tWIX_UPGRADE_DETECTED"


def _upgrade_dumps(**overrides):
    d = {"Upgrade": UPGRADE, "LaunchCondition": LAUNCHCONDITION, "Property": PROPERTY}
    d.update(overrides)
    return d


def test_our_upgrade_rows_have_no_differences():
    assert upgrade_differences(parse(_upgrade_dumps())) == []


def test_what_wixl_made_of_allow_same_version_upgrades_is_reported():
    """MajorUpgrade with AllowSameVersionUpgrades="yes", as wixl 0.101 actually
    emits it: VersionMax is our own version and exclusive (Attributes 1, no
    512 bit). Product/@Id is "*", so a second build of the same version is not
    detected and installs beside the first."""
    wixl_major_upgrade = UPGRADE.replace(
        _OUR_UPGRADE_ROW,
        "{6F1B3C4E-9A2D-4D5E-8B7A-1C2D3E4F5A6B}\t\t0.6.90\t\t1\t\tWIX_UPGRADE_DETECTED",
    )
    assert wixl_major_upgrade != UPGRADE, "the fixture edit did not apply"
    diffs = upgrade_differences(parse(_upgrade_dumps(Upgrade=wixl_major_upgrade)))
    assert len(diffs) == 1, diffs
    assert "same version" in diffs[0], diffs


def test_an_inclusive_maximum_also_counts_as_a_same_version_upgrade():
    """What WiX proper emits for AllowSameVersionUpgrades (the 512 bit set).
    wixl cannot build it today, but it is correct, so it must pass."""
    inclusive = UPGRADE.replace(
        _OUR_UPGRADE_ROW,
        "{6F1B3C4E-9A2D-4D5E-8B7A-1C2D3E4F5A6B}\t\t0.6.90\t\t513\t\tWIX_UPGRADE_DETECTED",
    )
    assert inclusive != UPGRADE, "the fixture edit did not apply"
    assert upgrade_differences(parse(_upgrade_dumps(Upgrade=inclusive))) == []


def test_a_missing_upgrade_row_is_reported():
    """A UpgradeVersion without Minimum makes wixl print CRITICAL, exit 0 and
    drop the row: the build succeeds and every upgrade installs side by side."""
    dropped = "\n".join(
        line for line in UPGRADE.splitlines() if "WIX_UPGRADE_DETECTED" not in line
    ) + "\n"
    diffs = upgrade_differences(parse(_upgrade_dumps(Upgrade=dropped)))
    assert any("older" in d for d in diffs), diffs
    assert any("same version" in d for d in diffs), diffs


def test_rows_on_another_upgrade_code_do_not_count():
    other = UPGRADE.replace("{6F1B3C4E-9A2D-4D5E", "{00000000-9A2D-4D5E")
    diffs = upgrade_differences(parse(_upgrade_dumps(Upgrade=other)))
    assert len(diffs) == 3, diffs


def test_a_missing_downgrade_guard_is_reported():
    """Our removal row has no upper bound, so the LaunchCondition is all that
    stops an older MSI from removing a newer install."""
    empty = LAUNCHCONDITION.splitlines()[0] + "\n"
    diffs = upgrade_differences(parse(_upgrade_dumps(LaunchCondition=empty)))
    assert any("newer version" in d for d in diffs), diffs


def test_a_downgrade_row_that_also_matches_our_own_version_is_reported():
    """With its minimum inclusive (256), reinstalling the same version would
    be refused as a downgrade instead of replacing the installed copy."""
    inclusive = UPGRADE.replace("\t0.6.90\t\t\t2\t", "\t0.6.90\t\t\t258\t")
    assert inclusive != UPGRADE, "the fixture edit did not apply"
    diffs = upgrade_differences(parse(_upgrade_dumps(Upgrade=inclusive)))
    assert any("newer version" in d for d in diffs), diffs


def test_missing_properties_are_reported_not_crashed_on():
    diffs = upgrade_differences(parse({"Upgrade": UPGRADE}))
    assert diffs and "ProductVersion" in diffs[0], diffs


platform_differences = _MOD.platform_differences

# `msiinfo suminfo` output for an MSI built by wixl 0.101 without and with
# `-a x64`, trimmed to the lines around Template.
SUMINFO_INTEL = """Title: Installation Database
Subject: PeerDesk
Template: Intel;1033
Version: 200 (c8)
"""
SUMINFO_X64 = SUMINFO_INTEL.replace("Template: Intel;1033", "Template: x64;1033")


def test_an_x64_package_has_no_platform_differences():
    assert platform_differences(SUMINFO_X64) == []


def test_an_intel_package_is_reported():
    """What wixl emits without `-a x64`, Package/@Platform notwithstanding.
    Windows Installer then redirects ProgramFiles64Folder to
    "Program Files (x86)", which is where the first real install landed."""
    diffs = platform_differences(SUMINFO_INTEL)
    assert len(diffs) == 1 and "Intel" in diffs[0], diffs


def test_unreadable_summary_information_is_reported():
    assert platform_differences("") != []


payload_differences = _MOD.payload_differences

# Shaped like `msiinfo export <msi> File` for a wixl 0.101 build of our .wxs
# after stamp_file_versions.py (the short-name form is exercised on the DLL).
FILE = """File\tComponent_\tFileName\tFileSize\tVersion\tLanguage\tAttributes\tSequence
s72\ts72\tl255\ti4\tS72\tS20\tI2\ti4
File\tFile
PeerDeskExe\tMainExecutable\tpeerdesk-desktop.exe\t54800224\t0.6.91.0\t\t512\t1
WebView2LoaderDll\tWebView2Loader\tWEBVIE~1.DLL|WebView2Loader.dll\t160320\t1.0.3650.58\t\t512\t2
"""


def test_a_package_carrying_the_loader_has_no_payload_differences():
    assert payload_differences(parse({"File": FILE})) == []


def test_a_package_without_the_webview2_loader_is_reported():
    """What every self-hosted MSI shipped before the first real-Windows test:
    the exe alone, which exits with 0xC0000135 (STATUS_DLL_NOT_FOUND)."""
    exe_only = "\n".join(
        line for line in FILE.splitlines() if "WebView2Loader" not in line
    ) + "\n"
    diffs = payload_differences(parse({"File": exe_only}))
    assert len(diffs) == 1 and "WebView2Loader.dll" in diffs[0], diffs


def test_an_unversioned_binary_is_reported():
    """What wixl emits before stamp_file_versions.py runs. On Windows the
    upgrade from 0.6.90 to 0.6.91 then logged "Disallowing installation of
    component ... since the same component with higher versioned keyfile
    exists", exited 0, and left no Program Files directory behind."""
    unversioned = FILE.replace("\t0.6.91.0\t", "\t\t")
    assert unversioned != FILE, "the fixture edit did not apply"
    diffs = payload_differences(parse({"File": unversioned}))
    assert len(diffs) == 1 and "peerdesk-desktop.exe" in diffs[0], diffs
