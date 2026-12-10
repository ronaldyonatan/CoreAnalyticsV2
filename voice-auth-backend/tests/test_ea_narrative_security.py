import unittest
from app.services.ea_narrative_security import safe_narrative


class NarrativeSecurityTests(unittest.TestCase):
    def test_rejects_active_content(self):
        for html in ('<script>alert(1)</script>', '<img src=x onerror=alert(1)>',
                     '<a href="java&#x73;cript:alert(1)">x</a>',
                     '<svg><script>alert(1)</script></svg>',
                     '<p style="background:url(javascript:alert(1))">x</p>',
                     '<iframe srcdoc="<script>alert(1)</script>"></iframe>'):
            with self.subTest(html=html):
                self.assertFalse(safe_narrative(html))

    def test_accepts_presentation_markup(self):
        self.assertTrue(safe_narrative('<div data-layout="briefing-slide"><h2>RKAT</h2><p style="color: rgb(1, 2, 3)">Aman</p><img src="/rkat-art/it-01.webp"></div>'))
        self.assertTrue(safe_narrative('<img src="data:image/png;base64,YWJj">'))
