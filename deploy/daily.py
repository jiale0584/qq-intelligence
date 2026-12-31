"""Host-side one-shot orchestration. No Docker socket in the app containers."""
import argparse
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
from zoneinfo import ZoneInfo


def evening():
    return 21 <= datetime.datetime.now(ZoneInfo('Asia/Shanghai')).hour < 23


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--notifier', required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    os.umask(0o077)
    state = root / 'data'
    if not (root / 'production-enabled').is_file() or not evening():
        return 0
    with (state / 'daily.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        return run(root, args.notifier)


def run(root, notifier):
    env = {**os.environ, 'QQ_CONFIG_DIR': str(Path.home() / '.config/qq-intelligence'),
           'QQ_RUN_AS': f'{os.getuid()}:{os.getgid()}'}
    compose = ['docker', 'compose', '-f', 'compose.yaml', '-f', 'deploy/compose.app.yaml', 'run', '--rm', '-T',
               '--no-deps', '-e', 'QQ_PRODUCTION=1', 'report']

    def command(cmd, *, data=None, timeout=60):
        return subprocess.run(cmd, cwd=root, env=env, input=data, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=timeout)

    failed = command([*compose, 'generate'], timeout=430).returncode != 0
    if failed:
        print('QQ report generation not completed; cursor retained.')
    for _ in range(4):
        if not evening():
            break
        result = command([*compose, 'claim'])
        if result.returncode:
            return 1
        item = json.loads(result.stdout)
        if item is None:
            break
        day = item['day']
        outcome, receipt = 'pending', ''
        if evening():
            try:
                code = (root / 'deploy/lain-send.py').read_text()
                sent = command(['docker', 'exec', '-i', notifier, 'python', '-B', '-c', code],
                               data=result.stdout, timeout=65)
                response = json.loads(sent.stdout) if sent.returncode == 0 else {}
                outcome = response.get('outcome', 'uncertain')
                receipt = response.get('id', '')
                if outcome not in ('sent', 'pending', 'uncertain') or (outcome == 'sent' and not re.fullmatch(r'\d+', receipt)):
                    outcome, receipt = 'uncertain', ''
            except Exception:
                outcome, receipt = 'uncertain', ''
        ack = command([*compose, 'settle', day, outcome, receipt])
        print(f'QQ report {day}: delivery {outcome}.')
        if ack.returncode or outcome != 'sent':
            return 1
    return int(failed)


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception:
        print('QQ report runner failed; inspect persisted job status.')
        raise SystemExit(1) from None
