"""Only temporary owner databases; never use a real profile or external models."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.bills.domain.service import BillsService
from business.bills.domain.store import BillStore


class Organization(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'bills.sqlite3'
        self.s = BillsService(BillStore(self.path))
        self.base = dict(name='拿铁',amount_minor=1600,entry_type='expense',occurred_at='2024-02-29T10:00:00+08:00',
                         channel='微信',counterparty='Coffee Lab',currency='CNY')

    def add(self, **kw):
        return self.s.create_ledger(dict(self.base,**kw))

    def test_category_tree_and_ledger_migration(self):
        old = self.add(category='收藏')
        root = self.s.save_category(name='私人',entry_type='expense',icon='book',color='#002255')
        child = self.s.save_category(name='收藏',entry_type='expense',parent_id=root['id'])
        with self.assertRaises(ValueError):
            self.s.save_category(name='三层',entry_type='expense',parent_id=child['id'])
        with self.assertRaises(ValueError):
            self.s.save_category(name='收藏',entry_type='income',parent_id=root['id'])
        row = self.add(category=child['path'])
        self.s.save_category_rule(category=child['path'],match={'keyword':'咖啡'})
        root = self.s.save_category(id=root['id'],expected_revision=root['revision'],name='爱好',sort_order=2)
        self.assertEqual(self.s.get_ledger(row['id'])['category'],'爱好/收藏')
        self.assertEqual(self.s.list_category_rules()[0]['category'],'爱好/收藏')
        self.assertEqual(self.s.get_ledger(old['id'])['category'],'收藏')
        self.assertEqual(root['sort_order'],2)
        with self.assertRaises(ValueError):
            self.s.save_category(id=root['id'],expected_revision=1,name='stale')
        child = next(x for x in self.s.list_categories() if x['id']==child['id'])
        with self.assertRaises(ValueError):
            self.s.delete_category(id=child['id'],expected_revision=child['revision'])
        self.s.merge_category(id=child['id'],target_id=root['id'],expected_revision=child['revision'])
        self.assertEqual(self.s.get_ledger(row['id'])['category'],'爱好')
        hidden = self.s.save_category(id=root['id'],expected_revision=root['revision'],hidden=True)
        self.assertNotIn(hidden['id'],[x['id'] for x in self.s.list_categories(include_hidden=False)])
        restored = BillsService(BillStore(self.path))
        self.assertNotIn(child['id'],[x['id'] for x in restored.list_categories()])
        self.assertEqual(restored.get_ledger(row['id'])['category'],'爱好')

    def test_category_rename_migrates_budget_versions_and_splits(self):
        s=self.s
        categories={x['path']:x for x in s.list_categories(entry_type='expense')}
        root=categories['餐饮']
        ledger=self.add(category='混合',splits=[dict(category='餐饮/饮品',amount_minor=800),
                                                dict(category='餐饮/水果',amount_minor=800)])
        budget=s.save_budget(dict(name='餐饮预算',category='餐饮',exclude_categories=['餐饮/水果'],
                                  currency='CNY',amount_minor=2000,start='2024-02-01'))
        s.save_category(id=root['id'],name='饮食',expected_revision=root['revision'])
        current, = s.list_budgets(as_of='2024-02-29')
        self.assertEqual((current['category'],current['exclude_categories'],current['used_minor']),
                         ('饮食',['饮食/水果'],'800'))
        self.assertEqual(s.budget_history(budget['id'])[-1]['category'],'餐饮')
        self.assertEqual(s.get_ledger(ledger['id'])['splits'][0]['category'],'饮食/饮品')
        fruit=next(x for x in s.list_categories() if x['path']=='饮食/水果')
        s.merge_category(fruit['id'],categories['购物']['id'],fruit['revision'])
        self.assertEqual(s.budget_history(budget['id'])[0]['exclude_categories'],['购物'])
        travel=categories['交通/地铁']
        s.save_budget(dict(name='交通预算',category='交通/地铁',currency='CNY',amount_minor=2000,start='2024-02-01'))
        with self.assertRaises(ValueError):
            s.delete_category(travel['id'],travel['revision'])
        self.assertIn(travel['id'],[x['id'] for x in s.list_categories()])

    def test_merge_undo_restores_only_migrated_rows_and_guards_later_changes(self):
        s=self.s
        categories={x['path']:x for x in s.list_categories(entry_type='expense')}
        before,after=categories['餐饮/饮品'],categories['购物']
        first=self.add(category=before['path'])
        second=self.add(category=after['path'])
        budget=s.save_budget(dict(name='饮品',category=before['path'],currency='CNY',amount_minor=1600,start='2024-02-01'))
        rule=s.save_category_rule(category=before['path'],match={'merchant':'coffee'})
        change=s.merge_category(before['id'],after['id'],before['revision'])
        self.assertEqual(change['change_id'],s.list_organization_changes()[0]['change_id'])
        s.undo_organization_change(change['change_id'])
        self.assertEqual(s.get_ledger(first['id'])['category'],before['path'])
        self.assertEqual(s.get_ledger(second['id'])['revision'],second['revision'])
        self.assertEqual(s.budget_history(budget['id'])[0]['category'],before['path'])
        self.assertEqual(s.list_category_rules()[0]['category'],before['path'])
        remove=s.delete_category_rule(rule['id'],s.list_category_rules()[0]['revision'])
        self.assertFalse(s.list_category_rules())
        s.undo_organization_change(remove['change_id'])
        self.assertTrue(s.list_category_rules())
        again=s.merge_category(before['id'],after['id'],before['revision']+2)
        s.update_ledger(first['id'],{'category':'后改'})
        with self.assertRaises(ValueError):
            s.undo_organization_change(again['change_id'])
        self.assertEqual(s.get_ledger(first['id'])['category'],'后改')
        self.assertNotIn(before['id'],[x['id'] for x in s.list_categories()])

    def test_priorities_conflicts_and_learning(self):
        s=self.s
        query=dict(self.base,platform_category='餐饮美食',ai_category='购物')
        self.assertEqual(s.suggest_category(query)['category'],'餐饮')
        self.assertEqual(s.suggest_category(dict(self.base,ai_category='购物'))['source'],'ai')
        self.assertEqual(s.suggest_category(self.base)['source'],'review')
        row=self.add()
        result=s.batch_update_ledger(entries=[{'id':row['id'],'revision':row['revision']}],
                                     patch={'category':'餐饮/饮品'},remember=True)
        self.assertEqual(s.suggest_category(query)['source'],'history')
        match=dict(merchant='COFFEE',keyword='拿铁',channel='微信',kind='expense',min_minor=1600,max_minor=1600,currency='CNY')
        a=s.save_category_rule(category='学习',match=match,priority=4)
        self.assertEqual(s.suggest_category(query)['category'],'学习')
        self.assertEqual(s.suggest_category(dict(query,amount_minor=1601))['source'],'history')
        self.assertEqual(self.add(category='其他')['category'],'其他')
        b=s.save_category_rule(category='购物',match=match,priority=4)
        self.assertTrue(s.suggest_category(query)['conflict'])
        s.save_category_rule(id=b['id'],expected_revision=1,enabled=False)
        self.assertEqual(self.add()['category'],'学习')
        s.delete_category_rule(id=a['id'],expected_revision=1)
        self.assertEqual(self.add()['category'],'餐饮/饮品')
        s.undo_ledger_batch(result['batch_id'])
        self.assertEqual(s.suggest_category(query)['source'],'platform')
        for bad in [{},{'merchant':''},{'min_minor':4},{'min_minor':True,'currency':'CNY'},{'sql':'*'}]:
            with self.assertRaises(ValueError):
                s.save_category_rule(category='餐饮',match=bad)

    def test_match_preview_receipts_and_protected_undo(self):
        s=self.s
        a=self.add(category='原分类',tags=['出差'])
        b=self.add(category='原分类')
        match={'merchant':'coffee lab'}
        plan=s.preview_ledger_batch(match=match)
        self.assertEqual(plan['count'],2)
        s.update_ledger(b['id'],{'note':'保留笔记'})
        patch={'category':'餐饮/饮品','add_tags':['出差','科研']}
        with self.assertRaises(ValueError):
            s.batch_update_ledger(match=match,patch=patch,token=plan['token'])
        self.assertEqual(s.get_ledger(a['id'])['category'],'原分类')
        args=dict(match=match,patch=patch,create_rule=True,token=s.preview_ledger_batch(match=match)['token'],idempotency_key='sample')
        done=s.batch_update_ledger(**args)
        self.assertEqual(done,s.batch_update_ledger(**args))
        self.assertEqual(done['updated'],2)
        self.assertEqual(s.get_ledger(a['id'])['tags'],['出差','科研'])
        self.assertEqual(s.suggest_category(self.base)['source'],'rule')
        with self.assertRaises(ValueError):
            s.batch_update_ledger(**dict(args,patch={'category':'新分类'}))
        s.update_ledger(a['id'],{'category':'后改'})
        undo=s.undo_ledger_batch(done['batch_id'],idempotency_key='rollback')
        self.assertEqual(undo,s.undo_ledger_batch(done['batch_id'],idempotency_key='rollback'))
        self.assertEqual((undo['restored'],len(undo['conflicts'])),(1,1))
        self.assertEqual(s.get_ledger(a['id'])['category'],'后改')
        self.assertEqual(s.get_ledger(b['id'])['note'],'保留笔记')
        self.assertEqual(s.get_ledger(b['id'])['category'],'原分类')
        self.assertTrue(s.list_ledger_batches()[0]['undone'])
        self.assertFalse(s.list_category_rules())

    def test_batch_refuses_false_matches_and_protects_split_transactions(self):
        s=self.s
        a=self.add(category='混合',splits=[dict(category='餐饮',amount_minor=1600)])
        b=self.add(category='原分类')
        entries=[dict(id=r['id'],revision=r['revision']) for r in (a,b)]
        with self.assertRaises(ValueError):
            s.batch_update_ledger(entries=entries,patch={'category':'交通'},remember=True,create_rule='false')
        moved=s.batch_update_ledger(entries=entries,patch={'category':'交通'})
        self.assertEqual(moved['conflicts'],[{'id':a['id'],'reason':'split'}])
        self.assertEqual(s.get_ledger(a['id'])['category'],'混合')
        self.assertEqual(s.get_ledger(b['id'])['category'],'交通')
        self.assertEqual(s.suggest_category(self.base)['source'],'review')
        changed=s.batch_update_ledger(entries=entries,patch={'add_tags':['出差','出差']})
        self.assertEqual(changed['updated'],1)
        stale=s.batch_update_ledger(entries=entries,patch={'add_tags':['测试']})
        self.assertEqual(stale['updated'],0)
        self.assertEqual(len(stale['conflicts']),2)
        self.assertEqual(s.get_ledger(a['id'])['tags'],['出差'])

    def test_native_entry_accepts_organization_and_replays_approved_batch(self):
        from business.worker import Business
        owner=Business(self.path.parent)
        self.addCleanup(owner.meta.close)
        self.addCleanup(owner.apple.close)
        create=owner.invoke('bills','create_ledger',self.base,'entry')
        patch=dict(entries=[dict(id=create['id'],revision=create['revision'])],patch=dict(category='餐饮'))
        receipt=owner.invoke('bills','batch_update_ledger',patch,'batch')
        self.assertEqual(receipt,owner.invoke('bills','batch_update_ledger',patch,'batch'))
        self.assertEqual(owner.bills.get_ledger(create['id'])['category'],'餐饮')
        self.assertEqual(owner.invoke('bills','undo_ledger_batch',{'batch_id':receipt['batch_id']},'undo')['restored'],1)
        self.assertEqual(owner.bills.get_ledger(create['id'])['category'],'')

    def test_split_summaries_do_not_double_count(self):
        s=self.s
        row=self.add(tags=['科研','出差'],project='会议')
        entries=[{'id':row['id'],'revision':row['revision']}]
        with self.assertRaises(ValueError):
            s.batch_update_ledger(entries=entries,patch={'splits':[{'category':'交通','amount_minor':1}]})
        parts=[dict(category='交通',amount_minor=800,project='会议'),dict(category='学习',amount_minor=800,project='实验室')]
        batch=s.batch_update_ledger(entries=entries,patch={'splits':parts})
        data=s.organization_summary(start='2024-02-01',end='2024-02-29',currency='CNY')
        self.assertEqual({x['tag']:x['expense_minor'] for x in data['tags']},{'科研':'1600','出差':'1600'})
        self.assertEqual({x['project']:x['expense_minor'] for x in data['projects']},{'实验室':'800','会议':'800'})
        self.assertEqual(s.undo_ledger_batch(batch['batch_id'])['restored'],1)
        self.assertFalse(s.get_ledger(row['id'])['splits'])


if __name__=='__main__':
    unittest.main()
