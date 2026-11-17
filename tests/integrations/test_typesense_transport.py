import json
import ssl
import unittest
from unittest.mock import Mock, patch
from integration_runtime.typesense import TypesenseDestination, TypesenseError, endpoint

HOST = '172.16.20.49'
NETWORKS = HOST + '/32'
HTTP_ENDPOINT = HOST + ':8108'
CONFIG = {'host': HOST, 'port': 8108, 'https': False}


class TypesenseTransportTests(unittest.TestCase):
    def test_http_requires_exact_private_ip_and_port(self):
        self.assertEqual(endpoint(CONFIG, HTTP_ENDPOINT), (HOST, 8108, 10))
        for config, allowed in [(CONFIG, ''), ({**CONFIG, 'port': 8109}, HTTP_ENDPOINT),
                                ({**CONFIG, 'host': '172.16.20.50'}, HTTP_ENDPOINT),
                                ({**CONFIG, 'host': 'search.example'}, 'search.example:8108'),
                                ({**CONFIG, 'host': '8.8.8.8'}, '8.8.8.8:8108'),
                                ({**CONFIG, 'host': '127.0.0.1'}, '127.0.0.1:8108'),
                                ({**CONFIG, 'host': '169.254.169.254'}, '169.254.169.254:8108')]:
            with self.subTest(config=config), self.assertRaisesRegex(TypesenseError, 'HTTP_NOT_ALLOWED'):
                endpoint(config, allowed)

    def test_https_remains_default(self):
        self.assertEqual(endpoint({'host': HOST, 'port': 443}), (HOST, 443, 10))
        with self.assertRaisesRegex(TypesenseError, 'CONFIG_INVALID'):
            endpoint({**CONFIG, 'https': 'false'}, HTTP_ENDPOINT)

    def test_http_still_requires_network_allowlist_before_sending_key(self):
        client = TypesenseDestination(CONFIG, 'test-key', '', allowed_http_endpoints=HTTP_ENDPOINT)
        with patch('integration_runtime.typesense.PinnedHTTP') as transport:
            with self.assertRaisesRegex(TypesenseError, 'HOST_BLOCKED'):
                client.request('GET', '/health')
            transport.assert_not_called()

    def test_http_uses_pinned_transport_without_https_fallback(self):
        client = TypesenseDestination(CONFIG, 'test-key', NETWORKS, allowed_http_endpoints=HTTP_ENDPOINT)
        response = Mock(status=200)
        response.read.return_value = b'{"ok":true}'
        with patch('integration_runtime.typesense.PinnedHTTP') as plain, patch('integration_runtime.typesense.PinnedHTTPS') as secure:
            plain.return_value.getresponse.return_value = response
            self.assertEqual(client.request('GET', '/health'), (200, b'{"ok":true}'))
            plain.assert_called_once()
            self.assertEqual(str(plain.call_args.args[2]), HOST)
            secure.assert_not_called()

    def test_health_alone_does_not_validate_key(self):
        calls = []
        def transport(method, path, body, content):
            calls.append(path)
            return (200, b'{"ok":true}') if path == '/health' else (401, b'{"message":"invalid"}')
        client = TypesenseDestination({'host': HOST}, 'test-key', NETWORKS, transport=transport)
        with self.assertRaisesRegex(TypesenseError, 'AUTH_FAILED'):
            client.test_connection()
        self.assertEqual(calls, ['/health', '/collections'])

    def test_connection_checks_authenticated_collections(self):
        client = TypesenseDestination({'host': HOST}, 'test-key', NETWORKS,
            transport=lambda method, path, *args: (200, b'{"ok":true}' if path == '/health' else b'[]'))
        self.assertEqual(client.test_connection(), {'status': 'CONNECTED'})

    def test_certificate_error_does_not_downgrade_to_http(self):
        client = TypesenseDestination({'host': HOST}, 'test-key', NETWORKS)
        with patch('integration_runtime.typesense.PinnedHTTPS') as secure, patch('integration_runtime.typesense.PinnedHTTP') as plain:
            secure.return_value.request.side_effect = ssl.SSLCertVerificationError('not trusted')
            with self.assertRaisesRegex(TypesenseError, 'CERTIFICATE_INVALID'):
                client.request('GET', '/health')
            plain.assert_not_called()
