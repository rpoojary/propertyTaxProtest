import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import deploy_config  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
D1 = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b"
CLIENT = "123-abc.apps.googleusercontent.com"


def test_base_config_serves_site_and_api_without_accounts():
    base = deploy_config.load_jsonc((ROOT / "wrangler.jsonc").read_text())
    assert base["main"] == "worker/index.js"
    assert base["assets"]["directory"] == "./site"
    assert base["assets"]["run_worker_first"] == ["/api/*"]
    assert "d1_databases" not in base
    assert (ROOT / base["main"]).exists()


def test_deploy_config_adds_database_and_client_id():
    base = deploy_config.load_jsonc((ROOT / "wrangler.jsonc").read_text())
    cfg = deploy_config.build(base, D1, CLIENT)
    assert cfg["d1_databases"][0]["binding"] == "DB"
    assert cfg["d1_databases"][0]["database_id"] == D1
    assert (ROOT / cfg["d1_databases"][0]["migrations_dir"] / "0001_accounts.sql").exists()
    assert cfg["vars"]["GOOGLE_CLIENT_ID"] == CLIENT
    assert cfg["assets"] == base["assets"]
    json.dumps(cfg)


@pytest.mark.parametrize("d1,client", [("not-a-uuid", CLIENT), (D1, "client-secret-abc"), (D1, "")])
def test_deploy_config_rejects_bad_values(d1, client):
    base = deploy_config.load_jsonc((ROOT / "wrangler.jsonc").read_text())
    with pytest.raises(ValueError):
        deploy_config.build(base, d1, client)
