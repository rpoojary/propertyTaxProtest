"""export_static --keep-from: a county not built this time keeps its last export."""
import json

from pipeline import export_static


def _cfg(name):
    return {"name": name, "cad_name": name + " CAD", "cad_abbrev": "X", "cad_address": "",
            "protest_url": "", "tax_year": 2026, "db": "/nonexistent/" + name + ".db"}


def test_keep_from_carries_over_unbuilt_counties(tmp_path, monkeypatch):
    monkeypatch.setattr(export_static, "load_counties",
                        lambda: {"dallas": _cfg("Dallas"), "tarrant": _cfg("Tarrant")})
    prev, out = tmp_path / "prev", tmp_path / "out"
    (prev / "tarrant" / "areas").mkdir(parents=True)
    (prev / "tarrant" / "meta.json").write_text("{}")
    (prev / "tarrant" / "areas" / "76001.json").write_text("[]")
    (out / "tarrant").mkdir(parents=True)
    (out / "tarrant" / "stale.json").write_text("{}")

    export_static.main(["--out", str(out), "--keep-from", str(prev)])

    assert (out / "tarrant" / "areas" / "76001.json").exists()
    assert not (out / "tarrant" / "stale.json").exists()
    listing = json.loads((out / "counties.json").read_text())
    assert [c["id"] for c in listing] == ["tarrant"]
    assert listing[0]["name"] == "Tarrant"


def test_without_keep_from_unbuilt_counties_are_left_out(tmp_path, monkeypatch):
    monkeypatch.setattr(export_static, "load_counties", lambda: {"tarrant": _cfg("Tarrant")})
    export_static.main(["--out", str(tmp_path)])
    assert json.loads((tmp_path / "counties.json").read_text()) == []
