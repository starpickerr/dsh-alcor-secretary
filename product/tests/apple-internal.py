import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

PACKAGE = Path(__file__).resolve().parents[2] / 'packages/dsh-alcor-secretary'
sys.path.insert(0, str(PACKAGE))
from business.eventkit.bridge import AppleCalendarBridge, BridgeError


class Isolation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        env = patch.dict(os.environ, DSH_HOME=tmp.name, ALCOR_DEV='1')
        env.start()
        self.addCleanup(env.stop)
        self.bridge = AppleCalendarBridge(platform='darwin')
        self.bridge._start_app = lambda *_: self.fail('reached EventKit')

    def policy(self, mode):
        (self.home / 'alcor-dev.json').write_text(json.dumps(dict(reminders=mode, remindersId='test',remindersSource='source')))

    def test_choice_is_read_live_and_bound_to_source_id_and_title(self):
        from business.eventkit.laboratory import exercise
        self.policy('read')
        row = dict(title='Work', id='one', source_id='cloud', writable=True, source='iCloud')
        self.bridge._native = lambda *a,**kw: dict(lists=[dict(row),dict(row,id='other',writable=False)])
        options = exercise(self.bridge,'targets',kind='reminders')
        self.assertEqual(len(options),1)
        self.assertFalse(self.bridge.call('reminder_lists')['lists'][0]['writable'])
        self.assertEqual(exercise(self.bridge,'bind',kind='reminders',target=options[0])['id'],'one')
        for patch in (dict(source_id='x'),dict(title='Renamed'),dict(writable=False)):
            with self.subTest(patch=patch):
                self.bridge._native = lambda *a,**kw: dict(lists=[dict(row,**patch)])
                with self.assertRaises(ValueError):
                    exercise(self.bridge,'bind',kind='reminders',target=options[0])

    def test_default_never_opens_eventkit(self):
        self.assertEqual(self.bridge.call('reminder_lists')['lists'][0]['id'], 'mock-reminders')

    def test_revocation_and_source_and_target(self):
        for mode, args in [('read', {}), ('scope', {'lookup_list_id':'other'}), ('scope', {'list_id':'other'})]:
            self.policy(mode)
            for op in ('reminder_complete','reminder_upsert','reminder_rename','reminder_list_create'):
                with self.assertRaises(BridgeError):
                    self.bridge.call(op, **{'list_id':'test', **args})
        self.policy('scope')
        with self.assertRaises(BridgeError):
            self.bridge.call('reminders', list_ids=['test','other'])
        self.policy('read')
        with self.assertRaises(BridgeError):
            self.bridge.call('reminder_delete', list_id='test', delete_write_version=1)

    def test_denies_automatic_retry_after_revocation(self):
        self.policy('scope')
        self.bridge.background.active = True
        with self.assertRaises(BridgeError):
            self.bridge.call('reminder_upsert',list_id='test')
        self.bridge.background.active = False
        with patch.object(self.bridge,'_native',return_value={'reminder':None}) as native:
            self.bridge.call('reminder_lookup',list_id='test')
            self.policy('read')
            with self.assertRaises(BridgeError):
                self.bridge.call('reminder_complete',list_id='test')
            self.assertEqual(native.call_count,1)

    def test_diagnostic_replay_keeps_weekly_completion_without_live_links(self):
        from business.worker import Business
        worker = Business(self.home/'business',apple_native=True)
        worker.apple._bridge = self.bridge
        self.addCleanup(worker.apple.close)
        self.addCleanup(worker.meta.close)
        worker.source_lab('seed', samples={'reminders':dict(title='private',notes='secret',due_on='2026-12-01',
            recurrence={'frequency':'weekly','interval':1,'days':[1]})})
        saved = self.bridge.call('reminders',list_ids=['mock-reminders'])['reminders'][0]
        self.assertEqual(worker.source_lab('complete')['next'],'2026-12-08')
        token = worker.source_lab('trace')[0]['token']
        snapshot = worker.source_lab('export',token=token)
        for private in ('private','secret',saved['reminder_id'],saved['list_id'],token):
            self.assertNotIn(private,json.dumps(snapshot))
        self.assertTrue(snapshot['steps'][-1]['completion']['completed'])
        snapshot['steps'][-1]['fields'].update(reminder_id='real',title='secret',url='private')
        worker.source_lab('reset')
        worker.source_lab('replay',snapshot=snapshot)
        restored = AppleCalendarBridge().call('reminders',list_ids=['mock-reminders'])['reminders'][0]
        self.assertEqual(restored['due_on'],'2026-12-08')
        self.assertFalse(restored['completed'])
        self.assertEqual(restored['recurrence_rules'][0]['frequency'],'weekly')
        self.assertNotIn('secret',json.dumps(restored))
        self.assertNotEqual(restored['reminder_id'],'real')
        self.policy('read')
        for action in ('complete','replay','seed','reset'):
            with self.assertRaises(PermissionError):
                worker.source_lab(action,snapshot=snapshot)

    def test_denial_is_replayable_but_never_copies_identifiers_or_error_text(self):
        self.policy('read')
        with self.assertRaises(BridgeError):
            self.bridge.call('reminder_complete',list_id='daily-list',reminder_id='sensitive',
                             expected_snapshot={'title':'secret','due_on':'2026-12-01'})
        trace = self.bridge.traces
        snapshot = trace.export(trace.export()[0]['token'])
        self.assertEqual(snapshot['steps'][0]['result'],'error')
        for private in ('sensitive','daily-list','secret'):
            self.assertNotIn(private,json.dumps(snapshot))
        snapshot['steps'][0]['op']='reminder_list_delete'
        with self.assertRaises(ValueError):
            self.bridge.mock.call('replay',snapshot=snapshot)

    @unittest.skipUnless(sys.platform == 'darwin','macOS helper')
    def test_compiled_helper_denies_before_eventkit(self):
        import subprocess
        helper = self.bridge.helper_path/'Contents/MacOS/AlcorCalendarBridge'
        if not helper.is_file():
            self.skipTest('run npm run build first')
        import plistlib
        info = plistlib.loads((helper.parents[1]/'Info.plist').read_bytes())
        if info['CFBundleIdentifier']=='com.starpickerr.alcor.calendarbridge.dev':
            env = dict(os.environ)
            env.pop('ALCOR_DEV',None)
            result = subprocess.run([helper],text=True,input='{"op":"status"}',env=env,
                                    capture_output=True,check=True,timeout=5)
            self.assertIn('Dev 模拟模式',json.loads(result.stdout)['error'])
        path = self.home/'alcor-dev.json'
        path.write_text(json.dumps({'reminders':'read','calendar':'read'}))
        for op in ('reminder_upsert','reminder_complete','reminder_delete','reminder_rename',
                   'reminder_list_create','reminder_list_delete','upsert','delete','rename','create_calendar','delete_calendar'):
            result = subprocess.run([helper,'--dev-policy',path],text=True,input=json.dumps({'op':op,'mode':'scope'}),
                                    capture_output=True,check=True,timeout=5)
            self.assertIn('Dev 只读',json.loads(result.stdout)['error'])

    @unittest.skipUnless(sys.platform == 'darwin','Swift compiler')
    def test_native_scope_with_synthetic_calendars(self):
        import subprocess
        source = (PACKAGE.parent/'dsh-alcor-apple/native/ServiceScope.swift').read_text()
        # Compile production scope checks without linking EventKit or requesting TCC access.
        harness = r'''
import Foundation
struct BridgeFailure: Error { init(_ message:String) {} }
enum EKEntityType { case event, reminder }
struct Source { let sourceIdentifier:String }
struct EKCalendar {
    let title:String, calendarIdentifier:String, source:Source?
    init(_ name:String,_ id:String,_ account:String) { title=name; calendarIdentifier=id; source=Source(sourceIdentifier:account) }
}
struct EKEventStore {
    var rows:[EKCalendar]
    func calendars(for entity:EKEntityType)->[EKCalendar] { rows }
}
func text(_ row:[String:Any],_ key:String)->String? { row[key] as? String }
func required(_ row:[String:Any],_ key:String)throws->String { text(row,key)! }
''' + source[source.index('struct ServiceScope'):source.index('func inventory(')] + r'''
let sample = EKCalendar("🧪 Alcor Dev","test","source")
let daily = EKCalendar("work","work","source")
let wrong = EKCalendar("🧪 Alcor Dev","test","other")
let renamed = EKCalendar("work","test","source")
let store = EKEventStore(rows:[sample,daily,wrong,renamed])
let scope = ServiceScope("reminder_upsert")
let write:[String:Any] = ["op":"reminder_upsert","list_id":"test"]
if scope.path == nil {
    precondition(!scope.allows(sample) && scope.allows(daily))
    precondition((try? verifyAccess(write,store,.reminder,sample)) == nil)
} else {
    precondition(scope.allows(sample) && !scope.allows(daily) && !scope.allows(wrong) && !scope.allows(renamed))
    try verifyAccess(write,store,.reminder,sample)
    precondition((try? verifyAccess(write,store,.reminder,wrong)) == nil)
    var move = write; move["lookup_list_id"]="work"
    precondition((try? verifyAccess(move,store,.reminder,sample)) == nil)
    try Data(#"{"reminders":"scope","remindersId":"work","remindersSource":"source","remindersTitle":"work"}"#.utf8).write(to:URL(fileURLWithPath:scope.path!))
    let selected = ServiceScope("reminder_upsert")
    precondition(selected.allows(daily) && !selected.allows(sample))
    precondition(!selected.allows(EKCalendar("changed","work","source")))
    precondition(!selected.allows(EKCalendar("work","work","changed")))
    try Data("{}".utf8).write(to:URL(fileURLWithPath:scope.path!))
    precondition((try? verifyAccess(write,store,.reminder,sample)) == nil)
}
'''
        source = self.home/'main.swift'
        source.write_text(harness)
        exe = self.home/'check'
        subprocess.run(['/usr/bin/swiftc',source,'-o',exe],check=True)
        env = dict(os.environ)
        env.pop('ALCOR_DEV')
        subprocess.run([exe],check=True,env=env)
        self.policy('scope')
        subprocess.run([exe,'--dev-policy',self.home/'alcor-dev.json'],check=True,env=env)


if __name__ == "__main__":
    unittest.main()
