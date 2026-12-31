"""Executed via docker exec; reuse the existing notifier without exporting credentials."""
import io
import json
import re
import sys


def send(payload, notifier):
    try:
        day = payload['day']
        markdown = payload['markdown'].encode('utf-8')
        caption = payload['caption']
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day) or not 0 < len(markdown) <= 2_000_000 or not 0 < len(caption) <= 900:
            return {'outcome': 'pending'}
        chat_id = int(notifier.dotenv_values(notifier.HOME / '.env')['TELEGRAM_HOME_CHANNEL'])
        if chat_id <= 0:  # Only the configured personal notification chat.
            return {'outcome': 'pending'}
    except Exception:
        return {'outcome': 'pending'}
    try:
        result = notifier.api('sendDocument', {'chat_id': chat_id, 'caption': caption},
                              {'document': (f'qq-intelligence-{day}.md', io.BytesIO(markdown), 'text/markdown')})
        message_id = result.get('message_id')
        if type(message_id) is int and message_id > 0 and result.get('chat', {}).get('id') == chat_id:
            return {'outcome': 'sent', 'id': str(message_id)}
    except RuntimeError as err:
        # Match the existing helper's explicit Bot API rejection, never print its text.
        match = re.match(r'^Telegram sendDocument: (\d{3}) ', str(err))
        if match and int(match[1]) in (400, 401, 403, 404, 413, 429):
            return {'outcome': 'pending'}
    except Exception:
        pass
    return {'outcome': 'uncertain'}


if __name__ == '__main__':
    try:
        from telegram_business import topic_delivery
        print(json.dumps(send(json.load(sys.stdin), topic_delivery)))
    except Exception:
        print('{"outcome":"uncertain"}')
