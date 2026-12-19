"""Cross-peer journal invariants with isolated owner databases, no network or user profile."""
import os
import sqlite3
import sys
import tempfile
import unittest
from contextlib import ExitStack, closing
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import unquote_to_bytes

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'packages/dsh-alcor-secretary'))
from business import peer_sync
from business.worker import Business


class Adapter:
    @staticmethod
    def records(owner, domain):
        return dict(owner.data)

    @staticmethod
    def validate(domain, key, value):
        if value is not None and (not isinstance(value, dict) or set(value) - {'text', 'requires'}):
            raise ValueError('bad test data')

    @staticmethod
    def apply(owner, domain, key, value, expected):
        if owner.data.get(key) != expected:
            raise peer_sync.LocalChanged()
        if value and value.get('requires') and value['requires'] not in owner.data:
            raise peer_sync.DependencyPending()
        if value is None:
            owner.data.pop(key, None)
        else:
            owner.data[key] = value
        owner.writes += 1
        if owner.interrupt:
            owner.interrupt = False
            raise RuntimeError('crash after owner commit')


class OwnerObserver(unittest.TestCase):
    def test_windows_namespaces_are_filenames_not_uri_authorities(self):
        for path in (PureWindowsPath(r'\\?\C:\同步 #100%\bills.sqlite3'),
                     PureWindowsPath(r'\\?\UNC\fileserver\share\同步\bills.sqlite3'),
                     PureWindowsPath(r'\\fileserver\share\bills.sqlite3')):
            with self.subTest(path=path):
                uri = peer_sync._readonly_uri(path)
                filename, query = uri.removeprefix('file:').split('?')
                self.assertFalse(filename.startswith('//'))
                self.assertEqual(unquote_to_bytes(filename), os.fsencode(path))
                self.assertEqual(query, 'mode=ro')

    def test_observer_sees_writes_but_cannot_write_or_create(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as cleanup:
            directory = Path(tmp) / '同步 #100%'
            directory.mkdir()
            owner = SimpleNamespace(root=directory)
            for name in ('bills', 'projection', 'peer-sync'):
                path = directory / (name + '.sqlite3')
                with closing(sqlite3.connect(path)) as creator:
                    creator.execute('CREATE TABLE test(value)')
            initial = peer_sync.owner_version(owner, 'bills')
            for _, observer in owner._peer_versions.values():
                cleanup.callback(observer.close)
            bills = directory / 'bills.sqlite3'
            with closing(sqlite3.connect(bills)) as writer, writer:
                writer.execute('INSERT INTO test VALUES (12)')
            changed = peer_sync.owner_version(owner, 'bills')
            self.assertNotEqual(initial[0], changed[0])
            self.assertEqual(initial[1:], changed[1:])
            observer = owner._peer_versions['bills'][1]
            self.assertEqual(observer.execute('SELECT value FROM test').fetchone(), (12,))
            with self.assertRaisesRegex(sqlite3.OperationalError, 'readonly'):
                observer.execute('INSERT INTO test VALUES (34)')
            missing = directory / 'missing.sqlite3'
            with self.assertRaises(sqlite3.OperationalError):
                sqlite3.connect(peer_sync._readonly_uri(missing), uri=True)
            self.assertFalse(missing.exists())


class Peers(unittest.TestCase):
    def owner(self, root):
        owner = Business(root)
        def close():
            for _, connection in getattr(owner, '_peer_versions', {}).values():
                connection.close()
            owner.meta.close()
        self.addCleanup(close)
        return owner

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.peers = {}
        for k in 'abc':
            root = Path(tmp.name, k)
            root.mkdir()
            self.peers[k] = SimpleNamespace(root=root, data={}, writes=0, interrupt=False)

    def call(self, k, op, **opts):
        return peer_sync.run(self.peers[k], Adapter, op, 'tasks', k * 64, **opts)

    def send(self, src, dst, **opts):
        events = self.call(src, 'export', **opts)['events']
        return self.call(dst, 'receive', events=events)

    def test_concurrent_resolutions_delete_and_forward(self):
        a, b = self.peers['a'], self.peers['b']
        a.data['item'] = {'text': 'original'}
        self.send('a', 'b')
        a.data['item'] = {'text': 'edit A'}
        del b.data['item']
        result = self.send('a', 'b')
        choices = result['conflicts'][0]['choices']
        self.assertEqual(len(choices), 2)
        self.assertNotIn('item', b.data)
        self.send('b', 'a')
        self.assertEqual(a.data['item']['text'], 'edit A')
        ids = [v['id'] for v in choices]
        delete = next(v['id'] for v in choices if v['value'] is None)
        with self.assertRaises(ValueError):
            self.call('a', 'resolve', key='item', choice=delete, heads=ids[:1])
        self.call('a', 'resolve', key='item', choice=delete, heads=ids)
        self.send('a', 'b')
        self.send('b', 'c')
        for k, owner in self.peers.items():
            self.assertNotIn('item', owner.data)
            self.assertEqual(self.call(k, 'status')['conflicts'], [])
            self.assertEqual(len(self.call(k, 'export')['events']), 4)

    def test_paging_dedup_orphans_and_atomic_field_validation(self):
        a = self.peers['a']
        a.data['k'] = {'text': 'one'}
        first = self.call('a', 'export', limit=1)
        a.data['k'] = {'text': 'two'}
        second = self.call('a', 'export', after=first['next'])
        self.assertEqual(self.call('b', 'receive', events=second['events'])['pending'], 1)
        self.assertFalse(self.call('b', 'export')['events'])
        with self.assertRaises(ValueError):
            self.call('b', 'receive', events=[first['events'][0], dict(second['events'][0], domain='bills')])
        self.assertFalse(self.peers['b'].data)
        self.assertEqual(self.call('b', 'receive', events=first['events'])['pending'], 0)
        self.assertEqual(self.call('b', 'receive', events=second['events'])['accepted'], 0)
        self.assertEqual(self.peers['b'].data, a.data)
        self.assertEqual(self.peers['b'].writes, 1)
        self.assertTrue(self.call('b', 'export', limit=1)['more'])

    def test_large_changes_cut_the_page_at_byte_budget_and_resume(self):
        for i in range(5):
            self.peers['a'].data[str(i)] = {'text': 'x' * 1_048_000}
        first = self.call('a', 'export', limit=64)
        last = self.call('a', 'export', after=first['next'], limit=64)
        self.assertTrue(first['more'])
        self.assertFalse(last['more'])
        self.assertLessEqual(sum(len(peer_sync.encode(e).encode()) + 512 for e in first['events']), 4 * 1024**2)
        self.assertEqual(len({e['id'] for e in first['events'] + last['events']}), 5)

    def test_dependencies_and_restart(self):
        a, b = self.peers['a'], self.peers['b']
        a.data['child'] = {'requires': 'parent'}
        self.assertEqual(self.send('a', 'b')['pending'], 1)
        a.data['parent'] = {'text': 'parent'}
        b.interrupt = True
        with self.assertRaises(RuntimeError):
            self.send('a', 'b')
        self.assertEqual(self.call('b', 'status')['pending'], 0)
        self.assertEqual(b.data, a.data)
        self.assertEqual(b.writes, 2)
        self.assertEqual(len(self.call('b', 'export')['events']), 2)

    def test_committed_versions_survive_restart_and_backlog_pages_do_not_rescan(self):
        from business import peer_bills
        root = self.peers['a'].root
        owner = self.owner(root)
        peer_sync.invoke(owner, 'export', 'bills', 'a'*64)
        row = owner.bills.create_ledger({'name': '午餐', 'currency': 'CNY', 'amount_minor': 100,
                                         'entry_type': 'expense', 'occurred_at': '2026-12-01T12:00:00+08:00'})
        owner.bills.update_ledger(row['id'], {'amount_minor': 200})
        try:
            with owner.bills.store.transaction():
                owner.bills.update_ledger(row['id'], {'amount_minor': 999})
                raise RuntimeError('rollback')
        except RuntimeError:
            pass
        restarted = self.owner(root)
        restarted.bills.update_ledger(row['id'], {'amount_minor': 300})
        with patch.object(peer_bills, 'capture_snapshot', wraps=peer_bills.capture_snapshot) as observe:
            page = peer_sync.invoke(restarted, 'export', 'bills', 'a'*64, limit=1)
            amounts = [page['events'][0]['value']['amount_minor']]
            scans = observe.call_count
            while page['more']:
                page = peer_sync.invoke(restarted, 'export', 'bills', 'a'*64, after=page['next'], limit=1)
                amounts.extend(e['value']['amount_minor'] for e in page['events'])
            self.assertEqual(amounts, ['100', '200', '300'])
            self.assertEqual(observe.call_count, scans)
            # After the initial journal commits, repeated idle polls need no domain scans.
            for _ in range(2):
                self.assertFalse(peer_sync.invoke(restarted, 'export', 'bills', 'a'*64, after=page['next'])['events'])
            scans = observe.call_count
            self.assertFalse(peer_sync.invoke(restarted, 'export', 'bills', 'a'*64, after=page['next'])['events'])
            self.assertEqual(observe.call_count, scans)

    def test_three_way_safe_fields_and_coupled_amount(self):
        a, b = [self.owner(self.peers[k].root) for k in 'ab']
        row = a.bills.create_ledger({'name': '午餐', 'currency': 'CNY', 'amount_minor': 200,
                                     'entry_type': 'expense', 'occurred_at': '2026-12-01T12:00:00+08:00'})
        def sync(left, right, sender, receiver):
            page = peer_sync.invoke(left, 'export', 'bills', sender*64)
            return peer_sync.invoke(right, 'receive', 'bills', receiver*64, events=page['events'])
        sync(a, b, 'a', 'b')
        a.bills.update_ledger(row['id'], {'note': '有收据'})
        b.bills.update_ledger(row['id'], {'amount_minor': 350})
        self.assertFalse(sync(b, a, 'b', 'a')['conflicts'])
        self.assertFalse(sync(a, b, 'a', 'b')['conflicts'])
        for node in (a, b):
            local = node.bills.get_ledger(row['id'])
            self.assertEqual((local['note'], local['amount_minor']), ('有收据', 350))
        a.bills.update_ledger(row['id'], {'currency': 'JPY'})
        b.bills.update_ledger(row['id'], {'amount_minor': 351})
        conflict = sync(b, a, 'b', 'a')['conflicts']
        self.assertEqual(len(conflict), 1)
        self.assertEqual(a.bills.get_ledger(row['id'])['amount_minor'], 350)

    def test_bill_owner_round_trip_and_domain_isolation(self):
        a, b = [self.owner(self.peers[k].root) for k in 'ab']
        original = a.bills.create_ledger({'name': '测试', 'currency': 'JPY', 'amount_minor': 200,
                                          'entry_type': 'expense', 'occurred_at': '2026-12-01T00:11:00+09:00'})
        events = peer_sync.invoke(a, 'export', 'bills', 'a'*64)['events']
        self.assertEqual(len(events), 1)
        with self.assertRaises(ValueError):
            peer_sync.run(b, Adapter, 'receive', 'tasks', 'b'*64, events=events)
        result = peer_sync.invoke(b, 'receive', 'bills', 'b'*64, events=events)
        self.assertEqual((result['pending'], result['conflicts']), (0, []))
        received = b.bills.get_ledger(original['id'])
        for field in ('currency', 'amount_minor', 'occurred_at', 'name'):
            self.assertEqual(received[field], original[field])
        self.assertEqual(peer_sync.invoke(b, 'export', 'bills', 'b'*64)['events'], events)


if __name__ == '__main__':
    unittest.main()
