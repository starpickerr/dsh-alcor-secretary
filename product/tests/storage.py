"""Private, synthetic Mac storage checks. No system data or network access."""
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.briefing.domain.store import BriefingStore, Briefing, SourceItem


class Storage(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()/'alcor'
        self.folder = self.root/'business'
        self.folder.mkdir(parents=True)
        self.path = self.folder/'briefing.sqlite3'

    def test_link_does_not_copy_or_delete(self):
        from business.knowledge import Knowledge
        from unittest.mock import patch
        original = self.root/'paper.pdf'
        original.write_bytes(b'private')
        with patch('business.knowledge.SemanticIndex'):
            lib = Knowledge(self.folder/'knowledge.sqlite3')
        self.addCleanup(lib.close)
        def invoke(method,args,scope='mac',actor='owner'):
            return lib.invoke(method,args,None,workspaceId=scope,actor=actor)
        saved = invoke('attach_local',dict(path=str(original)))
        self.assertFalse(lib.db.execute('SELECT 1 FROM assets').fetchone())
        data = dict(id=saved['id'],revision=saved['revision'])
        self.assertNotIn('linked_file',invoke('read',data,actor='agent'))
        data['link'] = invoke('read',data)['linked_file']['key']
        self.assertEqual(invoke('local_target',data),str(original))
        with self.assertRaises(ValueError): invoke('local_target',data,actor='agent')
        with self.assertRaises(ValueError): invoke('local_target',data,scope='other')
        moved = original.rename(self.root/'new.pdf')
        original.write_bytes(b'replacement')
        with self.assertRaises(ValueError): invoke('local_target',data)
        invoke('attach_local',dict(data,path=str(moved)))
        with self.assertRaises(ValueError): invoke('unlink_file',data)
        data['link'] = invoke('read',data)['linked_file']['key']
        invoke('unlink_file',data)
        self.assertNotIn('linked_file',invoke('read',data))
        self.assertEqual(moved.read_bytes(),b'private')
        self.assertEqual(original.read_bytes(),b'replacement')

    def test_vector_budget(self):
        from business import vector_cache as cache
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute('CREATE TABLE embeddings(digest,model,vector,PRIMARY KEY(model,digest))')
        db.execute('INSERT INTO embeddings VALUES("old","model",zeroblob(100))')
        db.commit()
        cache.install(db)
        cache.install(db)
        self.assertEqual(cache.status(db)['bytes'],100)
        db.execute('UPDATE vector_age SET created=0')
        cache.trim(db)
        self.assertEqual(cache.status(db)['bytes'],0)
        cache.configure(db,16)
        db.execute('INSERT INTO embeddings VALUES("new","model",zeroblob(16777216))')
        db.execute('INSERT OR IGNORE INTO embeddings VALUES("extra","model",zeroblob(50))')
        self.assertEqual(cache.status(db)['bytes'],16777216)
        cache.configure(db,0)
        self.assertEqual(cache.status(db)['bytes'],0)

    def test_managed_original_and_access_after_restore(self):
        import base64
        from unittest.mock import patch
        from business import storage
        from business.knowledge import Knowledge
        source = self.folder/'knowledge.sqlite3'
        content = base64.b64encode(b'kept').decode()
        with patch('business.knowledge.SemanticIndex'):
            lib = Knowledge(source)
            args = dict(title='original',kind='text',filename='note.txt',content=content,pages=['kept'])
            saved = lib.invoke('store_file',args,'once',workspaceId='w')
            lib.invoke('edit',dict(id=saved['id'],revision=1,title='changed',text='notes'),None,workspaceId='w')
            with lib.db:
                lib.db.execute('INSERT INTO embeddings VALUES("cache","model",zeroblob(128))')
            lib.close()
        db = sqlite3.connect(self.folder/'projection.sqlite3')
        db.execute('CREATE TABLE settings(key TEXT PRIMARY KEY,document TEXT)')
        with db:
            db.execute("INSERT INTO settings VALUES ('eventkit:tasks','old access')")
        self.assertEqual(storage.status(self.root)['cache']['bytes'],128)
        storage.main(self.root,dict(action='clear'))
        self.assertEqual(storage.status(self.root)['cache']['bytes'],0)
        backup = storage.snapshot(self.root)
        with db:
            db.execute('DELETE FROM settings')
            db.execute("INSERT INTO settings VALUES ('eventkit:op:nonrepeatable','receipt')")
        db.close()
        storage.queue(self.root,backup.name)
        storage.apply_pending(self.root)
        with storage.reader(self.folder/'projection.sqlite3') as db:
            self.assertEqual(db.execute('SELECT * FROM settings').fetchall(),[('eventkit:op:nonrepeatable','receipt')])
        with patch('business.knowledge.SemanticIndex'):
            lib = Knowledge(source)
        self.addCleanup(lib.close)
        self.assertEqual(lib.invoke('original',dict(id=saved['id'],revision=1),None,workspaceId='w')['content'],content)
        self.assertEqual(lib.invoke('read',dict(id=saved['id']),None,workspaceId='w')['note'],'notes')
        self.assertEqual(lib.invoke('read',dict(id=saved['id'],revision=1),None,workspaceId='w')['title'],'original')

    def test_backup_recovery(self):
        from business import storage
        from business.apple_cutover import worker_lock
        import zipfile
        import unittest.mock as mock
        mailbox = self.root/'email'/'workspaces'
        mailbox.mkdir(parents=True)
        mail = mailbox/('a'*64+'.json')
        def write(body):
            mail.write_text(json.dumps(dict(version='v1',data=dict(drafts=[dict(body=body,locked=False)],seen=[],answered=[]))))
        write('draft')
        (self.folder/'unrelated').write_text('keep')
        (mailbox.parent/'secrets').write_text('credential')
        db = sqlite3.connect(self.path)
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('CREATE TABLE briefings(content TEXT)')
        with db:
            db.execute("INSERT INTO briefings VALUES ('first')")
        backup = storage.snapshot(self.root)
        def value():
            import contextlib
            with contextlib.closing(sqlite3.connect(self.path)) as conn:
                return conn.execute('SELECT content FROM briefings').fetchone()[0]
        with zipfile.ZipFile(backup) as z:
            self.assertCountEqual(z.namelist(),['manifest.json','business/briefing.sqlite3','email/workspaces/'+mail.name])
        with db:
            db.execute("UPDATE briefings SET content='later'")
        db.close()
        # A terminated renderer can leave committed pages in the WAL.
        import subprocess
        subprocess.run([sys.executable,'-c', '''import os,sqlite3,sys
db = sqlite3.connect(sys.argv[1])
db.execute("UPDATE briefings SET content='after crash'")
db.commit()
os._exit(0)
''',str(self.path)],check=True)
        self.assertTrue(Path(str(self.path)+'-wal').is_file())
        write('updated')
        storage.queue(self.root,backup.name)
        with worker_lock(self.folder),self.assertRaises(BlockingIOError):
            storage.apply_pending(self.root)
        real = storage.exchange
        def fail_second(a,b):
            if a==mailbox: raise OSError('injected')
            real(a,b)
        with mock.patch.object(storage,'exchange',fail_second), self.assertRaises(OSError):
            storage.apply_pending(self.root)
        self.assertEqual(value(),'after crash')
        self.assertIn('updated',mail.read_text())
        # Simulate termination between directory exchanges. Only the durable
        # journal is available when the next invocation starts.
        def interrupt(a,b):
            if a==mailbox: raise KeyboardInterrupt
            real(a,b)
        storage.queue(self.root,backup.name)
        with mock.patch.object(storage,'exchange',interrupt), self.assertRaises(KeyboardInterrupt):
            storage.apply_pending(self.root)
        self.assertTrue((self.root/storage.RUNNING).exists())
        storage.start(self.root)
        self.assertEqual(value(),'after crash')
        self.assertIn('updated',mail.read_text())
        self.assertFalse((self.root/storage.RUNNING).exists())
        storage.queue(self.root,backup.name)
        storage.apply_pending(self.root)
        self.assertEqual(value(),'first')
        self.assertIn('draft',mail.read_text())
        self.assertEqual((self.folder/'unrelated').read_text(),'keep')
        self.assertEqual(len(storage.status(self.root)['backups']),4)
        storage.queue(self.root,backup.name)
        backup.write_bytes(b'bad')
        with self.assertRaises(ValueError): storage.apply_pending(self.root)
        self.assertEqual(value(),'first')
        with self.assertRaises(ValueError): storage.queue(self.root,'../secrets')

    def test_unsafe_backup_inputs(self):
        from business import storage
        import zipfile
        (self.folder/'knowledge.sqlite3').symlink_to(self.root/'private')
        with self.assertRaises(ValueError): storage.snapshot(self.root)
        (self.folder/'knowledge.sqlite3').unlink()
        archive = self.root/'backups'/'candidate'
        with zipfile.ZipFile(archive,'w') as z:
            z.writestr('../private',b'secret')
            z.writestr('manifest.json',json.dumps(dict(version=1,files={'../private':'x'})))
        name = 'manual-20261220-120000000000-'+storage.sha(archive)+'.zip'
        archive.rename(archive.parent/name)
        with self.assertRaises(ValueError): storage.queue(self.root,name)
        self.assertFalse((self.root/storage.PENDING).exists())

    def test_interrupted_migration(self):
        from business.briefing.domain import bodies
        store = BriefingStore(self.path)
        with store._conn() as db:
            db.execute('DROP TABLE briefing_bodies')
            db.execute('INSERT INTO briefing_outbox(briefing_id,revision,snapshot) VALUES ("test",1,?)',
                       (json.dumps({'body':'keep'}),))
            db.execute('INSERT INTO briefing_outbox(briefing_id,revision,snapshot) VALUES ("test",2,?)',('bad',))
        with self.assertRaises(ValueError):
            BriefingStore(self.path)
        with store._conn() as db:
            self.assertFalse(db.execute("SELECT 1 FROM sqlite_master WHERE name='briefing_bodies'").fetchone())
            self.assertEqual(json.loads(db.execute('SELECT snapshot FROM briefing_outbox WHERE revision=1').fetchone()[0]),{'body':'keep'})
            db.execute('DELETE FROM briefing_outbox WHERE revision=2')
        store = BriefingStore(self.path)
        with store._conn() as db:
            bodies.pack(db,dict(body='unreferenced'))
            bodies.collect(db)
            self.assertEqual(db.execute('SELECT count(*) FROM briefing_bodies').fetchone()[0],1)
        self.assertEqual(json.loads(store.pending_projection_events()[0]['snapshot'])['body'],'keep')

    def test_share_body_and_preserve_every_version(self):
        store = BriefingStore(self.path)
        text = '重复内容' * 2000
        mail = dict(id='one', body=text, payload={'body':text,'nested':{'body':{'$alcorBody':'arbitrary'}}}, category='selected')
        store.upsert_source_item(SourceItem('one','email','a','s','','','','','2026-12-20T01:00:00Z',''))
        issue = Briefing('edition','completed','test','published',1,1,0,'','2026-12-20T01:00:00Z','2026-12-20T01:00:00Z','2026-12-20T01:00:00Z')
        store.save_snapshot(issue, [], mail=[mail])
        # Emulate an inline pre-upgrade snapshot, including a literal resembling a reference.
        with store._conn() as db:
            db.execute("DROP TABLE IF EXISTS briefing_bodies")
            for table in ('briefing_revisions','briefing_outbox','briefing_mail'):
                snapshot = mail if table=='briefing_mail' else {'briefing':vars(issue),'mail':[mail],'items':[]}
                db.execute(f'UPDATE {table} SET snapshot=?',(json.dumps(snapshot),))
        from business import storage
        storage.start(self.root)
        self.assertEqual(len(storage.status(self.root)['backups']),1)
        store = BriefingStore(self.path)
        storage.start(self.root)
        self.assertEqual(len(storage.status(self.root)['backups']),1)
        store.save_snapshot(issue, [], mail=[mail])
        store.save_snapshot(issue, [], mail=[dict(mail, body='changed')])
        store = BriefingStore(self.path)
        self.assertEqual(store.get_revision('edition',1)['mail'],[mail])
        self.assertEqual(store.get_revision('edition',2)['mail'],[mail])
        self.assertEqual(store.list_mail('edition')[0]['body'],'changed')
        self.assertEqual(json.loads(store.pending_projection_events()[0]['snapshot'])['mail'],[mail])
        with store._conn() as db:
            self.assertLess(db.execute('SELECT max(length(snapshot)) FROM briefing_revisions').fetchone()[0],2000)
            import zlib
            self.assertCountEqual([zlib.decompress(r[0]).decode() for r in db.execute('SELECT content FROM briefing_bodies')],
                                  [text, 'changed', issue.body])

if __name__ == '__main__':
    unittest.main()
