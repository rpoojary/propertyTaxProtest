"""Write the FAQ structured data (schema.org FAQPage) into site/faq.html from its visible questions.

    python scripts/faq_jsonld.py          # rewrite the <script id="faqData"> block
    python scripts/faq_jsonld.py --check  # exit 1 if it is out of date (tests/test_faq.py does this)

Each <details class="faq"> gives one question (its <summary>) and one answer (the text of its
<div class="a">, without the "Source:" line), so search engines see exactly what visitors see.
"""
import json
import os
import re
import sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAQ = os.path.join(ROOT, "site", "faq.html")
BLOCK = re.compile(r'(<script type="application/ld\+json" id="faqData">)(.*?)(</script>)', re.S)


class FaqParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.items, self.cur, self.mode, self.skip = [], None, None, 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "details" and "faq" in (a.get("class") or "").split():
            self.cur = {"q": "", "a": []}
        elif self.cur is not None and tag == "summary":
            self.mode = "q"
        elif self.cur is not None and tag == "div" and a.get("class") == "a":
            self.mode = "a"
        elif self.mode == "a" and tag == "p" and a.get("class") == "src":
            self.skip += 1
        elif self.mode == "a" and tag in ("p", "li"):
            self.cur["a"].append("")

    def handle_endtag(self, tag):
        if tag == "summary" and self.mode == "q":
            self.mode = None
        elif tag == "p" and self.skip:
            self.skip -= 1
        elif tag == "details" and self.cur is not None:
            self.items.append(self.cur)
            self.cur, self.mode = None, None

    def handle_data(self, data):
        if self.cur is None or self.skip:
            return
        if self.mode == "q":
            self.cur["q"] += data
        elif self.mode == "a" and self.cur["a"]:
            self.cur["a"][-1] += data


def clean(text):
    return " ".join(text.split())


def faq_items(html):
    p = FaqParser()
    p.feed(html)
    return [(clean(i["q"]), " ".join(clean(x) for x in i["a"] if clean(x))) for i in p.items]


def jsonld(html):
    return json.dumps({
        "@context": "https://schema.org", "@type": "FAQPage",
        "mainEntity": [{"@type": "Question", "name": q,
                        "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq_items(html)],
    }, ensure_ascii=False, indent=1)


def main(argv):
    html = open(FAQ, encoding="utf-8").read()
    want = jsonld(html)
    have = BLOCK.search(html).group(2)
    if "--check" in argv:
        return 0 if have.strip() == want.strip() else 1
    html = BLOCK.sub(lambda m: m.group(1) + "\n" + want + "\n" + m.group(3), html)
    open(FAQ, "w", encoding="utf-8").write(html)
    print(f"{len(faq_items(html))} questions written")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
