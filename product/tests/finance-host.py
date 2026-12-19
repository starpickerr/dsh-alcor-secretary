"""Only synthetic data: the owner boundary, idempotency and data minimization."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.worker import Business


class FinanceHost(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.owner = self.open(self.root)
        self.payload = dict(name='合成午餐',amount_minor=1800,currency='CNY',entry_type='expense',
                            occurred_at='2026-11-06T12:00:00+08:00',status='posted')

    def open(self,root):
        owner = Business(root)
        self.addCleanup(owner.meta.close)
        self.addCleanup(owner.apple.close)
        return owner

    def test_redacts_old_import_receipts_and_uses_content_digest(self):
        params = {'files':[{'name':'fixture.csv','content':'raw-secret'}]}
        old = json.dumps(['bills','import_files',params],sort_keys=True,ensure_ascii=False)
        with self.owner.meta as db:
            db.execute('INSERT INTO operations VALUES(?,?,?)',('old',old,json.dumps({'value':{'imported':1}})))
        worker = self.open(self.root)
        self.assertEqual(worker.invoke('bills','import_files',params,'old'),{'imported':1})
        self.assertNotIn('raw-secret',worker.meta.execute('SELECT fingerprint FROM operations').fetchone()[0])
        with self.assertRaisesRegex(ValueError,'conflict'):
            worker.invoke('bills','import_files',dict(files=[]),'old')
        with patch.object(worker.bills,'import_files',return_value={'ready':0}):
            worker.invoke('bills','import_files',params,'new')
        self.assertNotIn('raw-secret',worker.meta.execute("SELECT fingerprint FROM operations WHERE id='new'").fetchone()[0])

    def test_bills_stay_in_their_profile_when_workers_coexist(self):
        other = self.open(self.root/'other')
        self.owner.invoke('bills','create_ledger',self.payload,'create')
        self.assertEqual(len(self.owner.bills.store.list_ledgers()),1)
        self.assertFalse(other.bills.store.list_ledgers())
        with patch.object(self.owner.bills.store,'list_ledgers',side_effect=AssertionError):
            self.assertFalse(self.owner.records(skip_bills=True))

    def test_concurrent_same_id_never_duplicates_or_changes_an_item(self):
        barrier=Barrier(2)
        def create():
            db=Business(self.root)
            try:
                barrier.wait(timeout=5)
                try:
                    return db.invoke('bills','create_ledger',self.payload,'same')['id']
                except ValueError as exc:
                    self.assertIn('未知',str(exc))
            finally:
                db.meta.close()
                db.apple.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            ids=list(pool.map(lambda _:create(),range(2)))
        self.assertEqual(len(set(filter(None,ids))),1)
        self.assertEqual(len(self.owner.bills.store.list_ledgers()),1)
        with self.assertRaisesRegex(ValueError,'conflict'):
            self.owner.invoke('bills','create_ledger',dict(self.payload,name='other'),'same')

    def test_comparison_rolls_up_real_ids_and_never_converts_or_rounds_early(self):
        def call(method,**args):
            return self.owner.invoke('bills',method,args)
        for amount,day,category in ((100,'2026-10-01','food'),(110,'2026-11-01','food'),(400,'2026-11-02','rent')):
            call('create_ledger',**dict(self.payload,amount_minor=amount,category=category,occurred_at=day+'T11:00:00+08:00'))
        request=dict(start='2026-11-01',end='2026-11-30',baseline_start='2026-10-01',baseline_end='2026-10-31',
                     currency='CNY',exclude_categories=['rent'])
        report=call('finance_compare',**request)
        self.assertEqual((report['delta_minor'],report['change_percent']),('10','10.00'))
        self.assertEqual(report['current']['average_month_minor'],'110')
        entry=call('get_ledger',id=report['categories'][0]['sample_ids'][0],with_projection=True)
        row,=call('query_ledger',category='food',start='2026-11-01')['items']
        self.assertEqual(row['projection_revision'],entry['projection_revision'])
        self.assertEqual(row['id'],entry['id'])
        self.assertEqual(row['amount_minor'],110)
        saved=self.owner.archive(row['id'],row['projection_revision'],True)
        self.assertTrue(saved['archived'])
        self.assertTrue(call('get_ledger',id=row['id'],with_projection=True)['archived'])
        self.assertEqual(call('finance_amount',amount='1.234',currency='KWD')['amount_minor'],'1234')
        self.assertEqual(call('finance_amount',amount_minor='1',base_minor='3',currency='CNY')['percent'],'33.33')
        with self.assertRaises(ValueError): call('finance_amount',amount='1.01',currency='JPY')
        with self.assertRaises(ValueError): call('list_accounts',idempotency_key='forged')
        csv=call('export_ledger_csv',start='2026-10-01',end='2026-11-30',filters={'category':'food'})['content']
        self.assertIn('food',csv)
        self.assertNotIn('rent',csv)

if __name__=='__main__':
    unittest.main()
