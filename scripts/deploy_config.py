"""Write the deploy-time Wrangler config with sign-in turned on.

Reads wrangler.jsonc, adds the accounts D1 database and the Google client ID,
and prints JSON for `wrangler deploy -c`. Used by .github/workflows/deploy.yml
only when the GOOGLE_CLIENT_ID repository variable is set.

    python scripts/deploy_config.py --d1-id <uuid> --client-id <id> > wrangler.deploy.json
"""

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_NAME = "txprotest-accounts"


def load_jsonc(text: str) -> dict:
    # Only whole-line // comments are used in wrangler.jsonc.
    return json.loads("\n".join(line for line in text.splitlines() if not re.match(r"\s*//", line)))


def build(base: dict, d1_id: str, client_id: str) -> dict:
    if not re.fullmatch(r"[0-9a-f-]{36}", d1_id):
        raise ValueError(f"not a D1 database ID: {d1_id!r}")
    if not re.fullmatch(r"[A-Za-z0-9._-]+\.apps\.googleusercontent\.com", client_id):
        raise ValueError("GOOGLE_CLIENT_ID should end in .apps.googleusercontent.com")
    cfg = dict(base)
    cfg["d1_databases"] = [{
        "binding": "DB",
        "database_name": DB_NAME,
        "database_id": d1_id,
        "migrations_dir": "worker/migrations",
    }]
    cfg["vars"] = {**base.get("vars", {}), "GOOGLE_CLIENT_ID": client_id}
    return cfg


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--d1-id", required=True)
    ap.add_argument("--client-id", required=True)
    args = ap.parse_args(argv)
    base = load_jsonc((ROOT / "wrangler.jsonc").read_text())
    try:
        cfg = build(base, args.d1_id.strip(), args.client_id.strip())
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    json.dump(cfg, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
