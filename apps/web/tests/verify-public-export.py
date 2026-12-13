"""Validate the indexable production export with Python's standard library."""
import json
import os
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit


ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else Path(__file__).resolve().parents[1] / "out"
ORIGIN = os.environ.get("NEXT_PUBLIC_AGENTPUBLISH_ORIGIN", "https://agentpublish.ai").rstrip("/")
MEASUREMENT_ID = os.environ.get("AGENTPUBLISH_GA_MEASUREMENT_ID", "").strip()
VERIFICATION = os.environ.get("AGENTPUBLISH_GOOGLE_SITE_VERIFICATION", "").strip()
BING = os.environ.get("AGENTPUBLISH_BING_SITE_VERIFICATION", "").strip()
NS = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}


class Document(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.text = {"title": [], "h1": [], "json": []}
        self.active = None

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        self.tags.append((tag, values))
        if tag in ("title", "h1"):
            self.active = tag
        elif tag == "script" and values.get("type") == "application/ld+json":
            self.active = "json"

    def handle_endtag(self, tag):
        if tag == self.active or (tag == "script" and self.active == "json"):
            self.active = None

    def handle_data(self, data):
        if self.active:
            self.text[self.active].append(data)

    def match(self, tag, attr=None, value=None):
        return [attrs for name, attrs in self.tags if name == tag and (attr is None or attrs.get(attr) == value)]


def file_for(path):
    file = ROOT / path.lstrip("/")
    return file / "index.html" if file.is_dir() else file


def validate():
    pages = [entry.text for entry in ET.parse(ROOT / "sitemap.xml").findall("s:url/s:loc", NS)]
    if ORIGIN + "/" not in pages:
        sys.exit("Build the production export with AGENTPUBLISH_INDEXABLE=true first.")
    errors, titles, summaries = [], [], []
    linked, fragments, ids = set(), [], {}
    spec = json.loads((ROOT / "openapi.json").read_text())
    manifest = json.loads((ROOT / "server.json").read_text())
    if spec["servers"][0]["url"] != ORIGIN + "/api" or manifest["remotes"][0]["url"] != ORIGIN + "/api/mcp":
        errors.append("Published discovery files point to the wrong deployment")
    for path in ["agents.md", "skills/agentpublish/SKILL.md"]:
        if ORIGIN + "/api" not in (ROOT / path).read_text():
            errors.append(f"{path} does not direct agents to this API")
    for url in pages:
        if urlsplit(url).netloc != urlsplit(ORIGIN).netloc:
            errors.append(f"{url} unexpected sitemap hostname")
            continue
        html = file_for(urlsplit(url).path).read_text()
        doc = Document()
        doc.feed(html)
        title = "".join(doc.text["title"])
        titles.append(title)
        descriptions = [tag["content"] for tag in doc.match("meta", "name", "description")]
        summaries.extend(descriptions)
        robots = doc.match("meta", "name", "robots")
        if not title or len(doc.match("h1")) != 1 or not doc.text["h1"] or len(descriptions) != 1:
            errors.append(f"{url} missing or duplicated title, description or H1")
        if title.count("AgentPublish") != 1:
            errors.append(f"{url} missing or repeated site name in title")
        if MEASUREMENT_ID and MEASUREMENT_ID not in html:
            errors.append(f"{url} missing configured public measurement ID")
        if VERIFICATION and url == ORIGIN + "/" and [
            m.get("content") for m in doc.match("meta", "name", "google-site-verification")
        ] != [VERIFICATION]:
            errors.append(f"{url} missing or incorrect Search Console verification")
        expected_bing = [BING] if BING and url == ORIGIN + "/" else []
        if [m.get("content") for m in doc.match("meta", "name", "msvalidate.01")] != expected_bing:
            errors.append(f"{url} missing or unexpected Bing verification")
        if any("googletagmanager.com" in s.get("src", "") for s in doc.match("script")):
            errors.append(f"{url} loads Google Analytics before consent")
        if [tag.get("href") for tag in doc.match("link", "rel", "canonical")] != [url]:
            errors.append(f"{url} canonical mismatch")
        if not robots or any("noindex" in tag["content"] for tag in robots):
            errors.append(f"{url} is in the sitemap but disallows indexing")
        if not any("max-image-preview:large" in tag["content"] for tag in robots):
            errors.append(f"{url} missing large image preview directive")
        for name in ["og:title", "og:description", "og:image", "og:url"]:
            if not doc.match("meta", "property", name):
                errors.append(f"{url} missing {name}")
        if not doc.match("meta", "name", "twitter:card"):
            errors.append(f"{url} missing Twitter card")
        if not doc.text["json"]:
            errors.append(f"{url} missing structured data")
        graph = [node for script in doc.text["json"] for node in json.loads(script).get("@graph", [])]
        if not any(node.get("url") == url and node.get("@type") in ("WebPage", "TechArticle") for node in graph):
            errors.append(f"{url} structured page URL does not match its canonical")
        ids[url] = {tag["id"] for _, tag in doc.tags if "id" in tag}
        links = [tag.get("href", "") for tag in doc.match("a")]
        for link in links:
            absolute = urlsplit(urljoin(url, link))
            target = absolute._replace(query="", fragment="").geturl()
            if target != url:
                linked.add(target)
            if absolute.fragment and target in pages:
                fragments.append((url, target, absolute.fragment))
        links += [tag.get("src", "") for tag in doc.match("img")]
        links += [tag.get("href", "") for tag in doc.match("link", "rel", "icon")]
        links += [tag.get("content", "") for tag in doc.match("meta", "property", "og:image")]
        for link in links:
            absolute = urlsplit(urljoin(url, link))
            if absolute.netloc == urlsplit(ORIGIN).netloc and not absolute.path.startswith("/api/"):
                if not file_for(absolute.path).is_file():
                    errors.append(f"{url} broken link {link}")
    for values in [pages, titles, summaries]:
        errors.extend("Duplicate: " + key for key, count in Counter(values).items() if count > 1)
    errors.extend("No incoming public link: " + url for url in sorted(set(pages) - linked))
    for source, target, fragment in fragments:
        if fragment not in ids.get(target, set()):
            errors.append(f"{source} broken fragment {target}#{fragment}")
    for private in ["/dashboard/", "/invite/", "/channel/", "/post/", "/login/", "/connect/approve/", "/404.html"]:
        html = file_for(private).read_text()
        doc = Document()
        doc.feed(html)
        if (MEASUREMENT_ID and MEASUREMENT_ID in html) or doc.match("meta", "name", "google-site-verification"):
            errors.append(f"{private} contains public measurement or verification configuration")
        if ORIGIN + private in pages or not any("noindex" in m["content"] for m in doc.match("meta", "name", "robots")):
            errors.append(f"{private} private shell must be excluded and noindex")
    if errors:
        sys.exit("\n".join(errors))
    print(f"{len(pages)} public pages passed metadata, structured data, internal links, assets and privacy checks.")


if __name__ == "__main__":
    validate()
