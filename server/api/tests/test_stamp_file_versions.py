import importlib.util
import struct
import sys
from pathlib import Path

_SPEC = importlib.util.spec_from_file_location(
    "stamp_file_versions",
    Path(__file__).resolve().parents[3] / "deploy" / "builder" / "stamp_file_versions.py",
)
_MOD = importlib.util.module_from_spec(_SPEC)
sys.modules["stamp_file_versions"] = _MOD
_SPEC.loader.exec_module(_MOD)
pe_file_version = _MOD.pe_file_version

_SIG = struct.pack("<I", 0xFEEF04BD)
_KEY = "VS_VERSION_INFO\0".encode("utf-16-le")


def _resource(ms: int, ls: int) -> bytes:
    # wLength, wValueLength, wType, then the key, padding, then the fixed info.
    return b"\x00" * 6 + _KEY + b"\x00\x00" + _SIG + struct.pack("<III", 0x00010000, ms, ls)


def test_reads_the_version_resource():
    assert pe_file_version(b"MZ" + b"\x00" * 64 + _resource(0x00000006, 0x005B0000)) == "0.6.91.0"


def test_a_stray_signature_before_the_resource_is_ignored():
    """The viewer binary carries the four signature bytes in its code long
    before its resources; taking the first match read 65263.1988.65263.1919."""
    stray = _SIG + struct.pack("<III", 0x07C4FEEF, 0xFEEF07C4, 0xFEEF077F)
    data = b"MZ" + stray + b"\x00" * 32 + _resource(0x00010000, 0x0E42003A)
    assert pe_file_version(data) == "1.0.3650.58"


def test_a_key_without_fixed_info_is_skipped():
    data = _KEY + b"\x00" * 40 + _resource(0x00000006, 0x005A0000)
    assert pe_file_version(data) == "0.6.90.0"


def test_no_version_resource_is_none():
    assert pe_file_version(b"MZ" + _SIG + b"\x00" * 64) is None
