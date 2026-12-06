import io

import pytest

from app import letter
from tests.test_equity import home, make_db

pypdf = pytest.importorskip("pypdf")
pytest.importorskip("reportlab")

CFG = {"id": "test", "name": "Test County", "cad_name": "Test Central Appraisal District", "cad_abbrev": "TCAD",
       "cad_address": "1 Main St, Testville, TX 75000", "protest_url": "https://example.test/", "tax_year": 2026}
NO_SETS = {k: {"criteria": {}, "stats": {"count": 0}} for k in ("neighborhood", "zip", "all_similar")}


def analysis(subject_val=450000):
    from app import equity
    db = make_db([home("SUBJ", val=subject_val)] + [home(f"C{i}", dlat_mi=0.1, val=v) for i, v in
                                                  enumerate([380000, 390000, 400000, 410000, 420000])])
    s = dict(db.execute("SELECT * FROM property_summary WHERE account='SUBJ'").fetchone())
    return s, equity.analyze(db, s)


def pdf_text(content):
    pdf = letter.render_pdf(content)
    assert pdf.startswith(b"%PDF")
    return " ".join(page.extract_text() for page in pypdf.PdfReader(io.BytesIO(pdf)).pages)


def test_equity_letter():
    s, eq = analysis()
    owner = letter.clean_owner_input({"owner_name": "Pat <b>Tester</b> & Co",
                                      "conditions": ["Roof <i>leaks</i>"],
                                      "repairs": [{"desc": "Roof", "cost": "15000"}, {"desc": "x", "cost": "abc"}]})
    content = letter.build(CFG, s, eq, NO_SETS, owner)
    assert content["opinion"] == {"base": 400000, "basis": "equity", "requested": 385000, "reduction": 65000}
    text = pdf_text(content)
    for expected in ("$450,000", "$385,000", "$400,000", "§42.26(a)(3)", "Pat <b>Tester</b> & Co", "Roof <i>leaks</i>",
                     "Test Central Appraisal District", "1 Main St, Testville, TX 75000", "C0 ST", "Median adjusted"):
        assert expected in text, expected
    for fabricated in ("highest", "smallest lot", "sale price of", "sold for"):
        assert fabricated not in text


def test_no_reduction():
    s, eq = analysis(subject_val=390000)
    assert not eq["supports_reduction"]
    with pytest.raises(letter.NoReduction):
        letter.build(CFG, s, eq, NO_SETS, letter.clean_owner_input({}))


def test_fallback_to_set_medians():
    s, _ = analysis()
    stats = {"count": 4, "median": 401234, "low": 1, "high": 2}
    sets = dict(NO_SETS, zip={"criteria": {"zip": "75000"}, "stats": stats})
    content = letter.build(CFG, s, {"available": False}, sets, letter.clean_owner_input({}))
    assert content["opinion"]["basis"] == "set_medians" and content["opinion"]["requested"] == 401000
    assert "ZIP 75000" in pdf_text(content)


def test_clean_owner_input_limits():
    o = letter.clean_owner_input({"owner_name": "x" * 500, "conditions": ["a"] * 50,
                                  "repairs": [{"cost": -5}, {"cost": 1e9}, {"cost": 100}, "junk"]})
    assert len(o["name"]) == 120 and len(o["conditions"]) == 20
    assert o["repairs"] == [{"desc": "Repair", "cost": 100}]
    assert letter.clean_owner_input({})["name"] == "Property Owner"


def test_adjusted_comparison_overrides_looser_sets():
    """Appraisal at or below the adjusted median: the unadjusted sets' lower medians must not produce a letter."""
    s, eq = analysis(subject_val=395000)                       # adjusted median is 400,000
    low = {"count": 30, "median": 300000, "low": 1, "high": 2}
    sets = dict(NO_SETS, zip={"criteria": {"zip": "75000"}, "stats": low})
    with pytest.raises(letter.NoReduction):
        letter.build(CFG, s, eq, sets, letter.clean_owner_input({}))


def test_repairs_alone_can_support_a_letter():
    s, eq = analysis(subject_val=395000)
    low = {"count": 30, "median": 300000, "low": 1, "high": 2}
    sets = dict(NO_SETS, zip={"criteria": {"zip": "75000"}, "stats": low})
    owner = letter.clean_owner_input({"repairs": [{"desc": "Foundation", "cost": "20000"}]})
    content = letter.build(CFG, s, eq, sets, owner)
    assert content["opinion"] == {"base": 400000, "basis": "equity", "requested": 380000, "reduction": 15000}
    text = pdf_text(content)
    assert "Repair costs totaling $20,000" in text
    assert "Unequal appraisal" not in text                     # the grounds do not claim what the data does not show


def test_prior_year_order_adds_burden_of_proof_section():
    s, eq = analysis()
    owner = letter.clean_owner_input({"prior_order": {"by": "board", "value": "804000"}})
    text = " ".join(pdf_text(letter.build(CFG, s, eq, NO_SETS, owner)).split())
    for expected in ("Burden of proof", "In 2025, the appraised value of this property was lowered to $804,000",
                     "Appraisal Review Board following a protest hearing", "§41.43(a-3)", "clear and convincing",
                     "Filed with the Appraisal Review Board on", "Delivered to the chief appraiser on"):
        assert expected in text, expected


def test_prior_order_input_is_validated():
    assert letter.clean_owner_input({"prior_order": {"by": "agreement"}})["prior_order"] is None
    assert letter.clean_owner_input({"prior_order": "board"})["prior_order"] is None
    assert letter.clean_owner_input({"prior_order": {"by": "court", "value": "abc"}})["prior_order"] == \
        {"by": "court", "value": None}
    assert "Burden of proof" not in pdf_text(letter.build(CFG, *analysis(), NO_SETS, letter.clean_owner_input({})))
