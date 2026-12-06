"""Runs the account Worker's tests (tests/js/worker.test.mjs) under Node.

They need Node 22 or later, for the built-in SQLite module that stands in for D1.
"""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")


def _has_sqlite() -> bool:
    if NODE is None:
        return False
    r = subprocess.run([NODE, "--no-warnings", "-e", "require('node:sqlite')"], capture_output=True)
    return r.returncode == 0


@pytest.mark.skipif(not _has_sqlite(), reason="needs Node 22+ (node:sqlite)")
def test_worker():
    r = subprocess.run(
        [NODE, "--no-warnings", str(ROOT / "tests/js/worker.test.mjs")],
        capture_output=True, text=True, timeout=120,
    )
    assert r.returncode == 0, r.stdout + r.stderr
