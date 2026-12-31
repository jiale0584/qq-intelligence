"""Store the new OneBot connector token entered by the operator; never echo it."""
import getpass
import os
from pathlib import Path
import re
import sys
import tempfile

if len(sys.argv) != 2 or not re.fullmatch(r'[1-9]\d*(,[1-9]\d*)*', sys.argv[1]):
    raise SystemExit('Supply comma-separated numeric authorized group IDs.')
if not sys.stdin.isatty():
    raise SystemExit('Run from an interactive SSH terminal.')
token = getpass.getpass('OneBot access token: ')
if not re.fullmatch(r'[A-Za-z0-9_-]{32,128}', token):
    raise SystemExit('Use a 32–128 character random token (letters, numbers, _ or -).')
directory = Path.home() / '.config/qq-intelligence'
directory.mkdir(mode=0o700, exist_ok=True)
fd, name = tempfile.mkstemp(dir=directory, prefix='.onebot-')
try:
    with os.fdopen(fd, 'w') as out:
        out.write(f'ONEBOT_WS_URL=ws://llbot:3001\nONEBOT_ACCESS_TOKEN={token}\nQQ_TARGET_GROUP_IDS={sys.argv[1]}\nQQ_HISTORY_BACKFILL=0\n')
    os.replace(name, directory / 'onebot.env')
finally:
    Path(name).unlink(missing_ok=True)
print('OneBot configuration saved; collector not started.')
