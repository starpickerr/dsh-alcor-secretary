"""Contract coverage: no live user profile, credentials, or EventKit."""
import json
from pathlib import Path
import sqlite3
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.bills.domain import links


class LinksTest(unittest.TestCase):
    def setUp(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute('CREATE TABLE settings(key TEXT PRIMARY KEY,document TEXT)')
        db.execute('CREATE TABLE projection(id TEXT PRIMARY KEY,archived INTEGER)')
        self.catalog = {}
        self.alerts = [dict(kind='large',id='A',entry_ids=['E'],currency='CNY',amount_minor='80000',
                            reason='private note',title='private supplier',decision=None,date='2026-12-10')]
        bills = Mock()
        bills.financial_insights.return_value = dict(alerts=self.alerts)
        bills.query_ledger.return_value = dict(totals=[dict(currency='CNY',income_minor='4222',expense_minor='500')])
        bills.get_obligation.return_value = dict(kind='advance',state='open',id='E',name='private supplier')
        store = SimpleNamespace(get_source_item_by_key=lambda s,a,i:self.catalog.get(i))
        self.owner = SimpleNamespace(meta=db,bills=bills,apple_native=False,source_group_settings=lambda:{'alcor_bills':True},
            source_settings=lambda:[],briefing=SimpleNamespace(store=store,actions=SimpleNamespace(preferences=lambda:{'time_zone':'UTC'})),
            invoke=Mock(return_value=dict(id='T',status='todo')))
        self.when = '2099-12-10T10:00:00+08:00'

    def test_digest_only_after_saved_and_no_private_details(self):
        def read():return links.briefing_source(self.owner,'2026-12-13T04:00:00Z')['items']
        item,=read()
        self.assertNotIn('private',json.dumps(item))
        self.assertEqual('E',item['payload']['finance_link']['id'])
        self.assertEqual(read(),[item])
        self.catalog[item['source_id']] = (SimpleNamespace(payload=item['payload']),None)
        self.assertEqual(read(),[])
        self.alerts[0]['amount_minor']='90000'
        self.assertEqual(len(read()),1)
        self.alerts[0]['decision']='ignore'
        self.assertEqual(read(),[])

    def test_no_collection_when_disabled_and_no_unrequested_summary(self):
        self.owner.source_group_settings=lambda:{'alcor_bills':False}
        disabled=links.briefing_source(self.owner,'2026-12-13T04:00:00Z',focus='本月财务报告')
        self.assertEqual(disabled['items'],[])
        self.owner.bills.financial_insights.assert_not_called()
        self.owner.bills.query_ledger.assert_not_called()
        self.alerts.clear()
        self.owner.source_group_settings=lambda:{'alcor_bills':True}
        links.briefing_source(self.owner,'2026-12-13T04:00:00Z')
        self.owner.bills.query_ledger.assert_not_called()
        links.dispatch(self.owner,'set_finance_briefing',dict(period='monthly',currency='CNY'),'r1')
        summary,=links.briefing_source(self.owner,'2026-12-13T04:00:00Z')['items']
        self.assertEqual('2026-11-01',self.owner.bills.query_ledger.call_args.kwargs['start'])
        self.assertIn('42.22',summary['snippet'])
        self.assertNotIn('private',summary['snippet'])

    def test_manual_link_is_idempotent_and_completion_never_settles_money(self):
        args=dict(kind='reimbursement',id='E',domain='tasks',when=self.when)
        saved=links.dispatch(self.owner,'link_finance_reminder',args,'first')
        self.assertEqual(saved['target_id'],'T')
        self.assertNotIn('private',str(self.owner.invoke.call_args))
        self.owner.invoke.return_value=dict(id='T',status='completed')
        same=links.dispatch(self.owner,'link_finance_reminder',args,'second')
        self.assertEqual(same['status'],'completed')
        self.assertEqual(sum(call.args[1]=='create_todo' for call in self.owner.invoke.call_args_list),1)
        self.assertFalse(same['settled'])
        self.owner.bills.settle_obligation.assert_not_called()
        rows=[{'id':'T','kind':'task','business':{'id':'T'}}]
        links.decorate(self.owner,rows)
        self.assertEqual('E',rows[0]['business']['finance_link']['id'])
        self.owner.bills.get_obligation.return_value['state']='settled'
        self.assertTrue(links.dispatch(self.owner,'finance_links',{},None)['items'][0]['settled'])

    def test_forbidden_or_unconfirmed_reminders_are_not_replayed(self):
        args=dict(kind='reimbursement',id='E',domain='calendar',when=self.when)
        self.owner.invoke.side_effect=RuntimeError('unknown')
        with self.assertRaises(RuntimeError):
            links.dispatch(self.owner,'link_finance_reminder',args,'first')
        with self.assertRaises(ValueError):
            links.dispatch(self.owner,'link_finance_reminder',args,'second')
        self.assertEqual(self.owner.invoke.call_count,1)
        with self.assertRaises(ValueError):
            links.dispatch(self.owner,'link_finance_reminder',dict(args,domain='bills'),'third')


class OwnerIntegration(unittest.TestCase):
    def open(self, native=False):
        import os
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from business.worker import Business
        temp=TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env=patch.dict(os.environ,ALCOR_DEV='1',DSH_HOME=temp.name)
        env.start()
        self.addCleanup(env.stop)
        worker=Business(Path(temp.name)/'alcor/business',apple_native=native)
        self.addCleanup(worker.meta.close)
        self.addCleanup(worker.apple.close)
        worker.source_group_settings({'alcor_bills':True})
        return worker

    def advance(self,worker,kind='advance'):
        return worker.invoke('bills','create_ledger',dict(name='Confidential vendor',entry_type='expense',kind=kind,
            note='Private memo',currency='CNY',amount_minor=4500,occurred_at='2026-10-12T10:00:00+08:00'), 'a')

    def test_real_worker_local_and_mock_apple_links(self):
        for native in (False,True):
            with self.subTest(native=native):
                w=self.open(native)
                row=self.advance(w)
                def link(domain,key):
                    return w.invoke('bills','link_finance_reminder',dict(kind='reimbursement',id=row['id'],domain=domain,when='2099-12-11T09:00:00+08:00'),key)
                first=link('tasks','create')
                self.assertEqual(first,link('tasks','retry'))
                task,=w.source_tasks() if native else [r['business'] for r in w.records() if r['kind']=='task']
                self.assertEqual(dict(kind='reimbursement',id=row['id']),task['finance_link'])
                self.assertNotIn('Confidential',task['title'])
                w.invoke('tasks','complete_todo',dict(todo_id=task['id'],completed=True),'complete')
                updated,=w.invoke('bills','finance_links',{})['items']
                self.assertEqual('completed',updated['status'])
                self.assertFalse(updated['settled'])
                self.assertEqual('scheduled',link('calendar','calendar')['status'])
                event,=w.apple_source('range','calendar',start='2099-12-10T00:00:00Z',end='2099-12-12T00:00:00Z')['rows']
                self.assertEqual(row['id'],event['finance_link']['id'])
                self.assertEqual(1,len(w.bills.store.list_ledgers()))

    def test_briefing_commit_suppresses_duplicate_without_consuming_preview(self):
        w=self.open()
        row=self.advance(w)
        stamp='2026-12-13T04:00:00Z'
        source=w.local_source('alcor_bills',stamp)
        fact,=source['items']
        self.assertTrue(fact['payload']['finance_link']['id']==row['id'])
        self.assertNotIn('Private memo',json.dumps(source))
        self.assertNotIn('Confidential vendor',json.dumps(source))
        self.assertEqual(w.local_source('alcor_bills',stamp),source)
        w.generated_briefing(dict(date='2026-12-13',notes=''),'synthetic-bills',[source],run_at=stamp,local_only=True)
        self.assertEqual([],w.local_source('alcor_bills','2026-12-14T04:00:00Z')['items'])
        w.invoke('bills','settle_obligation',dict(id=row['id'],expectedRevision=row['revision'],amount_minor=1600,occurred_at='2026-12-14T00:00:00Z'),'settle')
        updated,=w.local_source('alcor_bills','2026-12-14T04:30:00Z')['items']
        self.assertIn('29.00',updated['snippet'])

    def test_loan_and_subscription_validate_origin_and_existing_targets(self):
        w=self.open()
        loan=self.advance(w,'lend')
        sub=w.invoke('bills','save_subscription',dict(payload=dict(name='Video',start='2024-01-01',amount_minor=900)),'sub')
        args=dict(kind='loan',id=loan['id'],domain='tasks',when='2099-12-10T01:00:00Z')
        with self.assertRaises(ValueError):
            w.invoke('bills','link_finance_reminder',dict(args,kind='subscription'),'wrong')
        w.invoke('bills','link_finance_reminder',args,'first')
        target=w.invoke('tasks','create_todo',dict(payload=dict(title='Manual')),'existing')
        w.invoke('bills','link_finance_reminder',dict(kind='subscription',id=sub['id'],domain='tasks',target_id=target['id']),'second')
        with self.assertRaises(ValueError):
            w.invoke('bills','link_finance_reminder',dict(kind='subscription',id=sub['id'],domain='tasks',target_id=target['id']+'@2030-01-01'),'forged')
        with self.assertRaises(ValueError):
            w.invoke('bills','link_finance_reminder',dict(args,when='2099-12-15T01:00:00Z'),'different')
        self.assertEqual(2,len(w.tasks.list_todos()))
        self.assertEqual(2,len(w.invoke('bills','finance_links',{})['items']))
        self.assertEqual(1,len(w.bills.store.list_ledgers()))


if __name__=='__main__':
    unittest.main()
