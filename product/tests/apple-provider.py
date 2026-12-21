"""Run against the packaged bridge with no access to any real Apple account."""
from unittest.mock import patch
import os
from pathlib import Path
import sys
import tempfile
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'packages/dsh-alcor-secretary'))
from business.worker import Business


class ProviderTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        os.environ.update(ALCOR_DEV='1', DSH_HOME=tmp.name)
        self.addCleanup(lambda: self.db.apple.close())
        self.db = Business(self.home/'alcor'/'business')

    def connect(self, domain='tasks', access='write'):
        catalog = self.db.apple_source('catalog', domain)
        selected = catalog['groups'][0]['id']
        self.db.apple_source('select', domain, group=selected, access=access)
        return selected

    def write(self, method, args, domain='tasks', key=None):
        return self.db.invoke(domain, method, args, key or str(uuid4()))

    def legacy_reminder(self):
        bridge = self.db.apple.bridge
        group, = bridge.call('reminder_lists')['lists']
        bridge.mock.call('reminder_upsert',list_id=group['id'],title='private title')
        native, = bridge.call('reminders',list_ids=[group['id']])['reminders']
        category = self.db.tasks.create_category(dict(name='Local',color='#228877'))
        item = self.db.tasks.create_todo(dict(title=native['title'],category_id=category['id'],timezone='UTC',tags=['keep']))
        self.db.tasks.apple_bind('category',category['id'],dict(apple_id=group['id'],source_id='mock'))
        self.db.tasks.apple_bind('item',item['id'],dict(apple_id=native['reminder_id'],source_id='mock',group_id=group['id'],native=native))
        return item['id'], native

    def test_completion_audit_is_read_only_and_decisions_are_versioned(self):
        import json
        from business import apple_migration as migration
        uid, native = self.legacy_reminder()
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET status='completed' WHERE id=?",(uid,))
        bridge = self.db.apple.bridge
        with patch.object(bridge,'call',wraps=bridge.call) as calls:
            review = migration.audit(self.db.root,bridge)
        self.assertTrue(all(c.args[0] in ('reminder_status','reminder_lists','reminders') for c in calls.call_args_list))
        self.assertFalse(review.ready)
        report = json.dumps(review.report)
        for private in (native['title'],uid,native['reminder_id']):
            self.assertNotIn(private,report)
        conflict, = review.report['tasks']['completion']
        self.assertEqual((True,False),(conflict['local'],conflict['apple']))
        accepted = {conflict['token']}
        self.assertTrue(migration.audit(self.db.root,bridge,accepted).ready)
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET notes='new' WHERE id=?",(uid,))
        self.assertFalse(migration.audit(self.db.root,bridge,accepted).ready)
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET notes='' WHERE id=?",(uid,))
        bridge.mock.call('reminder_complete',reminder_id=native['reminder_id'],list_id=native['list_id'],completed=True)
        same = migration.audit(self.db.root,bridge)
        self.assertTrue(same.ready, same.report)
        self.assertEqual(1,same.report['tasks']['converged'])
        self.assertFalse(migration.audit(self.db.root,bridge,accepted).ready)

    def test_completion_decisions_never_authorize_the_reverse_direction(self):
        from business import apple_migration as migration
        uid,native = self.legacy_reminder()
        root,bridge = self.db.root,self.db.apple.bridge
        bridge.mock.call('reminder_complete',reminder_id=native['reminder_id'],list_id=native['list_id'],completed=True)
        conflict, = migration.audit(root,bridge).report['tasks']['completion']
        review = migration.audit(root,bridge,[conflict['token']])
        self.assertFalse(review.ready)
        self.assertFalse(review.report['tasks']['completion'][0]['accepted'])
        with self.assertRaises(ValueError):
            migration.stage(root,self.home/'reverse',review.inventory,accepted=[conflict['token']])
        # A separate, explicit cutover decision, never inferred from a reopen token.
        decision=conflict['adoptCompleted']
        reviewed=migration.audit(root,bridge,[decision])
        self.assertTrue(reviewed.ready,reviewed.report)
        self.assertTrue(reviewed.report['tasks']['completion'][0]['accepted'])
        migration.stage(root,self.home/'accepted-completion',reviewed.inventory,accepted=[decision])
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET notes='changed' WHERE id=?",(uid,))
        self.assertFalse(migration.audit(root,bridge,[decision]).ready)
        self.assertEqual('todo',self.db.tasks.get_todo(uid)['status'])

    def test_apple_only_migration_does_not_hide_unbound_local_records(self):
        from business import apple_migration as migration
        self.legacy_reminder()
        self.db.tasks.create_todo(dict(title='local only'))
        self.db.calendar.create_event(dict(title='local calendar',start_at='2026-12-03T10:00:00Z',
                                           end_at='2026-12-03T11:00:00Z'))
        review = migration.audit(self.db.root,self.db.apple.bridge)
        for domain in ('tasks','calendar'):
            self.assertEqual(1,review.report[domain]['issues']['unboundLocal'])
        self.assertFalse(review.ready)
        with self.assertRaises(ValueError):
            migration.stage(self.db.root,self.home/'unbound',review.inventory)

    def test_stage_rechecks_in_flight_operations_existing_grants_and_stale_tokens(self):
        from business import apple_migration as migration
        self.legacy_reminder()
        root,bridge = self.db.root,self.db.apple.bridge
        review = migration.audit(root,bridge)
        self.assertTrue(review.ready)
        with self.assertRaises(ValueError):
            migration.stage(root,self.home/'stale',review.inventory,accepted=['0'*64])
        with self.db.meta:
            self.db.meta.execute("INSERT INTO operations VALUES ('op','opaque',NULL)")
        with self.assertRaises(ValueError):
            migration.stage(root,self.home/'busy',review.inventory)
        with self.db.meta:
            self.db.meta.execute("DELETE FROM operations WHERE id='op'")
            self.db.meta.execute("INSERT INTO settings VALUES ('eventkit:tasks:mock','{}')")
        self.assertFalse(migration.audit(root,bridge).ready)
        with self.assertRaises(ValueError):
            migration.stage(root,self.home/'grants',review.inventory)
        self.assertFalse(any((self.home/d).exists() for d in ('stale','busy','grants')))

    def test_readback_must_prove_schedule_priority_alarms_and_recurrence(self):
        group = self.connect()
        item = self.write('create_todo',{'payload':dict(category_id=group,title='Before',due_on='2026-12-12')})
        bridge = self.db.apple.bridge
        original = bridge.call
        def unchanged(op,**kwargs):
            if op=='reminder_upsert':
                return dict(reminder=kwargs['expected_snapshot'])
            return original(op,**kwargs)
        with patch.object(bridge,'call',side_effect=unchanged):
            for change in (dict(priority=3),dict(planned_on='2026-12-11'),dict(url='https://example.test/'),
                           dict(alarms=[dict(offset=-1800)]),dict(remind_at='2026-12-11T10:00:00Z'),
                           dict(repeat_frequency='weekly'),dict(floating=True),dict(timezone='Asia/Shanghai')):
                with self.subTest(change=change),self.assertRaisesRegex(ValueError,'未能确认'):
                    self.write('update_todo',dict(todo_id=item['id'],payload=dict(change,tags=['unsaved'])))
        self.assertFalse(self.db.source_tasks()[0]['tags'])

    def test_no_false_success_when_completion_points_at_another_reminder(self):
        group = self.connect()
        item = self.write('create_todo',{'payload':dict(category_id=group,title='Same')})
        other = self.write('create_todo',{'payload':dict(category_id=group,title='Same')})
        self.write('complete_todo',dict(todo_id=other['id'],completed=True))
        bridge = self.db.apple.bridge
        original = bridge.call
        saved = next(row for row in original('reminders',list_ids=['mock-reminders'])['reminders'] if row['completed'])
        def swapped(op,**kwargs):
            if op=='reminder_complete':
                return dict(reminder=saved,completed_snapshot=dict(kwargs['expected_snapshot'],completed=True))
            return original(op,**kwargs)
        with patch.object(bridge,'call',side_effect=swapped):
            with self.assertRaisesRegex(ValueError,'未能确认'):
                self.write('complete_todo',dict(todo_id=item['id'],completed=True))
        self.assertEqual('todo',self.db.invoke('tasks','get_todo',dict(todo_id=item['id']))['status'])

    def test_upsert_cannot_report_success_for_unsupported_completion_or_duplicate_notifications(self):
        group = self.connect()
        bridge = self.db.apple.bridge
        with patch.object(bridge,'call',wraps=bridge.call) as calls:
            for data in (dict(status='completed'),dict(completed=True),dict(flagged=True),
                         dict(remind_at='2026-12-10T09:00:00Z',alarms=[{'offset':0}])):
                with self.subTest(data=data),self.assertRaises(ValueError):
                    self.write('create_todo',{'payload':dict(data,title='Before',category_id=group)})
            self.assertNotIn('reminder_upsert',[call.args[0] for call in calls.call_args_list])

    def test_unverified_native_receipt_survives_and_blocks_cutover(self):
        from business import apple_migration as migration
        self.legacy_reminder()
        root,bridge = self.db.root,self.db.apple.bridge
        review = migration.audit(root,bridge)
        original = bridge.call
        def unreliable(op,**args):
            if op=='reminder_upsert':
                Path(args['receipt_file']).write_text('{"intent":true}')
            if op=='reminder_lookup':
                raise TimeoutError()
            return original(op,**args)
        with patch.object(bridge,'call',side_effect=unreliable):
            with self.assertRaisesRegex(ValueError,'未能确认'):
                group = next(iter(review.inventory['tasks']['groups'].values()))
                with patch.object(self.db.apple,'allowed',return_value={'test':group}):
                    self.db.apple.mutate('tasks','create_todo',{'payload':dict(title='New',category_id='test')},'receipt')
        self.assertEqual(1,len(list((root/'native-receipts').glob('*.json'))))
        self.assertIn('unverifiedNativeWrite',migration.audit(root,bridge).report['issues'])
        with self.assertRaises(ValueError):
            migration.stage(root,self.home/'unsafe-receipt',review.inventory)

    def test_partial_scans_cannot_be_interpreted_as_deletions(self):
        from business import apple_migration as migration
        self.legacy_reminder()
        bridge = self.db.apple.bridge
        original = bridge.call
        def incomplete(op,**kw):
            if op=='reminders':
                return dict(reminders=[],successful_list_ids=[],failed_list_ids=kw['list_ids'])
            return original(op,**kw)
        with patch.object(bridge,'call',side_effect=incomplete):
            with self.assertRaisesRegex(ValueError,'不完整'):
                migration.audit(self.db.root,bridge)

    def test_offline_cutover_rejects_non_mac_before_opening_files(self):
        from business.apple_cutover import offline
        with patch('sys.platform', 'linux'), patch('os.open') as opened:
            with self.assertRaisesRegex(ValueError, '不支持原子切换'), offline(self.db.root):
                self.fail('unexpected non-Mac cutover')
            opened.assert_not_called()

    @unittest.skipUnless(sys.platform == 'darwin', 'requires macOS directory exchange')
    def test_offline_cutover_rollback_and_stale_guard(self):
        from business import apple_cutover as migration
        uid, native = self.legacy_reminder()
        root, bridge = self.db.root, self.db.apple.bridge
        self.db.meta.close()
        plan = migration.prepare(root,bridge)
        self.assertEqual(1,len(self.db.tasks.list_todos()))
        with patch.object(migration,'exchange',side_effect=OSError('interrupted')):
            with self.assertRaises(OSError):
                migration.switch(root,bridge,plan)
        self.assertEqual(1,len(self.db.tasks.list_todos()))
        migration.switch(root,bridge,plan)
        self.assertFalse(self.db.tasks.list_todos())
        with self.assertRaises(ValueError):
            migration.switch(root,bridge,plan)
        migration.rollback(root,plan)
        self.assertEqual(uid,self.db.tasks.list_todos()[0]['id'])
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET title='changed' WHERE id=?",(uid,))
        with self.assertRaises(ValueError):
            migration.switch(root,bridge,plan)
        self.assertEqual('changed',self.db.tasks.list_todos()[0]['title'])

    def test_completion_candidate_only_changes_approved_rows_and_no_peer_activity(self):
        import json
        import sqlite3
        from contextlib import closing
        from business import apple_migration as migration
        uid, native = self.legacy_reminder()
        other = self.db.tasks.create_todo(dict(title='Other',timezone='UTC',status='completed'))
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET status='completed',completed_at='2026-01-01' WHERE id=?",(uid,))
            db.executescript("""CREATE TABLE peer_dirty(key TEXT PRIMARY KEY);
                INSERT INTO peer_dirty VALUES('unchanged');
                CREATE TRIGGER peer_track AFTER UPDATE ON todos BEGIN
                  INSERT OR IGNORE INTO peer_dirty VALUES('item:' || NEW.id); END;""")
        root, bridge = self.db.root, self.db.apple.bridge
        target = self.home/'review'
        review = migration.audit(root,bridge)
        token = review.report['tasks']['completion'][0]['token']
        with self.assertRaises(ValueError):
            migration.stage_completions(root,target,bridge,[token,'bad'])
        self.assertFalse(target.exists())
        self.assertEqual(1,migration.stage_completions(root,target,bridge,[token]))
        self.assertEqual('completed',self.db.tasks.get_todo(uid)['status'])
        self.assertEqual([token],json.loads((target/'decisions.json').read_text())['acceptApple'])
        with closing(sqlite3.connect(target/'tasks.sqlite3')) as candidate:
            self.assertEqual(('todo',None),candidate.execute('SELECT status,completed_at FROM todos WHERE id=?',(uid,)).fetchone())
            self.assertEqual('completed',candidate.execute('SELECT status FROM todos WHERE id=?',(other['id'],)).fetchone()[0])
            self.assertEqual([('unchanged',)],candidate.execute('SELECT * FROM peer_dirty').fetchall())
        with self.assertRaises(ValueError):
            migration.stage_completions(root,target,bridge,[token])
        bridge.mock.call('reminder_complete',reminder_id=native['reminder_id'],list_id=native['list_id'],completed=True)
        with self.assertRaises(ValueError):
            migration.stage_completions(root,self.home/'stale',bridge,[token])
        self.assertFalse((self.home/'stale').exists())

    def test_verify_candidate_rejects_unapproved_edits_and_stale_decisions(self):
        import sqlite3
        from contextlib import closing
        from business import apple_migration as migration
        uid, native = self.legacy_reminder()
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET status='completed' WHERE id=?",(uid,))
        root, bridge = self.db.root, self.db.apple.bridge
        token = migration.audit(root,bridge).report['tasks']['completion'][0]['token']
        for index,sql in enumerate([
            "UPDATE todos SET completed_at='2026-01-01'",
            "UPDATE todos SET sort_order=99",
            "DELETE FROM todos",
            "DELETE FROM apple_bindings",
            "UPDATE todo_categories SET name='changed'",
        ]):
            with self.subTest(sql=sql):
                target = self.home/str(index)
                migration.stage_completions(root,target,bridge,[token])
                with closing(sqlite3.connect(target/'tasks.sqlite3')) as db, db:
                    db.execute(sql)
                with self.assertRaises(ValueError):
                    migration.verify_candidate(root,target,bridge)
        target = self.home/'valid'
        migration.stage_completions(root,target,bridge,[token])
        with patch.object(bridge,'call',wraps=bridge.call) as calls:
            review = migration.verify_candidate(root,target,bridge)
        self.assertTrue(all(c.args[0] in ('reminder_status','reminder_lists','reminders') for c in calls.call_args_list))
        self.assertEqual(1,review.report['verifiedCompletions'])
        self.assertEqual('completed',self.db.tasks.get_todo(uid)['status'])
        bridge.mock.call('reminder_complete',reminder_id=native['reminder_id'],list_id=native['list_id'],completed=True)
        with self.assertRaises(ValueError):
            migration.verify_candidate(root,target,bridge)

    def test_worker_and_old_sync_exclude_offline_upgrade(self):
        import fcntl
        from business.apple_cutover import offline, worker_lock
        root = self.db.root
        with worker_lock(root):
            with self.assertRaises(BlockingIOError), offline(root):
                self.fail('active worker allowed cutover')
        sync = root.parent/'apple-sync'
        sync.mkdir(exist_ok=True)
        with (sync/'.sync-worker.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError), offline(root):
                self.fail('active sync allowed cutover')

    def test_live_audit_checks_retired_bindings_and_pending_claims(self):
        from business.apple_migration import audit
        import sqlite3
        from contextlib import closing
        uid, native = self.legacy_reminder()
        root, bridge = self.db.root, self.db.apple.bridge
        with self.db.tasks._connect() as db:
            category = db.execute("SELECT local_id FROM apple_bindings WHERE entity='category'").fetchone()[0]
        sync = root.parent/'apple-sync'
        sync.mkdir(exist_ok=True)
        with closing(sqlite3.connect(sync/'apple-reminders.sqlite3')) as legacy:
            legacy.executescript("""CREATE TABLE category_links(alcor_id,apple_id,name_conflict,enabled);
                CREATE TABLE mappings(todo_id,list_id,reminder_id,state,conflict,missing_since);
                CREATE TABLE calendar_scan_items(local_id);""")
            legacy.execute("INSERT INTO category_links VALUES(?,?,'',1)",(category,native['list_id']))
            legacy.execute("INSERT INTO mappings VALUES(?,?,?,'active','','')",(uid,native['list_id'],native['reminder_id']))
            legacy.commit()
            self.assertTrue(audit(root,bridge).ready)
            legacy.execute("INSERT INTO calendar_scan_items VALUES(?)",(uid,))
            legacy.commit()
            self.assertEqual(1,audit(root,bridge).report['tasks']['issues']['claims'])
            legacy.executescript("DELETE FROM calendar_scan_items; UPDATE mappings SET state='deleted';")
            self.assertFalse(audit(root,bridge).ready)
            with self.db.tasks._connect() as db:
                db.execute('DELETE FROM todos WHERE id=?',(uid,))
            self.assertFalse(audit(root,bridge).ready)
            bridge.mock.call('reminder_delete',list_id=native['list_id'],reminder_id=native['reminder_id'])
            result = audit(root,bridge)
            self.assertEqual(1,result.report['tasks']['retired'])
            self.assertTrue(result.ready,result.report)

            with self.db.tasks._connect() as db:
                db.execute("INSERT INTO apple_completion_history VALUES (?, 'old','2026-12-01','{}')",(uid,))
            self.assertFalse(audit(root,bridge).ready)

    def test_calendar_occurrences_use_source_calendar_and_instance_not_title(self):
        from business.apple_migration import audit
        from business.eventkit.laboratory import fixture
        bridge = self.db.apple.bridge
        group, = bridge.call('calendars')['calendars']
        category = self.db.calendar.create_category(dict(name='Local',color='#228877'))
        rows = []
        for day in ('01','08'):
            fields = dict(title='Weekly',start_at=f'2026-12-{day}T10:00:00Z',end_at=f'2026-12-{day}T11:00:00Z')
            row = fixture('calendar','same-series',dict(**fields,recurrence=dict(frequency='weekly')))
            rows.append(row)
            event = self.db.calendar.create_event(dict(**fields,category_id=category['id']))
            self.db.calendar.apple_bind('item',event['id'],dict(apple_id=row['event_id'],source_id='mock',
                                                                 group_id=group['id'],native=row))
        self.db.calendar.apple_bind('category',category['id'],dict(apple_id=group['id'],source_id='mock'))
        original = bridge.call
        def call(op,**kw):
            if op=='events':
                return dict(events=rows,successful_calendar_ids=[group['id']],failed_calendar_ids=[])
            return original(op,**kw)
        with patch.object(bridge,'call',side_effect=call):
            result = audit(self.db.root,bridge)
            self.assertTrue(result.ready,result.report)
            self.assertEqual(2,result.report['calendar']['matched'])
            rows.pop()
            self.assertEqual(1,audit(self.db.root,bridge).report['calendar']['issues']['missingOrAmbiguous'])
            rows.append(rows[0])
            with self.assertRaisesRegex(ValueError,'重复'):
                audit(self.db.root,bridge)

    def test_offline_stage(self):
        from business.apple_migration import stage
        group = self.db.apple.bridge.call('reminder_lists')['lists'][0]
        self.db.apple.bridge.mock.call('reminder_upsert',list_id=group['id'],title='Before')
        native, = self.db.apple.bridge.call('reminders',list_ids=[group['id']])['reminders']
        inventory = dict(tasks=dict(groups={group['id']:group},items={native['reminder_id']:native}))
        category = self.db.tasks.create_category(dict(name='Old',color='#228877'))
        item = self.db.tasks.create_todo(dict(title='Before',category_id=category['id'],timezone='UTC',tags=['keep']))
        self.db.tasks.apple_bind('category',category['id'],dict(apple_id=group['id'],source_id='mock'))
        self.db.tasks.apple_bind('item',item['id'],dict(apple_id=native['reminder_id'],source_id='mock',group_id=group['id'],native=native))
        target = self.home/'candidate'
        self.assertEqual(dict(tasks=1,calendar=0),stage(self.db.root,target,inventory))
        self.assertEqual('Before',self.db.tasks.get_todo(item['id'])['title'])
        candidate = Business(target)
        self.addCleanup(candidate.apple.close)
        self.assertFalse(candidate.tasks.list_todos())
        row, = candidate.invoke('tasks','list_todos')
        self.assertEqual(['keep'],row['tags'])
        self.assertFalse(row['apple']['can_modify'])
        with self.assertRaises(ValueError):
            stage(self.db.root,target,inventory)
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET status='completed' WHERE id=?",(item['id'],))
        with self.assertRaises(ValueError):
            stage(self.db.root,self.home/'conflict',inventory)
        self.assertFalse((self.home/'conflict').exists())

    def test_migrate_briefing_link_without_copying_task_or_granting_write(self):
        from business import apple_migration as migration
        from business.apple_briefing import AppleBriefingAdapter, AdapterUnavailable
        uid, native = self.legacy_reminder()
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET source_type='briefing',source_key='private key',briefing_id='old',source_url='https://example.test' WHERE id=?",(uid,))
        review = migration.audit(self.db.root,self.db.apple.bridge)
        self.assertTrue(review.ready, review.report)
        self.assertEqual(1,review.report['tasks']['briefingLinks'])
        target = self.home/'candidate'
        migration.stage(self.db.root,target,review.inventory)
        candidate = Business(target,apple_native=True)
        self.addCleanup(candidate.meta.close)
        self.addCleanup(candidate.apple.close)
        adapter = AppleBriefingAdapter(candidate.apple,'tasks')
        with patch.object(candidate.apple,'submit',side_effect=AssertionError):
            before = adapter.get_todo(uid)
            self.assertEqual((native['title'],'old','https://example.test'),(before['title'],before['briefing_id'],before['source_url']))
            self.assertFalse(before['apple']['can_modify'])
            with self.assertRaises(PermissionError):
                adapter.update_todo(uid,dict(title='forbidden'))
            self.db.apple.bridge.mock.call('reminder_complete',reminder_id=native['reminder_id'],list_id=native['list_id'],completed=True)
            after, = adapter.find_briefing_sources(['private key'])
            self.assertEqual('completed',after['status'])
            self.assertEqual('completed',adapter.get_todo(uid)['status'])
            self.assertEqual(1,len(candidate.source_tasks()))
            with patch.object(candidate.apple,'mode',return_value='read'), self.assertRaises(AdapterUnavailable):
                adapter.get_todo(uid)
        documents = str(list(map(tuple,candidate.meta.execute('SELECT * FROM settings'))))
        for private in (native['title'],'private key',uid):
            self.assertNotIn(private,documents)
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET source_key=NULL WHERE id=?",(uid,))
        self.assertFalse(migration.audit(self.db.root,self.db.apple.bridge).ready)

    def test_migration_distinguishes_clock_aliases_from_actual_schedule_changes(self):
        from business.apple_migration import check_item
        uid, native = self.legacy_reminder()
        with self.db.tasks._connect() as db:
            local = dict(db.execute('SELECT * FROM todos WHERE id=?',(uid,)).fetchone())
        local.update(due_on='2026-01-05',due_time='10:00',remind_at='2026-01-05T10:00:00Z')
        apple = dict(native,timezone='GMT',due_on=local['due_on'],due_time=local['due_time'],
                     remind_at='2026-01-05T18:00:00+08:00')
        check_item('tasks',local,apple)
        with self.assertRaises(ValueError):
            check_item('tasks',local,dict(apple,timezone='Asia/Shanghai'))
        with self.assertRaises(ValueError):
            check_item('tasks',local,dict(apple,remind_at='2026-01-05T10:00:01Z'))
        with self.assertRaises(ValueError):
            check_item('tasks',dict(local,reminder_delivery='configured'),apple)
        local.update(due_on=None,due_time=None,remind_at=None)
        floating = dict(native,timezone='Asia/Shanghai',floating=True)
        check_item('tasks',local,floating)
        with self.assertRaises(ValueError):
            check_item('tasks',local,dict(floating,alarms=[{}]))

    def test_retirement_requires_local_device_identity_even_for_an_identical_source_suffix(self):
        import json,sqlite3
        from contextlib import closing
        from business import apple_migration as migration,peer_sync
        self.legacy_reminder()
        root,bridge = self.db.root,self.db.apple.bridge
        journal = peer_sync.invoke(self.db,'export','tasks','a'*64)
        self.assertEqual(len(journal['events']),1)
        self.assertFalse(migration.audit(root,bridge).ready)
        with closing(sqlite3.connect(root/'peer-devices.sqlite3')) as devices:
            devices.execute('CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT)')
            for label,ready in [('a',True),('b',False)]:
                with devices:
                    devices.execute("INSERT OR REPLACE INTO settings VALUES ('self',?)",(json.dumps(label*64),))
                before = (root/'peer-sync.sqlite3').read_bytes()
                review = migration.audit(root,bridge)
                self.assertEqual(review.ready,ready)
                if not ready:
                    self.assertEqual(1,review.report['tasks']['issues']['peerIdentity'])
                    with self.assertRaises(ValueError):
                        migration.stage(root,self.home/'wrong-owner',review.inventory)
                self.assertEqual(before,(root/'peer-sync.sqlite3').read_bytes())

    def test_retire_verified_replica_and_preserve_inert_extensions(self):
        import json, sqlite3
        from contextlib import closing
        from business import apple_migration as migration, peer_organizer_outbox, peer_organizer, peer_sync
        uid, native = self.legacy_reminder()
        bridge = self.db.apple.bridge
        peer_organizer_outbox.setup(self.db,'tasks')
        with self.db.tasks._connect() as db:
            key, = db.execute('SELECT key FROM peer_facts').fetchone()
            local = db.execute('SELECT * FROM todos').fetchone()
            value = peer_sync.encode(peer_organizer._source(local,'Local',True))
            db.execute("INSERT INTO peer_outbox(key,value) VALUES (?,?)",(key,value))
            db.execute("INSERT INTO apple_completion_history VALUES (?,?,?,?)",(uid,'old','2026-01-01',json.dumps(dict(native,reminder_id='old',due_on='2026-01-01',completed=True,completed_at='2026-01-01T10:00:00Z'))))
            db.execute("UPDATE todos SET reminder_delivery=?", (json.dumps(dict(primary=None,needs_reselect=False)),))
        result = migration.audit(self.db.root,bridge)
        self.assertTrue(result.ready,result.report)
        target = self.home/'stage'
        migration.stage(self.db.root,target,result.inventory)
        with closing(sqlite3.connect(target/'tasks.sqlite3')) as db:
            for table in ('peer_facts','peer_outbox','peer_dirty','apple_completion_history'):
                self.assertFalse(db.execute('SELECT * FROM '+table).fetchone())
        restored = Business(target,apple_native=True)
        self.addCleanup(restored.apple.close)
        self.addCleanup(restored.meta.close)
        task, = restored.source_tasks()
        self.assertEqual(1,task['apple']['history_count'])
        self.assertNotIn('reminder_delivery',task)
        with self.db.tasks._connect() as db:
            db.execute("UPDATE peer_outbox SET value='null'")
        self.assertFalse(migration.audit(self.db.root,bridge).ready)
        with self.assertRaises(ValueError):
            migration.stage(self.db.root,self.home/'unsafe',result.inventory)

    def test_orphan_yearly_event_is_quarantined_not_rebound(self):
        from business import apple_migration as migration
        from business.eventkit.laboratory import fixture
        import sqlite3
        from contextlib import closing
        bridge = self.db.apple.bridge
        group, = bridge.call('calendars')['calendars']
        category = self.db.calendar.create_category(dict(name='Local',color='#228877'))
        fields = dict(title='Private',start_at='2026-12-01T00:00:00Z',end_at='2026-12-02T00:00:00Z',all_day=True)
        row = fixture('calendar','old',dict(**fields,recurrence=dict(frequency='yearly')))
        uid = self.db.calendar.create_event(dict(**fields,category_id=category['id']))['id']
        self.db.calendar.apple_bind('category',category['id'],dict(apple_id=group['id'],source_id='mock'))
        self.db.calendar.apple_bind('item',uid,dict(apple_id=row['event_id'],source_id='mock',group_id=group['id'],native=row))
        result = migration.audit(self.db.root,bridge)
        self.assertTrue(result.ready,result.report)
        self.assertEqual(1,result.report['calendar']['quarantined'])
        target = self.home/'stage'
        migration.stage(self.db.root,target,result.inventory)
        with closing(sqlite3.connect(target/'projection.sqlite3')) as db:
            self.assertEqual(1,db.execute("SELECT COUNT(*) FROM settings WHERE key LIKE 'eventkit:quarantine:%'").fetchone()[0])
        with self.db.calendar._connect() as db:
            db.execute("UPDATE calendar_events SET title='Unsaved'")
        self.assertFalse(migration.audit(self.db.root,bridge).ready)

    def test_calendar_stage(self):
        from business.apple_migration import stage
        group = self.db.apple.bridge.call('calendars')['calendars'][0]
        payload = dict(title='Meeting',start_at='2026-12-12T10:00:00Z',end_at='2026-12-12T11:00:00Z')
        native = self.db.apple.bridge.mock.call('upsert',calendar_id=group['id'],**payload)['event']
        inventory = dict(calendar=dict(groups={group['id']:group},items={native['event_id']:native}))
        category = self.db.calendar.create_category(dict(name='Old',color='#228877'))
        item = self.db.calendar.create_event(dict(**payload,category_id=category['id']))
        self.db.calendar.apple_bind('category',category['id'],dict(apple_id=group['id'],source_id='mock'))
        self.db.calendar.apple_bind('item',item['id'],dict(apple_id=native['event_id'],source_id='mock',group_id=group['id'],native=native))
        with self.db.calendar._connect() as db:
            db.execute("UPDATE calendar_events SET source_type='briefing', source_key='calendar-key' WHERE id=?",(item['id'],))
        target = self.home/'candidate'
        self.assertEqual(dict(tasks=0,calendar=1),stage(self.db.root,target,inventory))
        candidate = Business(target)
        self.addCleanup(candidate.apple.close)
        self.assertFalse(candidate.calendar.list_events())
        row, = candidate.invoke('calendar','list_events',dict(start='2026-12-12T00:00:00Z',end='2026-12-13T00:00:00Z'))
        self.assertEqual('Meeting',row['title'])
        self.assertFalse(row['apple']['can_modify'])

        from business.apple_briefing import AppleBriefingAdapter
        adapter = AppleBriefingAdapter(candidate.apple,'calendar')
        self.assertEqual('Meeting',adapter.get_event(item['id'])['title'])
        found, = adapter.find_briefing_sources(['calendar-key'])
        self.assertEqual('Meeting',found['title'])
        self.assertFalse(found['apple']['can_modify'])

    def test_migration_retains_manual_briefing_targets_but_never_guesses_missing_ones(self):
        from business import apple_migration as migration
        from business.apple_briefing import AppleBriefingAdapter, AdapterUnavailable
        import sqlite3
        from contextlib import closing
        uid, native = self.legacy_reminder()
        with closing(sqlite3.connect(self.db.root/'briefing.sqlite3')) as db, db:
            db.execute('CREATE TABLE briefing_actions(entity_key TEXT,kind TEXT,target_id TEXT,updated_at TEXT)')
            db.executemany("INSERT INTO briefing_actions(entity_key,kind,target_id,updated_at) VALUES (?, 'todo', ?, 'now')",
                           [('one',uid),('two','missing')])
        review = migration.audit(self.db.root,self.db.apple.bridge)
        self.assertEqual(1,review.report['tasks']['briefingLinks'])
        target = self.home/'candidate'
        migration.stage(self.db.root,target,review.inventory)
        candidate = Business(target,apple_native=True)
        self.addCleanup(candidate.meta.close)
        self.addCleanup(candidate.apple.close)
        adapter = AppleBriefingAdapter(candidate.apple,'tasks')
        self.assertEqual(native['title'],adapter.get_todo(uid)['title'])
        with self.assertRaises(AdapterUnavailable):
            adapter.get_todo('missing')

    def mac(self):
        db = Business(self.home/'mac'/'business', apple_native=True)
        self.addCleanup(db.meta.close)
        self.addCleanup(db.apple.close)
        return db

    def test_mac_reminder_alarm_intent_survives_edits_and_restart(self):
        mac = self.mac()
        def write(method, **args):
            return mac.invoke('tasks', method, args, str(uuid4()))
        at = '2026-12-03T08:45:00Z'
        task = write('create_todo', payload=dict(title='Alarm', due_on='2026-12-03',
                     due_time='09:00', repeat_frequency='daily', alarms=[dict(absolute=at)]))
        self.assertEqual(task['remind_at'], at)
        self.assertEqual(task['alarms'], [dict(absolute=at, offset=0)])
        renamed = write('update_todo', todo_id=task['id'], payload=dict(title='Renamed'))
        self.assertEqual(renamed['alarms'], task['alarms'])
        mac.apple.close()
        mac = self.mac()
        saved, = mac.invoke('tasks', 'list_todos')
        self.assertEqual((saved['title'], saved['alarms']), ('Renamed', task['alarms']))
        advanced = write('complete_todo', todo_id=saved['id'], completed=True)
        self.assertEqual(advanced['due_on'], '2026-12-04')
        self.assertEqual(advanced['alarms'], saved['alarms'])
        relative = write('update_todo', todo_id=advanced['id'], payload=dict(alarms=[dict(offset=-900)]))
        self.assertIsNone(relative['remind_at'])
        self.assertEqual(relative['alarms'], [dict(offset=-900)])
        cleared = write('update_todo', todo_id=relative['id'], payload=dict(alarms=[]))
        self.assertEqual(cleared['alarms'], [])
        row, = mac.apple.bridge.call('reminders', list_ids=['mock-reminders'])['reminders']
        self.assertEqual(row['alarm_count'], 0)

    def test_mac_tool_reminder_writes_and_clears_one_native_alarm(self):
        mac = self.mac()
        at = '2026-12-03T08:45:00Z'
        task = mac.invoke('tasks', 'create_todo', dict(payload=dict(title='Tool', remind_at=at)), str(uuid4()))
        self.assertEqual(task['alarms'], [dict(absolute=at, offset=0)])
        row, = mac.apple.bridge.call('reminders', list_ids=['mock-reminders'])['reminders']
        self.assertEqual(row['alarm_count'], 1)
        cleared = mac.invoke('tasks', 'update_todo', dict(todo_id=task['id'], payload=dict(remind_at=None)), str(uuid4()))
        self.assertEqual(cleared['alarms'], [])
        self.assertIsNone(cleared['remind_at'])

    def test_mac_alarm_readback_rejects_lost_or_missing_notification(self):
        from business.apple_fields import confirmed
        at = '2026-12-03T08:45:00Z'
        before = dict(alarms=[dict(absolute=at, offset=0)], alarm_count=1, remind_at=at)
        lost = dict(title='Edited', alarms=[], alarm_count=0, remind_at=None)
        self.assertFalse(confirmed('tasks', dict(expected_snapshot=before, title='Edited'), lost))
        self.assertFalse(confirmed('tasks', dict(remind_at=at), dict(lost, remind_at=at)))
        self.assertFalse(confirmed('tasks', dict(remind_at=None), dict(before, remind_at=None)))

    def test_calendar_restart_requires_scoped_refresh_and_rejects_old_edits(self):
        original = self.mac()
        schedule = dict(title='Restart fixture', start_at='2026-12-03T09:00:00Z',
                        end_at='2026-12-03T10:00:00Z')
        event = original.invoke('calendar', 'create_event', schedule, str(uuid4()))
        original.apple.close()
        current = self.mac()
        with self.assertRaisesRegex(ValueError, '项目或权限已变化'):
            current.invoke('calendar', 'get_event', {'id':event['id']})
        query = dict(start=schedule['start_at'], end=schedule['end_at'], category_id=event['category_id'])
        row, = current.invoke('calendar', 'list_events', query)
        self.assertEqual(row['id'], event['id'])
        self.assertEqual(current.invoke('calendar', 'get_event', {'id':row['id']})['title'], schedule['title'])
        current.invoke('calendar', 'update_event', dict(id=row['id'], patch=dict(title='Updated fixture')), str(uuid4()))
        with self.assertRaisesRegex(ValueError, '项目或权限已变化'):
            current.invoke('calendar', 'get_event', {'id':row['id']})

    def test_mac_subtasks_are_local_extensions_of_a_versioned_reminder(self):
        db = self.mac()
        def create(parent, title, op=None):
            return db.invoke('tasks','add_subtask',dict(parent_id=parent['id'],payload=dict(title=title)),op or str(uuid4()))
        root = db.invoke('tasks','create_todo',{'payload':dict(title='Private Apple title')},str(uuid4()))
        op = str(uuid4())
        child = create(root,'Local step',op)
        with self.assertRaises(ValueError):
            create(root,'Duplicate',op)
        grandchild = create(child,'Nested step')
        self.assertEqual(grandchild['parent_id'],child['id'])
        with self.assertRaises(ValueError):
            db.source_delete(domain='tasks',uid=root['id'],operation_id=str(uuid4()))
        db.invoke('tasks','complete_todo',dict(todo_id=child['id'],completed=True),str(uuid4()))
        with self.assertRaises(ValueError):
            db.invoke('tasks','update_todo',dict(todo_id=child['id'],payload=dict(title='Stale')),str(uuid4()))
        db.invoke('tasks','update_todo',dict(todo_id=root['id'],payload=dict(title='Renamed Apple title')),str(uuid4()))
        db.apple.close()
        db = self.mac()
        parent,child,grandchild = db.source_tasks()
        self.assertEqual((parent['title'],parent['progress_completed'],parent['status']),('Renamed Apple title',1,'todo'))
        self.assertEqual(child['parent_id'],parent['id'])
        self.assertEqual(grandchild['parent_id'],child['id'])
        self.assertEqual(len(db.apple.bridge.call('reminders',list_ids=[db.apple.handles[parent['id']][2]['list_id']])['reminders']),1)
        self.assertNotIn('Apple title',str([r[0] for r in db.meta.execute('SELECT document FROM settings')]))
        self.assertFalse((db.root/'tasks.sqlite3').exists())
        args=dict(domain='tasks',uid=grandchild['id'],operation_id=str(uuid4()))
        plan = db.source_delete(**args)
        self.assertTrue(plan['local_subtask'])
        db.source_delete(**args,snapshot=plan['snapshot'])
        self.assertEqual(len(db.source_tasks()),2)
        db.apple_source('select','tasks',group=parent['category_id'],access='read')
        with self.assertRaises(PermissionError):
            create(parent,'Denied')
        with self.assertRaises(PermissionError):
            db.invoke('tasks','complete_todo',dict(todo_id=child['id'],completed=False),str(uuid4()))
        self.assertFalse(db.source_tasks()[1]['apple']['can_modify'])

    def test_mac_manual_briefing_links_survive_restart(self):
        db = self.mac()
        source = dict(source='elearning',account_id='test',items=[
            dict(id='one',source_id='assignment',title='Homework',occurred_at='2026-11-05T01:00:00Z',
                 snippet='Summary',payload=dict(resource_type='assignment',course_id='12',due_at='2026-11-06T15:59:00Z'))],
            cursors=dict(until='2026-11-05T02:00:00Z'))
        draft = dict(title='Homework report',body='One assignment',items=[dict(source_item_id='one',section='action',score=80)])
        item = db.briefing.run_pipeline(briefing_date='2026-11-05',sources=[source],draft=draft,run_at='2026-11-05T02:00:00Z')['items'][0]
        self.assertEqual(db.source_tasks(),[])
        for kind,fields in [('todo',{}),('calendar',dict(start_at='2026-11-06T10:00:00Z',end_at='2026-11-06T11:00:00Z'))]:
            receipt = db.briefing.update_action(item.id,dict(operation='create',kind=kind,**fields))
            self.assertEqual(receipt['state'],'succeeded',receipt['error'])
            if kind=='todo':
                db.invoke('tasks','complete_todo',dict(todo_id=db.source_tasks()[0]['id'],completed=True),str(uuid4()))
            db.apple.close()
            db = self.mac()
            after = db.briefing.update_action(item.id,dict(operation='create',kind=kind))
            self.assertEqual(after['target_id'],receipt['target_id'])
            self.assertEqual(after['business']['title'],'Homework')
            if kind=='todo':
                self.assertEqual(after['business']['status'],'completed')
        self.assertEqual(len(db.source_tasks()),1)
        self.assertEqual(len(db.apple.rows('calendar',dict(start='2026-11-06T00:00:00Z',end='2026-11-07T00:00:00Z'))),1)
        self.assertFalse((db.root/'calendar.sqlite3').exists())

    def test_local_inventory_is_read_only_and_distinguishes_extensions(self):
        from business.apple_migration import local_inventory
        parent = self.db.tasks.create_todo(dict(title='Private'))
        self.db.tasks.add_subtask(parent['id'],dict(title='Child'))
        self.db.tasks.apple_bind('item',parent['id'],dict(native=dict(completed=False)))
        path = self.db.root/'tasks.sqlite3'
        before = path.read_bytes()
        report = local_inventory(self.db.root)
        self.assertEqual((report['tasks']['bound'],report['tasks']['unbound'],report['tasks']['subtasks']),(1,1,1))
        self.assertNotIn('Private',str(report))
        self.assertEqual(path.read_bytes(),before)

    def test_candidate_retains_hierarchy_without_copying_bound_children(self):
        from business import apple_migration as migration
        parent, reminder = self.legacy_reminder()
        bridge = self.db.apple.bridge
        category = self.db.tasks.get_todo(parent)['category_id']
        native = bridge.mock.call('reminder_upsert',list_id=reminder['list_id'],title='Apple child')['reminder']
        child = self.db.tasks.create_todo(dict(title=native['title'],timezone='UTC'))
        with self.db.tasks._connect() as db:
            db.execute('UPDATE todos SET parent_id=?,category_id=? WHERE id=?',(parent,category,child['id']))
        self.db.tasks.apple_bind('item',child['id'],dict(apple_id=native['reminder_id'],source_id='mock',group_id=reminder['list_id'],native=native))
        review = migration.audit(self.db.root,bridge)
        self.assertTrue(review.ready, review.report)
        target = self.home/'candidate'
        self.assertEqual(migration.stage(self.db.root,target,review.inventory)['tasks'],2)
        self.assertEqual(self.db.tasks.get_todo(child['id'])['parent_id'],parent)
        db = Business(target,apple_native=True)
        self.addCleanup(db.meta.close)
        self.addCleanup(db.apple.close)
        rows = db.source_tasks()
        root = next(r for r in rows if r['title']==reminder['title'])
        sub = next(r for r in rows if r['title']=='Apple child')
        self.assertEqual(sub['parent_id'],root['id'])
        self.assertEqual(root['subtask_count'],1)
        self.assertEqual(sub['source_type'],'apple_reminder')
        self.assertNotIn('Apple child',str([r[0] for r in db.meta.execute('SELECT document FROM settings')]))
        with self.assertRaises(ValueError):
            db.source_delete(domain='tasks',uid=root['id'],operation_id=str(uuid4()))

    def test_mac_category_colors_follow_eventkit_even_after_refresh(self):
        db = self.mac()
        bridge = db.apple.bridge
        call = bridge.call
        colors = {'lists':'#34c759','calendars':'#FF383C'}

        def colored(op, **args):
            response = call(op, **args)
            for key, color in colors.items():
                if key in response:
                    first, = response[key]
                    first['color'] = color
                    response[key].append(dict(first, id='second', color='#AB12EF'))
            return response

        with patch.object(bridge, 'call', side_effect=colored):
            for domain, key in [('tasks','lists'),('calendar','calendars')]:
                def palette():
                    return [row['color'] for row in db.invoke(domain,'categories')]
                self.assertEqual(palette(), [colors[key],'#AB12EF'])
                for color, expected in [('#FF9500','#FF9500'), (None,'#5080CA'), ('red;','#5080CA')]:
                    colors[key] = color
                    db.apple.revisions[domain] += 1
                    self.assertEqual(palette(), [expected,'#AB12EF'])

    def test_mac_uses_system_defaults_without_local_organizer_stores(self):
        db = self.mac()
        task = db.invoke('tasks','create_todo',{'payload':{'title':'Default reminder'}},str(uuid4()))
        event = db.invoke('calendar','create_event',dict(title='Default event',start_at='2026-12-12T10:00:00Z',end_at='2026-12-12T11:00:00Z'),str(uuid4()))
        for domain,row in [('tasks',task),('calendar',event)]:
            group, = db.invoke(domain,'categories')
            self.assertTrue(group['apple']['default'])
            self.assertEqual(group['id'],row['category_id'])
            self.assertTrue(row['apple']['direct'])
            self.assertFalse((db.root/(domain+'.sqlite3')).exists())
            with self.assertRaises((ValueError, PermissionError)):
                db.apple_source('default',domain,group='local')
            with self.assertRaises(PermissionError):
                db.invoke(domain,'create_category',{'name':'Local'},str(uuid4()))
        db.invoke('tasks','complete_todo',dict(todo_id=task['id'],completed=True),str(uuid4()))
        self.assertEqual('completed',db.source_tasks()[0]['status'])
        self.assertFalse([r for r in db.records() if r['kind'] in ('task','event')])
        self.assertFalse((db.root/'tasks.sqlite3').exists())

    def test_mac_never_falls_back_or_prompts_from_create(self):
        db = self.mac()
        for domain,method,args in [('calendar','create_event',dict(title='Test')),('tasks','create_todo',{'payload':dict(title='Test')})]:
            for status in ('denied','not_determined','write_only'):
                with patch.object(db.apple.bridge,'call',return_value={'authorization':status}) as calls:
                    with self.assertRaises(PermissionError):
                        db.invoke(domain,method,args,str(uuid4()))
                    self.assertTrue(all(c.args[0].endswith('status') for c in calls.call_args_list))
            self.assertFalse((db.root/(domain+'.sqlite3')).exists())
        with self.assertRaises(PermissionError):
            db.invoke('tasks','create_todo',{'payload':dict(title='Local',category_id='legacy')},str(uuid4()))
        with self.assertRaises(PermissionError):
            db.write(dict(id=str(uuid4()),kind='task'),0)

    def test_mac_permission_limits_and_system_default_not_first(self):
        db = self.mac()
        bridge = db.apple.bridge
        original = bridge.call
        def call(op,**kwargs):
            result = original(op,**kwargs)
            if op == 'reminder_lists':
                result['lists'].insert(0,dict(result['lists'][0],id='first',title='Not default'))
            return result
        with patch.object(bridge,'call',side_effect=call):
            row = db.invoke('tasks','create_todo',{'payload':dict(title='Default')},str(uuid4()))
            self.assertEqual('mock-reminders',db.apple.handles[row['id']][2]['list_id'])
            db.apple_source('select','tasks',group=row['category_id'],access='read')
            with self.assertRaises(PermissionError):
                db.invoke('tasks','create_todo',{'payload':dict(title='No fallback')},str(uuid4()))
            with self.assertRaises(PermissionError):
                db.invoke('tasks','complete_todo',dict(todo_id=db.apple.rows('tasks',{'category_id':row['category_id']})[0]['id']),str(uuid4()))
            self.assertFalse((db.root/'tasks.sqlite3').exists())

    def test_desktop_upgrade_reads_only_unbound_local_rows_without_writing_or_notifying(self):
        import json,subprocess
        root = self.db.root
        todo = self.db.tasks.create_todo(dict(title='Synthetic retained task',due_on='2026-12-03'))
        event = self.db.calendar.create_event(dict(title='Synthetic retained event',
                   start_at='2026-12-03T09:00:00Z',end_at='2026-12-03T10:00:00Z'))
        paths = [root/(name+'.sqlite3') for name in ('tasks','calendar')]
        worker = Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary/business/worker.py'
        requests = [
            ('invoke',dict(domain='tasks',method='list_todos')),
            ('invoke',dict(domain='calendar',method='get_event',arguments=dict(id=event['id']))),
            ('invoke',dict(domain='tasks',method='get_todo',arguments=dict(todo_id=todo['id']))),
            ('source_tasks',{}),
            ('apple_source',dict(action='range',domain='calendar',start='2026-12-03T00:00:00Z',end='2026-12-04T00:00:00Z')),
            ('invoke',dict(domain='tasks',method='categories')),
            ('due_reminders',{}),('channel_reminders_due',{}),
            ('invoke',dict(domain='tasks',method='complete_todo',arguments=dict(todo_id=todo['id']))),
            ('invoke',dict(domain='calendar',method='update_event',arguments=dict(id=event['id'],patch={'title':'wrong'}))),
            ('archive',dict(record_id=todo['id'],expected_revision=1,archived=True)),
            ('local_delete_prepare',dict(domain='tasks',id=todo['id'])),
            ('peer_sync',dict(domain='tasks',op='export',localOrigin='a'*64)),
        ]
        data = ''.join(json.dumps(dict(id=i,action=a,input=v))+'\n' for i,(a,v) in enumerate(requests))
        for mixed in (False,True):
            if mixed:
                self.legacy_reminder()
            before = [path.read_bytes() for path in paths]
            result = subprocess.run([sys.executable,'-B',str(worker),str(root),'--mac-eventkit'],
                input=data,capture_output=True,text=True,timeout=20,check=True)
            responses = [json.loads(line) for line in result.stdout.splitlines()]
            self.assertEqual(len(responses),len(requests))
            self.assertEqual([True]*8+[False]*5,[r['ok'] for r in responses],responses)
            tasks,one_event,one_task,visible,days,groups,due,channels = [r['value'] for r in responses[:8]]
            self.assertEqual([todo['id']],[r['id'] for r in tasks])
            self.assertEqual(tasks,visible)
            self.assertEqual(one_task['id'],todo['id'])
            self.assertEqual(one_event['id'],event['id'])
            self.assertEqual([event['id']],[r['id'] for r in days['rows']])
            for r in (one_task,one_event):
                self.assertTrue(r['apple']['legacy_local'])
                self.assertFalse(r['apple']['can_modify'] or r['apple']['can_delete'])
                self.assertNotIn('reminder_delivery',r)
            self.assertIn(one_task['category_id'],[g['id'] for g in groups])
            self.assertFalse(due or channels)
            self.assertEqual(before,[path.read_bytes() for path in paths])

    def test_legacy_view_without_apple_permission_hides_snapshots_and_skips_background(self):
        from business.apple_archive import DesktopArchive
        row = self.db.tasks.create_todo(dict(title='Local',due_on='2026-12-03'))
        other = self.db.tasks.create_todo(dict(title='Snapshot'))
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET source_type='apple_reminder' WHERE id=?",(other['id'],))
        mac = Business(self.db.root,apple_native=True)
        self.addCleanup(mac.apple.close)
        self.addCleanup(mac.meta.close)
        desktop = DesktopArchive(mac)
        with patch.object(mac.apple.bridge,'call',return_value={'authorization':'denied'}) as calls:
            task, = desktop.invoke('tasks','list_todos')
            self.assertEqual(task['id'],row['id'])
            self.assertEqual(task['apple']['authorization'],'denied')
            self.assertFalse(desktop.invoke('tasks','list_todos',dict(category_id='legacy-local:tasks',
                                                                      start='2026-12-04',end='2026-12-05')))
            self.assertEqual(desktop.source_tasks()[0]['id'],row['id'])
            view = desktop.range('tasks','range',start='2026-12-03',end='2026-12-04')
            self.assertEqual([r['id'] for r in view['rows']],[row['id']])
            self.assertEqual(view['authorization'],'denied')
            with self.assertRaises(PermissionError):
                desktop.invoke('tasks','get_todo',dict(todo_id=other['id']))
            self.assertFalse(mac.due_reminders() or mac.channel_reminders_due())
            self.assertTrue(all(c.args[0]=='reminder_status' for c in calls.call_args_list))

    def test_mac_legacy_rows_are_preserved_not_mixed(self):
        item = self.db.tasks.create_todo(dict(title='Old local'))
        before = (self.db.root/'tasks.sqlite3').read_bytes()
        mac = Business(self.db.root,apple_native=True)
        self.addCleanup(mac.apple.close)
        self.addCleanup(mac.meta.close)
        self.assertNotIn(item['id'],[r['id'] for r in mac.records()])
        self.assertEqual(1,mac.apple_source('state','tasks')['legacy']['stored'])
        self.assertFalse(mac.invoke('tasks','list_todos'))
        with self.assertRaises(PermissionError):
            mac.invoke('tasks','complete_todo',dict(todo_id=item['id']),str(uuid4()))
        self.assertEqual(before,(self.db.root/'tasks.sqlite3').read_bytes())
        self.assertEqual('todo',self.db.tasks.get_todo(item['id'])['status'])

    def test_mac_missing_calendar_default_and_revoked_writes_do_not_fall_back(self):
        db = self.mac()
        bridge = db.apple.bridge
        original = bridge.call
        payload = dict(title='Default event',start_at='2026-12-12T10:00:00Z',end_at='2026-12-12T11:00:00Z')
        def missing(op,**kwargs):
            result = original(op,**kwargs)
            if op == 'calendars':
                result['default_id'] = ''
                result['default_source_id'] = ''
            return result
        with patch.object(bridge,'call',side_effect=missing):
            with self.assertRaisesRegex(PermissionError,'默认'):
                db.invoke('calendar','create_event',payload,str(uuid4()))
        row = db.invoke('calendar','create_event',payload,str(uuid4()))
        with patch.object(bridge,'call',return_value={'authorization':'denied'}) as calls:
            with self.assertRaisesRegex(PermissionError,'未执行'):
                db.invoke('calendar','update_event',dict(id=row['id'],patch={'title':'Forbidden'}),str(uuid4()))
            self.assertTrue(all(c.args[0]=='status' for c in calls.call_args_list))
        db.apple_source('state','calendar')
        event, = db.invoke('calendar','list_events',dict(start=payload['start_at'],end=payload['end_at']))
        self.assertEqual('Default event',event['title'])
        self.assertFalse((db.root/'calendar.sqlite3').exists())

    def test_mac_honors_existing_opt_out_and_keeps_migration_pending(self):
        db = self.mac()
        group, = db.invoke('tasks','categories')
        db.apple_source('select','tasks',group=group['id'],access='off')
        restored = self.mac()
        self.assertFalse(restored.invoke('tasks','categories'))
        with self.assertRaises(PermissionError):
            restored.invoke('tasks','create_todo',{'payload':{'title':'Not connected'}},str(uuid4()))
        record = dict(id=str(uuid4()),kind='task')
        restored.migrate([record])
        self.assertIsNone(restored.meta.execute('SELECT 1 FROM migration WHERE id=?',(record['id'],)).fetchone())
        self.assertFalse((db.root/'tasks.sqlite3').exists())
        self.assertFalse(restored.due_reminders())
        self.assertFalse(restored.channel_reminders_due())

    def test_mode_selections_survive_same_group_and_upgrade(self):
        import json
        group = self.connect()
        saved = self.db.apple.selected('tasks')
        with self.db.meta:
            self.db.meta.execute("DELETE FROM settings WHERE key LIKE 'eventkit:%'")
            self.db.meta.execute("INSERT INTO settings VALUES ('eventkit:tasks',?)", (json.dumps(saved),))
        with patch.object(self.db.apple,'mode',return_value='read'):
            self.assertFalse(self.db.apple.selected('tasks'))
            self.db.apple_source('select','tasks',group=group,access='read')
            self.assertEqual('read',self.db.apple.selected('tasks')[group]['access'])
        self.assertEqual(saved,self.db.apple.selected('tasks'))
        self.db.apple_source('select','tasks',group=group,access='off')
        self.assertFalse(self.db.apple.selected('tasks'))
        with patch.object(self.db.apple,'mode',return_value='read'):
            self.assertIn(group,self.db.apple.selected('tasks'))

    def test_default_is_explicit_writable_and_scoped(self):
        for domain in ('tasks','calendar'):
            group = self.connect(domain,'read')
            with self.assertRaises(PermissionError):
                self.db.apple_source('default',domain,group=group)
            self.connect(domain)
            self.assertFalse(self.db.apple.groups(domain)[0]['apple'].get('default'))
            self.db.apple_source('default',domain,group=group)
            reopened = Business(self.db.root)
            try:
                self.assertTrue(reopened.apple.groups(domain)[0]['apple']['default'])
            finally:
                reopened.apple.close()
                reopened.meta.close()
            with patch.object(self.db.apple,'mode',return_value='read'):
                self.assertFalse(self.db.apple.groups(domain))
            for access in ('off','read'):
                with self.assertRaisesRegex(PermissionError,'默认'):
                    self.db.apple_source('select',domain,group=group,access=access)
            with patch.object(self.db.apple.bridge,'call',return_value={'authorization':'denied'}):
                with self.assertRaises(PermissionError):
                    self.db.apple_source('default',domain,group=group)
                self.db.apple_source('default',domain,group='local')
                self.db.apple_source('select',domain,group=group,access='off')

    def test_observer_only_signals_changes_and_stops_on_disconnect(self):
        import threading
        apple = self.db.apple
        started, stopped = threading.Event(), threading.Event()
        def watch(changed,stop_event,kind):
            if kind == 'reminder':
                changed()
                started.set()
                if stop_event.wait(4):
                    stopped.set()
        with patch.object(apple.bridge,'watch',side_effect=watch) as observer:
            group = self.connect()
            self.db.source_tasks()
            observer.assert_not_called()
            with patch.object(apple,'mode',return_value='daily'), patch('sys.platform','darwin'):
                group = self.connect()
                before = apple.groups('tasks')[0]['apple']['revision']
                self.db.source_tasks()
                self.assertTrue(started.wait(2))
                after = apple.groups('tasks')[0]['apple']['revision']
                self.assertNotEqual(before,after)
                self.db.source_tasks()
                observer.assert_called_once()
                self.db.apple_source('select','tasks',group=group,access='off')
                self.assertTrue(stopped.wait(2))

    def test_two_domain_rehearsal_preserves_original_and_rolls_back(self):
        from business import apple_cutover as cutover, apple_migration as migration
        uid, _ = self.legacy_reminder()
        with self.db.tasks._connect() as db:
            db.execute("UPDATE todos SET status='completed', completed_at='2026-12-01' WHERE id=?",(uid,))
        root, bridge = self.db.root,self.db.apple.bridge
        group = bridge.call('calendars')['calendars'][0]
        payload = dict(title='Meeting',start_at='2026-12-12T10:00:00Z',end_at='2026-12-12T11:00:00Z')
        native = bridge.mock.call('upsert',calendar_id=group['id'],**payload)['event']
        category = self.db.calendar.create_category(dict(name='Old',color='#228877'))
        item = self.db.calendar.create_event(dict(**payload,category_id=category['id']))
        self.db.calendar.apple_bind('category',category['id'],dict(apple_id=group['id'],source_id='mock'))
        self.db.calendar.apple_bind('item',item['id'],dict(apple_id=native['event_id'],source_id='mock',group_id=group['id'],native=native))
        self.db.meta.close()
        before = cutover.tree(root)
        review = migration.audit(root,bridge)
        conflict, = review.report['tasks']['completion']
        self.assertFalse(review.ready)
        token = cutover.prepare(root,bridge,[conflict['token']])
        self.assertEqual(before,cutover.tree(root))
        cutover.switch(root,bridge,token)
        self.assertEqual(before,cutover.tree(root.parent/'.apple-cutover'/'other'))
        candidate = Business(root)
        try:
            task, = candidate.source_tasks()
            event, = candidate.invoke('calendar','list_events',dict(start='2026-12-12T00:00:00Z',end='2026-12-13T00:00:00Z'))
            self.assertEqual(('todo',['keep']),(task['status'],task['tags']))
            self.assertEqual('Meeting',event['title'])
            self.assertFalse(task['apple']['can_modify'] or event['apple']['can_modify'])
        finally:
            candidate.apple.close()
            candidate.meta.close()
        cutover.rollback(root,token)
        self.assertEqual(before,cutover.tree(root))
        self.assertEqual('completed',self.db.tasks.get_todo(uid)['status'])

    def test_mode_switch_never_reads_real_sources(self):
        self.connect()
        (self.home/'alcor-dev.json').write_text('{"reminders":"read"}')
        with patch.object(self.db.apple.bridge,'_native',side_effect=AssertionError('unexpected EventKit call')):
            self.assertFalse(self.db.source_tasks())
            self.assertFalse(self.db.apple.selected('tasks'))

    def test_complete(self):
        group = self.connect()
        item = self.write('create_todo', {'payload':dict(category_id=group,title='only in EventKit')})
        args = dict(todo_id=item['id'], completed=True)
        done = self.write('complete_todo', args)
        self.assertEqual('completed', done['status'])
        self.assertFalse(self.db.tasks.list_todos())
        self.assertNotIn(b'only in EventKit', (self.db.root/'projection.sqlite3').read_bytes())
        with self.assertRaises(ValueError):
            self.write('complete_todo', args)
        self.db.apple.close()
        self.db = Business(self.db.root)
        row, = self.db.invoke('tasks','list_todos')
        self.assertEqual('completed',row['status'])
        reopened = self.write('complete_todo', dict(todo_id=row['id'],completed=False))
        self.assertEqual('todo',reopened['status'])
        self.assertFalse(self.db.tasks.apple_operations())

    def test_recurrence(self):
        group = self.connect()
        task = self.write('create_todo',{'payload':dict(category_id=group,title='Week',due_on='2026-12-12',repeat_frequency='weekly')})
        args = dict(todo_id=task['id'],completed=True)
        saved = self.write('complete_todo',args)
        self.assertEqual('2026-12-19', saved['due_on'])
        self.assertEqual('todo', saved['status'])
        with self.assertRaises(ValueError):
            self.write('complete_todo',args)

    def test_calendar(self):
        group = self.connect('calendar')
        payload = dict(category_id=group,title='Event',start_at='2026-12-12T10:00:00Z',end_at='2026-12-12T11:00:00Z')
        saved = self.write('create_event',payload,'calendar')
        row, = self.db.invoke('calendar','list_events',dict(start='2026-12-12T00:00:00Z',end='2026-12-13T00:00:00Z'))
        self.assertEqual(saved['id'],row['id'])
        updated = self.write('update_event',dict(id=row['id'],patch={'title':'Changed'}),'calendar')
        self.assertEqual('Changed',updated['title'])
        self.assertFalse(self.db.calendar.list_events())
        with self.assertRaises(PermissionError):
            self.write('delete_event',dict(id=updated['id']),'calendar')

    def test_permission_checks_are_silent_and_dismissal_is_per_domain(self):
        bridge = self.db.apple.bridge
        with patch.object(bridge,'call',return_value={'authorization':'not_determined'}) as calls:
            initial = self.db.apple_source('state','tasks')
            self.assertEqual('not_determined',initial['authorization'])
            self.assertEqual('mock',initial['mode'])
            self.assertFalse(initial['dismissed'])
            self.db.apple_source('dismiss','tasks')
            self.assertTrue(self.db.apple_source('state','tasks')['dismissed'])
            self.assertFalse(self.db.apple_source('state','calendar')['dismissed'])
            self.assertTrue(all(c.args[0] in ('reminder_status','status') for c in calls.call_args_list))
        with patch.object(bridge,'call',return_value={'authorization':'denied'}) as calls:
            self.assertEqual('denied',self.db.apple_source('authorize','calendar')['authorization'])
            calls.assert_called_once_with('status')
        with patch.object(bridge,'call',side_effect=[{'authorization':'not_determined'},
                {'authorization':'full_access'},{'lists':[]}]) as calls:
            result = self.db.apple_source('authorize','tasks')
            self.assertEqual('full_access',result['authorization'])
            self.assertEqual({},result['selected'])
            self.assertEqual(['reminder_status','reminder_request_access','reminder_lists'],[c.args[0] for c in calls.call_args_list])

    def test_privacy_settings_fixed_destinations_and_no_mock_launch(self):
        with patch('subprocess.run') as launch, patch('sys.platform','darwin'), \
                patch.object(self.db.apple.bridge,'call',return_value={'authorization':'denied'}):
            with self.assertRaises(PermissionError):
                self.db.apple_source('privacy','tasks')
            launch.assert_not_called()
            with patch.object(self.db.apple,'mode',return_value='daily'):
                for domain, pane in [('tasks','Reminders'),('calendar','Calendars')]:
                    self.db.apple_source('privacy',domain)
                    self.assertEqual(['/usr/bin/open','x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_'+pane],
                                     launch.call_args.args[0])
                with self.assertRaises(ValueError):
                    self.db.apple_source('privacy','invalid')
                self.assertEqual(2,launch.call_count)

    def test_revocation_keeps_local_calendar_data_and_blocks_writes(self):
        self.connect('calendar')
        self.connect()
        dates = dict(start='2026-12-01T00:00:00Z',end='2026-12-31T00:00:00Z')
        self.db.calendar.create_event(dict(title='Local event',start_at='2026-12-12T10:00:00Z',end_at='2026-12-12T11:00:00Z'))
        self.db.tasks.create_todo(dict(title='Local todo',due_on='2026-12-12',timezone='UTC'))
        with patch.object(self.db.apple.bridge,'call',return_value={'authorization':'denied'}) as calls:
            for domain, bounds, expected in [('calendar',dates,'Local event'),('tasks',dict(start='2026-12-01',end='2026-12-31'),'Local todo')]:
                result = self.db.apple_source('range',domain,**bounds)
                self.assertEqual(expected,result['rows'][0]['title'])
                self.assertEqual('denied',result['authorization'])
            self.assertEqual(['status','reminder_status'],[c.args[0] for c in calls.call_args_list])

        restored = self.db.apple_source('range','calendar',**dates)
        self.assertEqual('full_access',restored['authorization'])
        self.assertEqual(['Local event'],[row['title'] for row in restored['rows']])

    def test_partial_range_keeps_local_rows_without_masking_tool_failures(self):
        group = self.connect()
        self.db.tasks.create_todo(dict(title='Local',due_on='2026-12-12',timezone='UTC'))
        self.write('create_todo',{'payload':dict(category_id=group,title='Apple',due_on='2026-12-12',timezone='UTC')})
        dates = dict(start='2026-12-01',end='2026-12-31')
        view = self.db.apple_source('range','tasks',**dates)
        self.assertEqual({'Apple','Local'},{row['title'] for row in view['rows']})
        with patch.object(self.db.apple.bridge,'call',side_effect=RuntimeError('sensitive native error')):
            partial = self.db.apple_source('range','tasks',**dates)
            self.assertEqual(['Local'],[row['title'] for row in partial['rows']])
            self.assertIn('提醒事项',partial['warning'])
            self.assertNotIn('sensitive',partial['warning'])
            with self.assertRaises(RuntimeError):
                self.db.invoke('tasks','list_todos',dates)

    def test_revocation_recovery_and_no_false_success(self):
        group = self.connect()
        item = self.write('create_todo',{'payload':dict(category_id=group,title='Once')})
        args = dict(todo_id=item['id'],completed=True)
        bridge = self.db.apple.bridge
        original = bridge.call
        with patch.object(bridge,'call',return_value={'authorization':'denied'}):
            with self.assertRaisesRegex(PermissionError,'提醒事项.*未执行'):
                self.write('complete_todo',args)
        def no_commit(op,**kwargs):
            if op=='reminder_complete':
                row = kwargs['expected_snapshot']
                return dict(reminder=row,completed_snapshot=dict(row,completed=True))
            return original(op,**kwargs)
        with patch.object(bridge,'call',side_effect=no_commit):
            with self.assertRaisesRegex(ValueError,'未能确认'):
                self.write('complete_todo',args)
        self.assertEqual('todo',self.db.source_tasks()[0]['status'])
        self.assertEqual('completed',self.write('complete_todo',args)['status'])

    def test_delete_rechecks_version_and_access(self):
        group = self.connect()
        payload = dict(category_id=group,title='Before',tags=['test'])
        key = str(uuid4())
        item = self.write('create_todo',{'payload':payload},key=key)
        with self.assertRaises(ValueError):
            self.write('create_todo',{'payload':payload},key=key)
        args = dict(domain='tasks',uid=item['id'],operation_id='a'*64)
        preview = self.db.source_delete(**args)
        args.update(snapshot=preview['snapshot'])
        updated = self.write('update_todo',dict(todo_id=item['id'],payload=dict(title='After')))
        self.assertEqual(['test'],updated['tags'])
        with self.assertRaises(ValueError):
            self.db.source_delete(**args)
        args.update(uid=updated['id'],operation_id='b'*64,snapshot=None)
        args['snapshot'] = self.db.source_delete(**args)['snapshot']
        self.assertTrue(self.db.source_delete(**args)['deleted'])
        self.assertFalse(self.db.source_tasks())
        self.assertFalse(self.db.meta.execute("SELECT * FROM settings WHERE key LIKE 'eventkit:tags:%'").fetchall())

    def test_legacy_differences_block_activation(self):
        item = self.write('create_todo',{'payload':dict(title='Legacy')})
        self.write('complete_todo',dict(todo_id=item['id'],completed=True))
        self.db.tasks.apple_bind('item',item['id'],dict(native=dict(completed=False)))
        before = self.db.apple_source('state','tasks')
        self.assertEqual(1,before['legacy']['completionDifferences'])
        with self.assertRaises(PermissionError):
            self.connect()
        self.assertFalse(self.db.apple_source('state','tasks')['selected'])
        self.assertEqual('completed',self.db.tasks.get_todo(item['id'])['status'])

    def test_storage_does_not_grow_on_reads(self):
        group = self.connect()
        self.write('create_todo',{'payload':dict(category_id=group,title='Sample')})
        before = self.db.meta.total_changes
        for _ in range(100):
            self.assertEqual(1,len(self.db.source_tasks()))
        self.assertEqual(before,self.db.meta.total_changes)
        self.assertFalse(list((self.db.root.parent/'apple-sync').glob('*.sqlite3')))

    def test_readonly_and_local(self):
        group = self.connect(access='read')
        with self.assertRaises(PermissionError):
            self.write('create_todo',{'payload':dict(category_id=group,title='denied')})
        row = self.write('create_todo',{'payload':dict(title='Local')})
        self.assertEqual('completed', self.write('complete_todo',dict(todo_id=row['id'],completed=True))['status'])
        self.assertEqual(1,len(self.db.tasks.list_todos()))


if __name__ == '__main__':
    unittest.main()
