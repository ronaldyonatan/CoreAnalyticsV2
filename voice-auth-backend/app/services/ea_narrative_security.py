"""Reject executable markup in newly submitted EA activity narratives."""
from html import unescape
from html.parser import HTMLParser
from urllib.parse import urlsplit
import re


class _NarrativeValidator(HTMLParser):
    _blocked = {'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form', 'input', 'button', 'link', 'meta', 'base', 'template', 'video', 'audio'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.unsafe = False

    def handle_starttag(self, tag, attrs):
        if tag.lower() in self._blocked:
            self.unsafe = True
        for name, value in attrs:
            name = name.lower()
            value = unescape(value or '').strip()
            if name.startswith('on') or name in {'srcdoc', 'formaction', 'xlink:href'}:
                self.unsafe = True
            if name in {'src', 'href', 'action'}:
                if re.search(r'[\x00-\x20\x7f]', value):
                    self.unsafe = True
                elif value.startswith('/rkat-art/'):
                    pass
                elif name == 'src' and re.fullmatch(r'data:image/(?:png|jpeg|webp);base64,[a-z0-9+/]+={0,2}', value, re.I):
                    pass
                elif value:
                    try:
                        parsed = urlsplit(value)
                        if parsed.scheme.lower() not in {'http', 'https'} or not parsed.hostname:
                            self.unsafe = True
                    except ValueError:
                        self.unsafe = True
            if name == 'style' and re.search(r'url\s*\(|expression\s*\(|@|\\|behavior\s*:|-moz-binding', value, re.I):
                self.unsafe = True

    handle_startendtag = handle_starttag


def safe_narrative(html):
    if not isinstance(html, str):
        return False
    parser = _NarrativeValidator()
    try:
        parser.feed(html)
        parser.close()
    except (ValueError, RecursionError):
        return False
    return not parser.unsafe
