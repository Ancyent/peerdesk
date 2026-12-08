"""The installer must pick its binary from OUR manifest, not the GitHub API."""
import json
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPTS = [REPO / "web/public/install.sh", REPO / "scripts/deploy/install.sh"]

# The "never call the GitHub API" rule applies to every installer we ship,
# not just the bash ones — the PowerShell installer had a bug that let it
# fall through unmigrated to api.github.com for months (all other tests in
# this file exercise bash-specific resolver internals and stay .sh-only).
ALL_SCRIPTS = SCRIPTS + [
    REPO / "web/public/install.ps1",
    REPO / "scripts/deploy/install.ps1",
]

MANIFEST = json.dumps({
    "tag_name": "v0.4.32",
    "assets": [
        {"name": "peerdesk-agent-linux-x86_64-v0.4.32"},
        {"name": "peerdesk-agent-linux-x86_64-headless-v0.4.32"},
    ],
})

# A decoy asset name that merely *contains* the substring "headless" but is
# not the headless agent binary — e.g. a viewer/CLI package. Listed BEFORE
# the real headless agent asset, so an unanchored `grep -o '*headless*'`
# glob would pick it first.
DECOY_MANIFEST = json.dumps({
    "tag_name": "v0.4.32",
    "assets": [
        {"name": "peerdesk-viewer-linux-headless-cli-v0.4.32"},
        {"name": "peerdesk-agent-linux-x86_64-headless-v0.4.32"},
        {"name": "peerdesk-agent-linux-x86_64-v0.4.32"},
    ],
})


