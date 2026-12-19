"""Only isolated synthetic stores. No real sessions, production profiles, or network."""
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import unittest
import sqlite3

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.knowledge import Knowledge
from business import peer_knowledge, peer_sync


class Privacy(unittest.TestCase):
    def setUp(self):
        root=TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path=Path(root.name)

    def test_private_knowledge_does_not_enter_sync_or_accept_remote_edits(self):
        library=Knowledge(self.path/'knowledge.sqlite3')
        self.addCleanup(library.close)
        private=library.invoke('save',dict(title='Private',text='Workspace only',collection='Private folder'),None,
                               actor='agent',workspaceId='A',sessionId='owner')
        shared=library.invoke('save',dict(title='Public',text='Normal note'),None)
        key='item:'+private['id']
        data=peer_knowledge.records(library,'knowledge')
        self.assertNotIn(key,data)
        self.assertNotIn('folder:Private folder',data)
        self.assertIn('item:'+shared['id'],data)
        page=peer_sync.invoke(library,'export','knowledge','a'*64)
        self.assertNotIn('Workspace only',str(page))
        self.assertNotIn('Private folder',str(page))
        with self.assertRaises(peer_sync.LocalChanged):
            peer_knowledge.apply(library,'knowledge',key,None,expected=None,journal=None)
        with sqlite3.connect(self.path/'peer-sync.sqlite3') as journal:
            guard=peer_knowledge.export_guard(library,journal)
            with self.assertRaises(ValueError):
                guard({'key':key,'value':{'note':'retired content'}})
        self.assertEqual('Workspace only',library.header(private['id'])['note'])
        shared_key='item:'+shared['id']
        with self.assertRaises(peer_sync.LocalChanged):
            peer_knowledge.apply(library,'knowledge',shared_key,
                                 dict(data[shared_key],collection='Private folder'),
                                 expected=data[shared_key],journal=None)
        self.assertEqual('',library.header(shared['id'])['collection'])


if __name__=='__main__':
    unittest.main()
