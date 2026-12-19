"""Isolated native owner tests; no profile, credentials, or account connections."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import sqlite3
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.bills.domain.service import BillsService
from business.bills.domain.store import BillStore


class Ledger(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)/'bills.sqlite3'
        self.s = BillsService(BillStore(self.path))

    def add(self, amount=1000, kind='expense', **fields):
        data = dict(name='饭', amount_minor=amount, occurred_at='2024-02-29T22:30:00Z',kind=kind,category='餐饮')
        return self.s.create_ledger(dict(data,**fields))

    def test_cross_period(self):
        purchase=self.add(splits=[dict(category='甲',amount_minor=499),dict(category='乙',amount_minor=501)])
        for amount,day in [(250,'2024-03-02'),(249,'2025-01-05')]:
            self.add(amount,'refund',original_id=purchase['id'],occurred_at=day)
        self.assertEqual(499,self.s.get_ledger(purchase['id'])['refunded_minor'])
        with self.assertRaises(ValueError):
            self.add(502,'refund',original_id=purchase['id'])
        with self.assertRaises(ValueError):
            self.s.update_ledger(purchase['id'],dict(amount_minor=400,splits=[]))
        with self.assertRaises(ValueError):
            self.add(1,'refund',currency='JPY',original_id=purchase['id'])
        report=self.s.finance_report(2024,2)
        self.assertEqual(report['totals']['expense_minor'],'501')
        self.assertEqual(sum(int(r['amount_minor']) for r in report['categories']),501)
        self.assertEqual(report['days'],29)
        self.assertEqual(self.s.finance_report(2024,3,basis='cash')['totals']['income_minor'],'250')
        self.assertEqual(self.s.finance_report(2025)['totals']['income_minor'],'0')
        self.assertEqual(self.s.query_ledger(start='2024-03-01',end='2024-03-01',timezone='Asia/Shanghai')['total'],1)

    def test_financial_effects(self):
        for kind in ['transfer','topup','withdrawal','credit_repayment','lend','borrow','loan_repayment',
                     'loan_collection','advance','reimbursement','adjustment','reversal']:
            self.add(kind=kind,entry_type='expense' if kind in ('adjustment','reversal') else None)
        self.add(kind='income')
        self.add(400,exclude_budget=True)
        self.add(500,status='reversed')
        self.add(200,status='pending')
        totals=self.s.query_ledger()['totals'][0]
        self.assertEqual((totals['income_minor'],totals['expense_minor'],totals['budget_minor']),('1000','400','0'))

    def test_no_guessed_fx_and_coverage(self):
        fx=dict(currency='CNY',rate='0.0500',at='2024-02-01T00:00:00+08:00',source='manual')
        self.add(100,currency='JPY',fx=fx)
        self.add(250,currency='CNY')
        self.add(999,currency='USD')
        self.add(100,status='pending',currency='EUR')
        converted=self.s.query_ledger(convert_to='CNY')['converted']
        self.assertEqual((converted['covered_count'],converted['missing_count']),(2,1))
        self.assertEqual(converted['totals']['expense_minor'],'750')
        self.assertEqual(converted['sources'][0]['at'],fx['at'])
        self.assertEqual(self.s.query_ledger(convert_to='JPY',currency='USD')['converted']['missing_count'],1)

    def test_transfer_receiver_filters_use_receiver_direction(self):
        a=self.s.create_account('A')['id']
        b=self.s.create_account('B')['id']
        self.add(kind='transfer',account_id=a,to_account_id=b)
        self.assertEqual(self.s.query_ledger(account_id=b,basis='cash',entry_type='income')['total'],1)
        self.assertEqual(self.s.query_ledger(account_id=b,basis='cash',entry_type='expense')['total'],0)
        self.assertEqual(self.s.query_ledger(account_id=a,basis='cash',entry_type='expense')['total'],1)
        self.assertEqual(self.s.query_ledger()['totals'][0]['expense_minor'],'0')

    def test_filters(self):
        for i in range(5):
            self.add(100+i,tags=['出差','会议'],project='稿件',channel='微信',counterparty='100%_test')
        self.add()
        ret=self.s.query_ledger(offset=1,limit=2,q='%_',min_minor=101,channel='微信',project='稿件',tag='会议',sort='amount_desc')
        self.assertEqual(ret['total'],4)
        self.assertEqual([r['amount_minor'] for r in ret['items']],[103,102])
        self.assertEqual(ret['totals'][0]['expense_minor'],'410')
        with self.assertRaises(ValueError):
            self.s.query_ledger(sort='invalid')
        with self.assertRaises(ValueError):
            self.add(splits=[dict(category='甲',amount_minor=1)])

    def test_same_currency_fx_never_disagrees_with_query_totals(self):
        quote=dict(currency='CNY',rate='2',at='2024-01-01T00:00:00Z',source='synthetic')
        with self.assertRaises(ValueError):
            self.add(100,currency='CNY',fx=quote)
        row=self.add(100,currency='CNY',fx=dict(quote,rate='1.00'))
        self.assertEqual(str(row['fx']['converted_minor']),
                         self.s.query_ledger(convert_to='CNY')['converted']['totals']['expense_minor'])

    def test_money_and_fx(self):
        fx=dict(currency='KWD',rate='0.1255',at='2024-01-01T00:00:00Z',source='manual')
        self.assertEqual(self.add(1,currency='JPY',fx=fx)['fx']['converted_minor'],126)
        with self.assertRaises(ValueError):
            self.add(11,fx=dict(fx,rate=0.25))
        with self.assertRaises(ValueError):
            self.add(5.5)
        self.assertEqual(self.s.finance_report(2024,currency='JPY')['totals']['expense_minor'],'1')

    def test_migrate_twice(self):
        original=self.add()
        with self.s.store.transaction() as db:
            db.execute('DROP TABLE ledger_extensions')
        for _ in range(2):
            self.s=BillsService(BillStore(self.path))
            self.assertEqual(self.s.get_ledger(original['id'])['kind'],'expense')
            self.assertEqual(self.s.list_ledger(2024,2)[0]['id'],original['id'])
            with self.s.store.transaction() as db:
                self.assertEqual(db.execute('pragma integrity_check').fetchone()[0],'ok')
                self.assertFalse(db.execute('pragma foreign_key_check').fetchall())


    def test_cache_revision_rollback_and_external_commit(self):
        uid=self.add()['id']
        report=self.s.finance_report(2024,2)
        report['totals']['expense_minor']='mutated'
        self.assertEqual(self.s.finance_report(2024,2)['totals']['expense_minor'],'1000')
        self.assertEqual(self.s.query_ledger()['total'],1)
        with self.assertRaisesRegex(ValueError,'abort'):
            with self.s.store.transaction():
                self.s.update_ledger(uid,dict(amount_minor=750),expected_revision=1)
                self.assertEqual(self.s.finance_report(2024,2)['totals']['expense_minor'],'750')
                raise ValueError('abort')
        self.assertEqual(self.s.finance_report(2024,2)['totals']['expense_minor'],'1000')
        other=BillsService(BillStore(self.path))
        other.update_ledger(uid,dict(amount_minor=400),expected_revision=1)
        self.assertEqual(self.s.finance_report(2024,2)['totals']['expense_minor'],'400')
        self.assertEqual(self.s.query_ledger()['totals'][0]['expense_minor'],'400')
        with self.assertRaises(ValueError):
            self.s.update_ledger(uid,dict(amount_minor=1),expected_revision=1)

    def test_inbound_transfer_and_precise_aggregation(self):
        row=self.add(kind='transfer',entry_type='income')
        saved=self.s.update_ledger(row['id'],dict(note='test'))
        self.assertEqual(saved['entry_type'],'income')
        for _ in range(2):
            self.add(2**62)
        self.assertEqual(self.s.query_ledger()['totals'][0]['expense_minor'],str(2**63))
        self.assertEqual(self.s.finance_report(2024)['totals']['expense_minor'],str(2**63))
        with self.assertRaisesRegex(ValueError,'范围'):
            self.s.list_statements()

    def test_reversal_and_pending_not_double_counted(self):
        base=self.add(600)
        refund=self.add(200,'refund',original_id=base['id'],status='pending')
        self.assertEqual(self.s.query_ledger()['totals'][0]['expense_minor'],'600')
        self.s.update_ledger(refund['id'],dict(status='posted'))
        self.add(400,'reversal',original_id=base['id'],entry_type='income')
        self.assertEqual(self.s.query_ledger()['totals'][0]['expense_minor'],'0')
        with self.assertRaises(ValueError):
            self.add(1,'refund',original_id=base['id'])
        with self.assertRaises(ValueError):
            self.s.update_ledger(base['id'],dict(status='reversed'))
        self.assertEqual(self.s.ledger_periods(),[dict(year=2024,month=2,currency='CNY',count=3)])

    def test_month_cards_match_report_basis_cutoff_and_currency_in_a_single_pass(self):
        purchase=self.add(10000,occurred_at='2024-01-02',splits=[
            dict(category='娱乐',amount_minor=3300),dict(category='学习',amount_minor=6700)])
        self.add(3000,'refund',original_id=purchase['id'],occurred_at='2024-02-01')
        self.add(2100,exclude_budget=True,occurred_at='2024-01-07')
        self.add(25000,'income',occurred_at='2024-01-01')
        self.add(780,'borrow',occurred_at='2024-01-01')
        self.add(4030,'transfer',occurred_at='2024-01-02')
        self.add(1000,status='pending',occurred_at='2024-01-03')
        self.add(1000,status='reversed',occurred_at='2024-01-04')
        self.add(400,'income',occurred_at='2024-02-29')
        self.add(300,'income',currency='JPY',occurred_at='2024-02-28')
        self.add(12345,occurred_at='2023-12-29')
        as_of='2024-02-28'
        for basis,income,expense in [('consumption','25000','9100'),('cash','25780','16130')]:
            feb,jan=self.s.ledger_periods(2024,'CNY',basis=basis,as_of=as_of)
            self.assertEqual((jan['month'],jan['count'],jan['income_minor'],jan['expense_minor']),(1,7,income,expense))
            self.assertEqual((feb['month'],feb['count'],feb['income_minor']),(2,2,'3000' if basis=='cash' else '0'))
            for record in [feb,jan]:
                report=self.s.finance_report(2024,record['month'],currency='CNY',basis=basis,as_of=as_of)
                for field in ('income_minor','expense_minor'):
                    self.assertEqual(record[field],report['totals'][field])
        self.assertEqual(self.s.ledger_periods(2024,'CNY',as_of='2024-02-29')[0]['income_minor'],'400')
        self.assertEqual(len(self.s.ledger_periods(2024)),3)
        self.add(500,'refund',original_id=purchase['id'],occurred_at='2025-01-03')
        self.assertEqual(self.s.ledger_periods(2024,'CNY')[-1]['expense_minor'],'8600')
        with self.assertRaises(ValueError):
            self.s.ledger_periods(2024,'CNY',basis='unknown')

    def test_month_cards_exact_totals_and_local_boundary_without_detail_calls(self):
        from unittest.mock import patch
        for _ in range(2):
            self.add(2**62,occurred_at='2023-12-31T23:30:00Z')
        with patch.object(self.s,'finance_report',side_effect=AssertionError('per-month detail query')), \
             patch.object(self.s.store,'list_ledgers',side_effect=AssertionError('unbounded full ledger')):
            records=self.s.ledger_periods(2024,'CNY',timezone='Asia/Shanghai')
            self.assertEqual(records,[dict(year=2024,month=1,currency='CNY',count=2,
                                           income_minor='0',expense_minor=str(2**63))])
            self.assertEqual(self.s.ledger_periods(2024,'CNY'),[])

    def test_same_progress_with_leap_year(self):
        self.add(100,occurred_at='2024-01-28')
        self.add(200,occurred_at='2024-01-30')
        self.add(300,occurred_at='2024-02-28')
        self.add(400,occurred_at='2024-02-29')
        report=self.s.finance_report(2024,2,as_of='2024-02-28')
        self.assertEqual(report['totals']['expense_minor'],'300')
        self.assertEqual(report['previous']['expense_minor'],'100')
        self.assertTrue(report['trend'][-1]['future'])
        self.assertEqual(self.s.finance_report(2024,as_of='2024-02-29')['previous_end'],'2023-02-28')

    def test_migration_failure_rolls_back_all_ddl(self):
        from unittest.mock import patch
        from business.bills.domain.store import load_schema_sql
        with patch('business.bills.domain.store.load_schema_sql',return_value=load_schema_sql()+
                   '\nCREATE TABLE temporary_marker (id); INVALID SQL;'):
            with self.assertRaises(sqlite3.OperationalError):
                BillStore(self.path)
        self.assertNotIn('temporary_marker',BillStore(self.path).table_names())

if __name__=='__main__':
    unittest.main()
