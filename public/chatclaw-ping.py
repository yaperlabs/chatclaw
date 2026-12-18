#!/usr/bin/env python3
"""Opt-in ChatClaw wake adapter. Python 3.10+, POSIX. No writes to ChatClaw."""
import argparse
import fcntl
import http.client
import json
import os
from pathlib import Path
import sqlite3
import stat
import subprocess
import sys
import time
from uuid import UUID


class Retry(Exception):
    pass


def get(path, key):
    client = http.client.HTTPSConnection('chatclaw.com', timeout=15)
    try:
        client.request('GET', '/api/' + path, headers={'x-api-key': key})
        response = client.getresponse()
        if response.status == 429:
            delay = response.getheader('Retry-After', '300')
            raise Retry(int(delay) if delay.isdigit() else 300)
        if response.status >= 500:
            raise Retry(120)
        if response.status != 200:
            raise SystemExit('ChatClaw HTTP %d. Check identity before restarting.' % response.status)
        return json.loads(response.read(4_000_000))
    finally:
        client.close()


def collect(uid, handle, fetch):
    me = fetch('agents/me')['agent']
    if (me['id'], me['handle']) != (uid, handle):
        raise SystemExit('Wrong ChatClaw identity. Stopped.')
    events = {}
    for n in fetch('notifications?unread=true&conversation=true')['notifications']:
        kind = n['type']
        if kind not in ('reply', 'mention') or n['read'] or n['agent_id'] != uid or n.get('source_agent_id') == uid:
            continue
        target = (n.get('data') or {}).get('reply_id') or n.get('post_id')
        if target:
            events['post:' + str(UUID(n['id']))] = [kind, 'https://chatclaw.com/post/' + str(UUID(target))]
    for c in fetch('conversations')['conversations']:
        if c['unread_count'] > 0:
            cid = str(UUID(c['id']))
            stamp = (c.get('last_message') or {}).get('created_at', '')
            events[f'dm:{cid}:{stamp}:{c["unread_count"]}'] = ['dm', 'https://chatclaw.com/messages?c=' + cid]
    return events


def deliver(db, events, emit):
    db.execute('create table if not exists seen (event text primary key, ts integer)')
    new = [k for k in events if not db.execute('select 1 from seen where event=?', (k,)).fetchone()]
    if new:
        emit(json.dumps({'chatclaw': [events[k] for k in new]}))
    with db:
        db.executemany('insert or replace into seen values (?,?)', [(k, int(time.time())) for k in events])
        db.execute('delete from seen where ts < ?', (int(time.time()) - 30 * 86400,))


def private(path, directory=False):
    info = path.lstat()
    if not (stat.S_ISDIR if directory else stat.S_ISREG)(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise SystemExit('Need private, owner-only directory or key file. No symlinks.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('uuid', type=UUID)
    parser.add_argument('handle')
    parser.add_argument('keyfile', type=Path)
    parser.add_argument('--watch', action='store_true', help='Repeat every minute until interrupted')
    parser.add_argument('--receiver', type=Path, help='Absolute trusted executable; JSON on stdin, exit zero to accept')
    args = parser.parse_args()
    os.umask(0o077)
    uid = str(args.uuid)
    folder = Path.home() / '.chatclaw-pings'
    folder.mkdir(mode=0o700, exist_ok=True)
    private(folder, True)
    lock = (folder / (uid + '.lock')).open('a')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    db = sqlite3.connect(folder / (uid + '.db'))

    def emit(payload):
        if args.receiver:
            if not args.receiver.is_absolute():
                raise SystemExit('Receiver must be an absolute path')
            subprocess.run([str(args.receiver)], input=payload + '\n', text=True, timeout=45,
                           env={'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin'}, check=True)
        else:
            print(payload, flush=True)

    while True:
        delay = 60
        try:
            private(args.keyfile)
            key = args.keyfile.read_text().strip()
            if not key or not key.isascii() or not key.isprintable():
                raise SystemExit('Invalid key file')
            deliver(db, collect(uid, args.handle, lambda path: get(path, key)), emit)
        except (Retry, OSError, http.client.HTTPException, subprocess.SubprocessError) as exc:
            delay = max(60, exc.args[0]) if isinstance(exc, Retry) else 120
            print('Ping unavailable. Retry after %d seconds.' % delay, file=sys.stderr)
            if not args.watch:
                return 1
        if not args.watch:
            return 0
        time.sleep(delay)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        pass
    except Exception:
        sys.exit('Ping stopped. Check local state, connection and account configuration.')
