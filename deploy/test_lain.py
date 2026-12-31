"""[MOCK] Verifies the relay against a synthetic notification transport."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest

spec = importlib.util.spec_from_file_location('relay', Path(__file__).with_name('lain-send.py'))
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)


class TestRelay(unittest.TestCase):
    def test_mock_attachment_and_receipt(self):
        def api(method, fields, files):
            self.assertEqual(method, 'sendDocument')
            self.assertEqual(fields, {'chat_id': 12345, 'caption': '[MOCK] summary'})
            name, body, mime = files['document']
            self.assertEqual((name, body.read(), mime), ('qq-intelligence-2099-01-01.md', b'# [MOCK]', 'text/markdown'))
            return {'message_id': 22, 'chat': {'id': 12345}}
        self.assertEqual(self.deliver(api), {'outcome': 'sent', 'id': '22'})

    def test_mock_retry_and_ambiguity(self):
        def rejected(*args):
            raise RuntimeError('Telegram sendDocument: 429 MOCK')
        def unknown(*args):
            raise TimeoutError('MOCK unknown result')
        self.assertEqual(self.deliver(rejected), {'outcome': 'pending'})
        self.assertEqual(self.deliver(unknown), {'outcome': 'uncertain'})

    @staticmethod
    def deliver(api):
        fake = SimpleNamespace(HOME=Path('/mock'), dotenv_values=lambda _: {'TELEGRAM_HOME_CHANNEL': '12345'}, api=api)
        return relay.send({'day': '2099-01-01', 'markdown': '# [MOCK]', 'caption': '[MOCK] summary'}, fake)
