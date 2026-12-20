"""Private, synthetic-only integration checks for local knowledge lifecycle."""
import base64
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.knowledge import Knowledge


class LibraryTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib=Knowledge(Path(tmp.name)/'knowledge.sqlite3')
        self.addCleanup(self.lib.close)
        self.hook=dict(actor='hook',workspaceId='A',sessionId='personal',allowAutoArchive=True)
    def call(self,op,params=None,key=None,**scope):
        return self.lib.invoke(op,params or {},key,**scope)
    def test_same_pdf_reimport_only_fills_missing_pages(self):
        file = dict(title='Scan', kind='pdf', filename='scan.pdf',
                    content=base64.b64encode(b'%PDF-1.6 synthetic').decode())
        saved = self.call('store_file', dict(file, pages=['KEEP11', '', 'KEEP33'], index_notice='partial'))
        def cached():
            return self.call('parsed_asset', {'digest':saved['asset_hash']})
        for pages in [['DROP01', 'NEW22', 'KEEP33'], ['KEEP11', 'NEW22']]:
            self.call('store_file', dict(file, pages=pages))
            self.assertEqual(cached()['pages'], ['KEEP11', '', 'KEEP33'])
        repaired = self.call('store_file', dict(file, pages=['KEEP11', 'NEW22', 'KEEP33']))
        self.assertEqual(saved['id'], repaired['id'])
        self.assertEqual(cached(), dict(pages=['KEEP11', 'NEW22', 'KEEP33'], index_notice=''))

    def test_pdf_repair_never_preserves_unverified_peer_text(self):
        data = b'%PDF-1.6 synthetic peer'
        with self.lib.db:
            self.lib.store_asset(data, ['unverified', ''], 'peer', local=False)
        saved = self.call('store_file', dict(title='Scan', kind='pdf', filename='scan.pdf',
            content=base64.b64encode(data).decode(), pages=['local', 'verified']))
        self.assertEqual(self.call('parsed_asset', {'digest':saved['asset_hash']})['pages'], ['local', 'verified'])

    def test_workspace_auto_archive_is_selective_idempotent_and_versioned(self):
        self.assertFalse(self.call('auto_archive',dict(text='你好，再见'), 'a',**self.hook)['saved'])
        args=dict(text='# 图算法复习指南\n\n## 最短路径\n'+('对非负权边使用 Dijkstra 算法，先初始化距离并对边做松弛。'*10),kind='study_guide')
        with self.assertRaises(ValueError):self.call('auto_archive',args,'a',**dict(self.hook,allowAutoArchive=False))
        first=self.call('auto_archive',args,'a',**self.hook)
        self.assertTrue(first['saved'])
        self.assertEqual(self.call('auto_archive',args,'a',**self.hook)['id'],first['id'])
        self.assertEqual(self.call('auto_archive',args,'b',**self.hook)['revision'],1)
        second=self.call('auto_archive',dict(args,text=args['text']+'补充：负权使用 Bellman-Ford。'),'c',**self.hook)
        self.assertEqual((first['id'],2),(second['id'],second['revision']))
        self.assertEqual(self.call('recall',dict(query='Dijkstra'),**dict(self.hook,workspaceId='B'))['items'],[])
        with self.assertRaises(ValueError):
            self.call('read',dict(id=first['id']),actor='agent',workspaceId='B')
        self.assertTrue(self.call('recall',dict(query='Dijkstra'),**self.hook)['items'])
        self.assertIn('Bellman',self.call('diff',{'id':first['id'],'from':1})['text'])
        self.assertEqual(len(self.call('versions',dict(id=first['id']))['items']),2)
        restored=self.call('restore_version',dict(id=first['id'],revision=2,version=1))
        self.assertEqual((restored['note'],restored['revision']),(args['text'],3))
    def test_compact_mistake_review_is_structured_and_still_respects_consent(self):
        text=('误区：做背包题时按容量从小到大更新，就会把同一物品重复纳入，混淆零一背包和完全背包。\n'
              '修正：单个物品只能使用一次时，逆序枚举容量。\n'
              '例：只有一个重量为一的物品时，容量为二也只能装一次。')
        args=dict(text=text,kind='mistakes',source_ids=[])
        for guard in (dict(temporary=True),dict(allowAutoArchive=False),dict(actor='agent')):
            with self.assertRaises(ValueError):
                self.call('auto_archive',args,'blocked',**dict(self.hook,**guard))
        for raw in (text.replace('修正：','聊天：'),text.replace('例：','密码：'),text.replace('误区：','随便说：')):
            self.assertFalse(self.call('auto_archive',dict(args,text=raw),'skip',**self.hook)['saved'])
        saved=self.call('auto_archive',args,'created',**self.hook)
        self.assertTrue(saved['saved'])
        self.assertIn('错题',saved['title'])
        self.assertEqual(self.call('read',dict(id=saved['id']))['text'],text)
        self.call('archive',dict(id=saved['id'],revision=1))
        skipped=self.call('auto_archive',dict(args,text=text+'复习时注意。'),'again',**self.hook)
        self.assertEqual((skipped['saved'],skipped['reason']),(False,'archived'))

    def test_preface_never_replaces_document_title_or_manual_title(self):
        # Synthetic structure: a status paragraph, divider, then the actual heading.
        preface='已读完四份资料，均已核对原文。下文归纳考试重点。\n\n---\n\n'
        body='## 一、考试范围\n\n'+'先分析状态转移，再看边界。'*8
        for i,(intro,expected) in enumerate([
            (preface+'# 算法期末复习指南\n\n','算法期末复习指南'),
            (preface,'算法复习指南'),
            ('好的，下面是你的复习指南。\n\n','算法复习指南'),
            ('# 已完成资料整理\n\n','算法复习指南'),
            ('```md\n# 示例标题\n```\n\n','算法复习指南'),
            ('先按考试范围进行复习，再看易错点\n\n','算法复习指南'),
        ]):
            scope=dict(self.hook,workspaceId=str(i))
            args=dict(kind='study_guide',topic='算法',text=intro+body)
            doc=self.call('auto_archive',args,'first',**scope)
            self.assertEqual(doc['title'],expected)
            update=self.call('auto_archive',dict(args,updateExisting=True,text='# 其他标题\n'+body),'update',**scope)
            self.assertEqual((update['id'],update['title'],update['revision']),(doc['id'],expected,2))
        chosen=self.call('auto_archive',dict(args,title='我指定的名称'),'manual-title',**self.hook)
        self.assertEqual(chosen['title'],'我指定的名称')

    def test_section_heading_is_not_an_artifact_title_and_strict_topic_respects_prefix(self):
        scope=dict(actor='agent',workspaceId='A')
        text='## 一、考试范围\n\n## 二、重点\n'+'先写状态定义，再比较算法复杂度。'*6
        args=dict(kind='study_guide',topic='算法',text=text)
        self.call('save',dict(title='算法期末考试范围',text='讲义'),**scope)
        self.call('save',dict(title='高级算法期末复习指南',text='不同的课'),**scope)
        guide=self.call('save',dict(title='学习小组 · 算法期末复习指南',text='人工稿'),**scope)
        suggestion=self.call('auto_archive',args,'first',**self.hook)
        self.assertEqual((suggestion['reason'],suggestion['id']),('confirmation_required',guide['id']))
        for i,heading in enumerate(('## 考试范围','一、考试范围','1. 考试范围','第一章 课程要求')):
            created=self.call('auto_archive',dict(args,text=heading+'\n\n'+text),'new',**dict(self.hook,workspaceId='other'+str(i)))
            self.assertEqual(created['title'],'算法复习指南')

    def test_manual_topic_conflict_does_not_duplicate_or_claim_source_notes(self):
        scope=dict(actor='agent',workspaceId='A')
        text='# 算法复习指南\n\n## 解题步骤\n'+'先写状态定义，再比较算法复杂度。'*6
        self.call('save',dict(title='算法期末考试范围',text='原始讲义'),**scope)
        doc=self.call('save',dict(title='算法期末复习指南',text='第一版'),**scope)
        self.call('edit',dict(id=doc['id'],revision=1,title='算法期末复习指南',text='已核对第二版'),**scope)
        args=dict(kind='study_guide',topic='算法',text=text)
        result=self.call('auto_archive',args,'same',**self.hook)
        self.assertEqual((result['saved'],result['reason'],result['id'],result['revision']),(False,'confirmation_required',doc['id'],2))
        self.assertNotIn('已核对',json.dumps(result,ensure_ascii=False))
        self.assertEqual(len(self.call('search')['items']),2)
        other=self.call('auto_archive',args,'other',**dict(self.hook,workspaceId='B'))
        self.assertTrue(other['saved'])
        copy=self.call('save',dict(title='算法期末复习指南',text=text),'copy',**scope)
        self.assertNotEqual(copy['id'],doc['id'])
        self.assertEqual(self.call('auto_archive',args,'multiple',**self.hook)['reason'],'ambiguous')
        self.assertEqual(self.call('read',dict(id=doc['id']))['text'],'已核对第二版')

    def test_metadata_edits_cannot_remove_manual_revision_protection(self):
        text='# 错题整理\n\n## 图论\n'+'注意有向边的权值和算法适用范围。'*8
        args=dict(kind='mistakes',topic='图论',text=text)
        doc=self.call('auto_archive',args,'initial',**self.hook)
        self.call('edit',dict(id=doc['id'],revision=1,title='人工版',text='保留人工修改'))
        self.call('set_tags',dict(id=doc['id'],revision=2,tags=['图论']))
        result=self.call('auto_archive',args,'revision',**self.hook)
        self.assertEqual(result['reason'],'confirmation_required')
        self.assertEqual(self.call('read',dict(id=doc['id']))['text'],'保留人工修改')

    def test_implicit_update_never_replaces_an_owner_edited_guide(self):
        text='# 复习指南\n\n## 推导\n'+'根据例子推导状态转移。'*9
        doc=self.call('save',dict(title='复习指南',text=text),'save',actor='agent',workspaceId='A')
        self.call('edit',dict(id=doc['id'],revision=1,title='复习指南',text='人工确认的第二版'),actor='owner',workspaceId='A')
        skipped=self.call('auto_archive',dict(text=text+'补充例题。',kind='study_guide',updateExisting=True),'again',**self.hook)
        self.assertFalse(skipped['saved'])
        self.assertEqual(self.call('read',dict(id=doc['id']))['text'],'人工确认的第二版')
        self.assertEqual(len(self.call('versions',dict(id=doc['id']))['items']),2)

    def test_implicit_update_requires_unique_kind_and_does_not_reference_self(self):
        text='# 代数复习指南\n\n## 行列式\n'+'按一行展开，从余子式求值。'*10
        a=self.call('auto_archive',dict(text=text,kind='study_guide',topic='代数'),'first',**self.hook)
        add=dict(kind='study_guide',text=text+'补充例题。',updateExisting=True,source_ids=[a['id']])
        b=self.call('auto_archive',add,'second',**self.hook)
        self.assertEqual((a['id'],2),(b['id'],b['revision']))
        self.assertFalse(self.call('links',dict(id=a['id']))['outgoing'])
        self.call('auto_archive',dict(text=text.replace('代数','数学'),kind='study_guide',topic='数学'),'third',**self.hook)
        self.assertFalse(self.call('auto_archive',add,'ambiguous',**self.hook)['saved'])
        self.assertFalse(self.call('auto_archive',add,'missing',**dict(self.hook,workspaceId='B'))['saved'])
        self.assertEqual(self.call('read',dict(id=b['id']))['revision'],2)

    def test_owner_file_dedup_never_reuses_other_workspaces_or_unscoped_legacy(self):
        blob=b'### Example document'
        file=dict(title='示例',filename='same.md',kind='text',content=base64.b64encode(blob).decode(),
                  pages=[blob.decode()],collection='共同路径')
        scopes=[dict(actor='owner',workspaceId='A'),dict(actor='owner',workspaceId='B'),{}]
        docs=[self.call('store_file',file,str(i),**scope) for i,scope in enumerate(scopes)]
        self.assertEqual(len({d['id'] for d in docs}),3)
        self.assertEqual(self.lib.db.execute('SELECT COUNT(*) FROM assets').fetchone()[0],1)
        for doc,scope in zip(docs,scopes):
            self.assertEqual(self.call('store_file',file,**scope)['id'],doc['id'])
        with self.assertRaises(ValueError):
            self.call('edit',dict(id=docs[0]['id'],revision=1,title='wrong',text='x'),**scopes[1])
        self.call('edit',dict(id=docs[0]['id'],revision=1,title='new',text='x'))
        self.assertEqual(self.call('read',dict(id=docs[0]['id']),**scopes[0])['revision'],2)
        with self.assertRaises(ValueError):
            self.call('read',dict(id=docs[0]['id']),**scopes[1])
        self.assertEqual(len(self.call('search',dict(query='Example',grouped=True),**scopes[1])['items']),2)
        with self.assertRaises(ValueError):
            self.call('rename_folder',dict(path='共同路径',name='不允许'),**scopes[0])

    def test_scoped_folders_references_and_read_cache_stay_private(self):
        a,b=[dict(actor='owner',workspaceId=v) for v in ('A','B')]
        self.call('create_folder',dict(name='私有目录'),**a)
        one=self.call('create_note',dict(collection='私有目录',title='共享标题',text='secret A'),**a)
        self.assertEqual(self.call('collections',**b),[])
        self.assertEqual(self.call('graph',**b)['nodes'],[])
        with self.assertRaises(ValueError):self.call('save',dict(title='B',text='test',source_ids=[one['id']]),**b)
        with self.assertRaises(ValueError):self.call('save',dict(title='global',text='test',source_ids=[one['id']]))
        ref=self.call('save',dict(title='关联 B',text='[[共享标题]]'),**b)
        self.assertEqual(self.call('links',dict(id=ref['id']))['outgoing'],[])
        two=self.call('save',dict(title='共享标题',text='secret B'),**b)
        self.assertEqual([x['id'] for x in self.call('links',dict(id=ref['id']))['outgoing']],[two['id']])
        with self.assertRaises(ValueError):
            self.call('edit',dict(id=ref['id'],revision=1,title='不允许',text='test',source_ids=[one['id']]))
        file=self.call('store_file',dict(filename='a.txt',kind='text',title='私有原件',
                    content=base64.b64encode(b'Secret').decode(),pages=['Secret']),**a)
        self.assertIsNone(self.call('parsed_asset',{'digest':file['asset_hash']},**b))
        self.assertEqual(self.call('parsed_asset',{'digest':file['asset_hash']},**a)['pages'],['Secret'])

    def test_private_folder_names_do_not_escape_after_document_move_or_deletion(self):
        from business import peer_knowledge
        doc=self.call('save',dict(title='Private',text='private',collection='Private/Old'),actor='agent',workspaceId='A')
        self.call('create_folder',dict(name='New'))
        self.call('move',dict(id=doc['id'],revision=1,collection='New',**{'from':'Private/Old'}))
        self.call('rename_folder',dict(path='Private',name='Renamed'))
        self.call('delete',dict(id=doc['id'],revision=2))
        self.assertIn('Renamed/Old',self.call('collections'))
        self.assertEqual(self.call('collections',actor='agent',workspaceId='B'),[])
        exposed=peer_knowledge.records(self.lib,'knowledge')
        self.assertFalse(any(key.startswith('folder:') for key in exposed))

    def test_short_han_query_keeps_strong_semantic_hits_without_topic_noise_after_edit(self):
        # Reproduce warm and partially warm Apple index states without OS language
        # assets or a sleep. The tiny synthetic vectors are already normalized.
        from array import array
        from business.knowledge_index import SemanticIndex
        with patch.object(sys,'platform','linux'):
            index=SemanticIndex(self.lib.root/'knowledge.sqlite3')
        index.models['zh-Hans']='fixture'
        index.cache['fixture','复习提纲']=array('f',[1.,0.]).tobytes()
        def warm(doc,cosine):
            vector=array('f',[cosine,(1-cosine*cosine)**.5]).tobytes()
            with self.lib.db as db:
                db.execute("""INSERT OR REPLACE INTO embeddings
                    SELECT digest,'fixture',? FROM chunks WHERE source_id=?""",(vector,doc['id']))
        with patch.object(self.lib,'semantic',index):
            doc=self.call('save',dict(title='课程讲义',text='复习提纲'))
            other=self.call('save',dict(title='考试通知',text='学期安排，不考第五章'))
            warm(other,.50)
            self.assertEqual({hit['id'] for hit in self.call('search',dict(query='复习提纲'))['items']},{doc['id']})
            edited=self.call('edit',dict(id=doc['id'],revision=1,title='考试要求',text='第三章不考'))
            self.assertEqual(self.call('search',dict(query='复习提纲'))['items'],[])
            warm(edited,.52)
            self.assertEqual(self.call('search',dict(query='复习提纲'))['items'],[])
            useful=self.call('save',dict(title='回顾重点',text='温课要点'))
            warm(useful,.75)
            self.assertEqual({hit['id'] for hit in self.call('search',dict(query='复习提纲'))['items']},{useful['id']})

            index.cache['fixture','如何重新获取账号密码']=array('f',[1.,0.]).tobytes()
            account=self.call('save',dict(title='登录指南',text='用注册邮箱重置口令'))
            warm(account,.48)
            self.assertIn(account['id'],{hit['id'] for hit in self.call('search',dict(query='如何重新获取账号密码'))['items']})
            index.models.clear()
            synonym=self.call('save',dict(title='考前准备',text='温习笔记'))
            self.assertEqual({hit['id'] for hit in self.call('search',dict(query='复习'))['items']},{synonym['id']})
            self.assertEqual(self.call('search',dict(query='温课要点'))['items'][0]['id'],useful['id'])

    def test_passive_recall_does_not_inject_unrelated_vector_hits(self):
        for title,text in [('算法讲义','DP721 典型例题'),('植物记录','雨量与日照，观察记录编号 1')]:
            self.call('save',dict(title=title,text=text),actor='agent',workspaceId='A')
        passage=self.lib.db.execute("SELECT id FROM chunks ORDER BY id DESC LIMIT 1").fetchone()[0]
        with patch.object(self.lib.semantic,'nearest',return_value=[passage]):
            rows=self.call('recall',dict(query='算法'),**self.hook)['items']
            self.assertEqual([row['snippet'] for row in rows],['DP721 典型例题'])
            self.assertGreater(len(self.call('search',dict(query='算法'))['items']),1)

    def test_source_links_tags_batch_folder_move_and_stale_guard(self):
        a=self.call('save',dict(title='资料甲',text='图的邻接表',collection='数学',tags=['图论']))
        b=self.call('save',dict(title='笔记',text='图论笔记',source_ids=[a['id']]))
        self.assertEqual(self.call('links',dict(id=a['id']))['incoming'][0]['id'],b['id'])
        self.call('edit',dict(id=a['id'],revision=1,title='资料甲',text='邻接矩阵'))
        self.assertIn('source_updated',[x['kind'] for x in self.call('document_info',dict(id=b['id']))['warnings']])
        with self.assertRaises(ValueError):
            self.call('batch',dict(action='archive',items=[dict(id=b['id'],revision=1),dict(id=a['id'],revision=1)]))
        self.assertFalse(self.call('read',dict(id=b['id']))['archived'])
        self.call('create_folder',dict(name='课程'))
        self.call('move_folder',dict(path='数学',parent='课程'))
        self.assertEqual(self.call('search',dict(tag='图论'))['items'][0]['collection'],'课程/数学')
        self.call('batch',dict(action='add_tags',items=[dict(id=b['id'],revision=1)],tags=['学习']))
        self.assertEqual(self.call('read',dict(id=b['id']))['tags'],['学习'])
    def test_page_and_chapter_coordinates_without_vectors(self):
        pages=['第一章 总论','## 神经网络\n卷积计算必须保留边界条件。']
        data=dict(title='机器学习',filename='课程.pdf',kind='pdf',content=base64.b64encode(b'%PDF-1.7 data').decode(),pages=pages)
        a=self.call('store_file',data)
        with patch.object(self.lib.semantic,'nearest',return_value=[]):
            row=self.call('search',dict(query='神经网络',scope='chapter'))['items'][0]
            self.assertEqual((row['page'],row['chapter']),(2,'神经网络'))
            self.assertTrue(self.call('search',dict(query='machine learning',scope='title'))['items'])
        self.assertTrue(self.call('document_info',dict(id=a['id']))['keywords'])


if __name__=='__main__':unittest.main()