@pytest.mark.parametrize("script", ALL_SCRIPTS, ids=lambda p: f"{p.parent.name}/{p.name}")
def test_script_never_calls_the_github_api(script):
    assert "api.github.com" not in script.read_text(), (
        "install script must resolve assets from the PeerDesk server: the GitHub API "
        "allows 60 req/hour per IP and is unreachable from isolated machines"
    )


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
@pytest.mark.parametrize("headless,expected", [
    (1, "peerdesk-agent-linux-x86_64-headless-v0.4.32"),
    (0, "peerdesk-agent-linux-x86_64-v0.4.32"),
])
def test_picks_the_right_asset_for_the_mode(script, headless, expected, tmp_path):
    """Run the script's resolver with a stubbed curl and check its choice."""
    stub = tmp_path / "curl"
    stub.write_text(f"#!/bin/sh\ncat <<'JSON'\n{MANIFEST}\nJSON\n")
    stub.chmod(0o755)

    body = script.read_text()
    start = body.index("resolve_download_url()")
    end = body.index("\n}\n", start) + 3
    resolver = body[start:end]

    prog = f"""
PATH="{tmp_path}:$PATH"
SERVER="http://server.test"
HEADLESS={headless}
{resolver}
resolve_download_url
echo "$DOWNLOAD_URL"
"""
    out = subprocess.run(["bash", "-c", prog], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == f"http://server.test/api/releases/download/{expected}"


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_headless_glob_ignores_decoy_asset(script, tmp_path):
    """The headless resolver must be anchored to the agent's name shape, just
    like the GUI resolver already is. An unanchored `*headless*` substring
    match would happily select a non-agent asset (e.g. a viewer package)
    that happens to contain "headless" in its name and is listed first."""
    stub = tmp_path / "curl"
    stub.write_text(f"#!/bin/sh\ncat <<'JSON'\n{DECOY_MANIFEST}\nJSON\n")
    stub.chmod(0o755)

    body = script.read_text()
    start = body.index("resolve_download_url()")
    end = body.index("\n}\n", start) + 3
    resolver = body[start:end]

    prog = f"""
PATH="{tmp_path}:$PATH"
SERVER="http://server.test"
HEADLESS=1
{resolver}
resolve_download_url
echo "$DOWNLOAD_URL"
"""
    out = subprocess.run(["bash", "-c", prog], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == (
        "http://server.test/api/releases/download/"
        "peerdesk-agent-linux-x86_64-headless-v0.4.32"
    ), out.stdout


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_fails_fast_when_server_is_empty(script, tmp_path):
    """The download URL is now built from SERVER, so a missing --server must be
    a clear, immediate error — not a curl failure against 'http:///...'."""
    body = script.read_text()
    start = body.index("resolve_download_url()")
    end = body.index("\n}\n", start) + 3
    resolver = body[start:end]

    prog = f"""
SERVER=""
HEADLESS=0
{resolver}
resolve_download_url
echo "$DOWNLOAD_URL"
"""
    out = subprocess.run(["bash", "-c", prog], capture_output=True, text=True)
    assert out.returncode != 0
    assert "--server" in out.stderr
    assert out.stdout.strip() == "", "must exit before ever calling curl"


# ---------------------------------------------------------------------------
# Auto-update flags (--no-auto-update / --update-interval)
# ---------------------------------------------------------------------------
UNITS_TEXT = "units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h"
PS1_SCRIPTS = [REPO / "web/public/install.ps1", REPO / "scripts/deploy/install.ps1"]


def _without_root_check(script, tmp_path):
    """A copy of `script` that runs without root. The installer refuses to run
    unless root and CI runs as an ordinary user; every other line is as shipped."""
    body = script.read_text()
    root_check = "if [[ $EUID -ne 0 ]]; then"
    assert root_check in body, "the root check moved; update this test"
    copy = tmp_path / f"unprivileged-{script.parent.name}-{script.name}"
    copy.write_text(body.replace(root_check, "if false; then"))
    return copy


def _run_installer(script, tmp_path, *args):
    """Run the whole installer with stubbed curl; the downloaded 'agent' just
    records its arguments. Returns (result, recorded_args_text_or_None)."""
    bindir = tmp_path / "bin"
    bindir.mkdir()
    install_dir = tmp_path / "inst"
    install_dir.mkdir()
    record = tmp_path / "record.txt"
    curl = bindir / "curl"
    curl.write_text(
        "#!/bin/bash\n"
        'out=""\n'
        'while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; fi; shift; done\n'
        'if [ -n "$out" ]; then\n'
        f"  printf '#!/bin/sh\\necho \"$@\" >> {record}\\n' > \"$out\"\n"
        "else\n"
        f"  cat <<'JSON'\n{MANIFEST}\nJSON\n"
        "fi\n"
    )
    curl.chmod(0o755)
    env = {
        "PATH": f"{bindir}:/usr/bin:/bin",
        "PEERDESK_INSTALL_DIR": str(install_dir),
        "HOME": str(tmp_path),
    }
    unprivileged = _without_root_check(script, tmp_path)
    res = subprocess.run(
        ["bash", str(unprivileged), "--server=http://server.test", "--headless", *args],
        capture_output=True, text=True, env=env,
    )
    return res, (record.read_text() if record.exists() else None)


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
@pytest.mark.parametrize("bad", ["4m", "91d", "13w", "abc", "0h", "1.5h", "24", "-5m", ""])
def test_sh_rejects_bad_interval_before_download(script, bad, tmp_path):
    res, record = _run_installer(script, tmp_path, "--update-interval", bad)
    assert res.returncode != 0
    assert "units: m (minutes)" in res.stderr + res.stdout
    assert UNITS_TEXT in res.stderr + res.stdout
    assert record is None, "agent must never be installed with an invalid interval"
    assert not (tmp_path / "inst" / "peerdesk-agent").exists(), "validation must precede download"


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
@pytest.mark.parametrize("good,sent", [("5m", "5m"), ("90d", "90d"), ("12w", "12w"), (" 24H ", "24h"), ("2W", "2w")])
def test_sh_accepts_boundary_intervals(script, good, sent, tmp_path):
    res, record = _run_installer(script, tmp_path, f"--update-interval={good}")
    assert res.returncode == 0, res.stderr
    assert f"--update-interval {sent}" in record or f"--update-interval={sent}" in record


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_sh_forwards_both_flags_to_the_agent(script, tmp_path):
    res, record = _run_installer(script, tmp_path, "--update-interval", "7d", "--no-auto-update")
    assert res.returncode == 0, res.stderr
    install_line = next(l for l in record.splitlines() if "--install-service" in l)
    assert "--no-auto-update" in install_line
    assert "--update-interval" in install_line and "7d" in install_line


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_sh_forwards_nothing_when_flags_absent(script, tmp_path):
    res, record = _run_installer(script, tmp_path)
    assert res.returncode == 0, res.stderr
    install_line = next(l for l in record.splitlines() if "--install-service" in l)
    assert "--no-auto-update" not in install_line
    assert "--update-interval" not in install_line


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_sh_usage_mentions_flags_and_units(script):
    body = script.read_text()
    assert "--no-auto-update" in body and "--update-interval" in body
    assert UNITS_TEXT in body


# Signed releases publish <asset>.sig beside every agent binary, and GitHub
# controls asset order, so the signature may be listed first.
SIG_MANIFEST = json.dumps({
    "tag_name": "v0.6.8",
    "assets": [
        {"name": "peerdesk-agent-linux-x86_64-headless-v0.6.8.sig"},
        {"name": "peerdesk-agent-linux-x86_64-v0.6.8.sig"},
        {"name": "peerdesk-agent-linux-x86_64-headless-v0.6.8"},
        {"name": "peerdesk-agent-linux-x86_64-v0.6.8"},
    ],
})


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
@pytest.mark.parametrize("headless,expected", [
    (1, "peerdesk-agent-linux-x86_64-headless-v0.6.8"),
    (0, "peerdesk-agent-linux-x86_64-v0.6.8"),
])
def test_sh_never_picks_the_signature_file(script, headless, expected, tmp_path):
    stub = tmp_path / "curl"
    stub.write_text(f"#!/bin/sh\ncat <<'JSON'\n{SIG_MANIFEST}\nJSON\n")
    stub.chmod(0o755)

    body = script.read_text()
    start = body.index("resolve_download_url()")
    end = body.index("\n}\n", start) + 3
    resolver = body[start:end]

    prog = f"""
PATH="{tmp_path}:$PATH"
SERVER="http://server.test"
HEADLESS={headless}
{resolver}
resolve_download_url
echo "$DOWNLOAD_URL"
"""
    out = subprocess.run(["bash", "-c", prog], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == f"http://server.test/api/releases/download/{expected}"


@pytest.mark.parametrize("script", PS1_SCRIPTS, ids=lambda p: p.parent.name)
def test_ps1_agent_match_excludes_signature_file(script):
    body = script.read_text()
    assert '-like "peerdesk-agent-windows*.exe"' in body
    assert '-like "peerdesk-agent-windows*" }' not in body


@pytest.mark.parametrize("script", PS1_SCRIPTS, ids=lambda p: p.parent.name)
def test_ps1_has_auto_update_params_and_validates_first(script):
    body = script.read_text()
    assert "[switch]$NoAutoUpdate" in body
    assert "[string]$UpdateInterval" in body
    assert UNITS_TEXT in body
    assert "--no-auto-update" in body and "--update-interval" in body
    validate = body.index("$UpdateInterval")
    # first use after the param block must be the validation, before any network or service action
    check = body.index("^\\s*[0-9]+\\s*[mhdwMHDW]\\s*$")
    assert check < body.index("Invoke-WebRequest")
    assert check < body.index("Invoke-RestMethod")
    assert check < body.index("Stop-AgentService\n\nif (-not (Test-Path $InstallDir))")
    assert validate < check


def test_installer_copies_are_identical():
    assert (REPO / "web/public/install.sh").read_bytes() == (REPO / "scripts/deploy/install.sh").read_bytes()
    assert (REPO / "web/public/install.ps1").read_bytes() == (REPO / "scripts/deploy/install.ps1").read_bytes()


def _uninstall_env(tmp_path, agent_exit=0):
    """An installed-looking tree: agent stub (records its args), update
    leftovers, service config and log. curl must never be called."""
    bindir = tmp_path / "bin"
    bindir.mkdir()
    curl = bindir / "curl"
    curl.write_text(f"#!/bin/sh\ntouch {tmp_path / 'curl-called'}\nexit 1\n")
    curl.chmod(0o755)
    inst = tmp_path / "inst"
    inst.mkdir()
    record = tmp_path / "record.txt"
    agent = inst / "peerdesk-agent"
    agent.write_text(f'#!/bin/sh\necho "$@" >> {record}\nexit {agent_exit}\n')
    agent.chmod(0o755)
    for name in ["peerdesk-agent.old", "peerdesk-agent.new", "peerdesk-agent.bad",
                 "peerdesk-agent.update-state.json"]:
        (inst / name).write_text("x")
    home = tmp_path / "svc-home"
    (home / ".config/peerdesk").mkdir(parents=True)
    (home / ".config/peerdesk/config.json").write_text("{}")
    log = tmp_path / "agent.log"
    log.write_text("log")
    env = {
        "PATH": f"{bindir}:/usr/bin:/bin",
        "PEERDESK_INSTALL_DIR": str(inst),
        "PEERDESK_SERVICE_HOME": str(home),
        "PEERDESK_LOG_FILE": str(log),
        "HOME": str(tmp_path),
    }
    return env, inst, home, log, record


def _sh(script, env, *args):
    copy = _without_root_check(script, Path(env["HOME"]))
    return subprocess.run(["bash", str(copy), *args], capture_output=True, text=True, env=env)


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_sh_uninstall_removes_service_binary_and_leftovers_but_keeps_identity(script, tmp_path):
    env, inst, home, log, record = _uninstall_env(tmp_path)
    res = _sh(script, env, "--uninstall")
    assert res.returncode == 0, res.stderr
    assert "--uninstall-service" in record.read_text()
    assert list(inst.iterdir()) == [], "binary and every update leftover are gone"
    assert (home / ".config/peerdesk/config.json").exists(), "a reinstall keeps the same machine"
    assert log.exists()
    assert not (tmp_path / "curl-called").exists(), "uninstall downloads nothing"


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_sh_uninstall_purge_also_deletes_identity_and_log(script, tmp_path):
    env, inst, home, log, _ = _uninstall_env(tmp_path)
    res = _sh(script, env, "--uninstall", "--purge")
    assert res.returncode == 0, res.stderr
    assert list(inst.iterdir()) == []
    assert not (home / ".config/peerdesk").exists()
    assert not log.exists()


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_sh_purge_without_uninstall_is_refused(script, tmp_path):
    env, inst, home, _, record = _uninstall_env(tmp_path)
    res = _sh(script, env, "--purge", "--server=http://server.test")
    assert res.returncode != 0
    assert "--purge only applies together with --uninstall" in res.stderr
    assert (inst / "peerdesk-agent").exists() and (home / ".config/peerdesk").exists()
    assert not record.exists()


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.parent.name)
def test_sh_uninstall_stops_when_the_service_cannot_be_removed(script, tmp_path):
    env, inst, home, _, _ = _uninstall_env(tmp_path, agent_exit=1)
    res = _sh(script, env, "--uninstall", "--purge")
    assert res.returncode != 0
    assert "nothing else was removed" in res.stderr
    assert (inst / "peerdesk-agent").exists()
    assert (home / ".config/peerdesk").exists()
