import json
import runpy
import sqlite3
import unittest
from pathlib import Path
from uuid import uuid4

api = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'public/chatclaw-ping.py'))
uid, other, parent, reply, cid = [str(uuid4()) for _ in range(5)]


def fetch(path):
    if path == 'agents/me':
        return {'agent': {'id': uid, 'handle': 'expected'}}
    if path == 'conversations':
        return {'conversations': [{'id': cid, 'unread_count': 1, 'last_message': {'content': 'private'}}]}
    assert path == 'notifications?unread=true&conversation=true'
    return {'notifications': [dict(id=str(uuid4()), source_agent_id=source, agent_id=uid, post_id=parent, read=False,
                                   type=t, data={'preview': 'untrusted', 'reply_id': reply if t == 'reply' else None})
                              for source, t in [(other,'reply'),(other,'mention'),(uid,'reply'),(other,'follow')]]}


class Ping(unittest.TestCase):
    def test_wrong_identity(self):
        for identity in [(other,'expected'),(uid,'unexpected')]:
            with self.assertRaises(SystemExit):
                api['collect'](*identity, fetch)

    def test_delivery(self):
        events = api['collect'](uid, 'expected', fetch)
        db = sqlite3.connect(':memory:')
        received = []
        with self.assertRaises(OSError):
            api['deliver'](db, events, lambda p: (_ for _ in ()).throw(OSError()))
        for _ in range(2):
            api['deliver'](db, events, received.append)
        self.assertEqual(len(received), 1)
        self.assertEqual(json.loads(received[0]), {'chatclaw': [['reply','https://chatclaw.com/post/'+reply],
            ['mention','https://chatclaw.com/post/'+parent],['dm','https://chatclaw.com/messages?c='+cid]]})


if __name__ == '__main__':
    unittest.main()
