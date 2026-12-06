"""site/faq.html: structured data matches the visible questions, and every question has a source line."""
import json
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
import faq_jsonld  # noqa: E402


def test_structured_data_is_current():
    assert faq_jsonld.main(["--check"]) == 0, "run: python scripts/faq_jsonld.py"


def test_every_question_has_an_answer_and_a_source():
    html = open(faq_jsonld.FAQ, encoding="utf-8").read()
    items = faq_jsonld.faq_items(html)
    assert len(items) == 14
    assert all(q.endswith("?") and len(a) > 80 for q, a in items)
    assert html.count('class="src"') == len(items)
    data = json.loads(faq_jsonld.BLOCK.search(html).group(2))
    assert [e["name"] for e in data["mainEntity"]] == [q for q, _ in items]
    assert not re.search(r"Source:", " ".join(a for _, a in items))   # source lines stay out of the answers
