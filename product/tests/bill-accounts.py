"""Only synthetic local ledger entries, never a desktop profile."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.bills.domain.service import BillsService
from business.bills.domain.store import BillStore

START = '2024-02-29T18:00:00+08:00'
END = '2024-03-01T10:00:00+08:00'


class Accounts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'bills.sqlite3'
        self.s = BillsService(BillStore(self.path))

    def entry(self, kind, amount=60000, **extra):
        direction = 'income' if kind in ('borrow','income') else 'expense'
        return self.s.create_ledger(dict(name='合成流水',kind=kind,entry_type=direction,amount_minor=amount,
                                         currency='CNY',occurred_at=START,**extra))

    def test_account_transfer_adjustment_and_archive(self):
        self.assertEqual(self.s.list_accounts(),[])
        cash = self.s.create_account('现金',kind='cash',opening_minor=12000,idempotency_key='same')
        self.assertEqual(cash,self.s.create_account('现金',kind='cash',opening_minor=12000,idempotency_key='same'))
        self.assertEqual(cash['balance_kind'],'estimated')
        with self.assertRaises(ValueError):
            self.s.create_account('其他',idempotency_key='same')
        card = self.s.create_account('卡',kind='credit',opening_minor=-600,complete=True)
        self.assertEqual(card['balance_kind'],'book')
        first,second = cash['id'],card['id']
        args = dict(account_id=first,to_account_id=second,amount_minor=1000,occurred_at=START,idempotency_key='move')
        transfer = self.s.transfer_funds(**args)
        self.assertEqual(self.s.transfer_funds(**args)['id'],transfer['id'])
        self.s.adjust_balance(second,-200,END)
        self.entry('expense',300,account_id=first)
        self.entry('expense',400,status='pending',account_id=first)
        self.entry('income',800,status='reversed',account_id=first)
        self.assertEqual(self.s.get_account(first)['balance_minor'],'10700')
        self.assertEqual(self.s.get_account(second)['balance_minor'],'200')
        self.assertEqual(self.s.query_ledger(account_id=second)['total'],2)
        totals, = self.s.query_ledger()['totals']
        self.assertEqual((totals['expense_minor'],totals['income_minor']),('300','0'))
        closed = self.s.update_account(first,{'archived':True},cash['revision'])
        self.assertEqual([x['id'] for x in self.s.list_accounts()],[second])
        self.assertEqual(len(self.s.list_accounts(include_archived=True)),2)
        with self.assertRaises(ValueError):
            self.s.adjust_balance(first,300,END)
        with self.assertRaises(ValueError):
            self.s.update_account(first,{'archived':False},cash['revision'])
        self.s.update_account(first,{'archived':False},closed['revision'])
        self.assertEqual(len(self.s.list_accounts()),2)

    def test_optional_accounts_validation_and_exact_balance(self):
        self.entry('income')
        for bad in (True, 1.5, '2', 2**63):
            with self.assertRaises(ValueError):
                self.s.create_account('无效',opening_minor=bad)
        cny = self.s.create_account('人民币',opening_minor=9007199254740991)['id']
        jpy = self.s.create_account('日元',currency='JPY')['id']
        for target in (cny,jpy,'unknown'):
            with self.assertRaises((ValueError, KeyError)):
                self.s.transfer_funds(cny,target,100,START)
        self.assertEqual(self.s.get_account(cny)['entry_count'],0)
        self.s.adjust_balance(cny,100,START)
        self.assertEqual(self.s.get_account(cny)['balance_minor'],'9007199254741091')

    def test_reimbursement_reclassify_replay_partial_full_and_reversal(self):
        row = self.entry('expense')
        patch = dict(kind='advance',proof_refs=['receipt-123'],due_on='2024-02-29')
        item = self.s.save_obligation(row['id'],patch,row['revision'])
        self.assertEqual(item['proof_refs'],['receipt-123'])
        result = self.s.list_obligations(state='overdue',as_of='2024-03-01')
        self.assertEqual(result['total'],1)
        self.assertEqual(result['totals'][0]['reimbursement_minor'],'60000')
        self.assertEqual(self.s.list_obligations(state='overdue',as_of='2024-02-29')['total'],0)
        with self.assertRaises(ValueError):
            self.s.save_obligation(row['id'],dict(due_on='2024-02-30'),item['revision'])
        with self.assertRaises(ValueError):
            self.s.save_obligation(row['id'],dict(proof_refs=['../../private']),item['revision'])
        first = self.s.settle_obligation(row['id'],10000,END,item['revision'],idempotency_key='first')
        self.assertEqual(first,self.s.settle_obligation(row['id'],10000,END,item['revision'],idempotency_key='first'))
        updated = first['obligation']
        self.assertEqual((updated['state'],updated['remaining_minor']),('partial','50000'))
        with self.assertRaises(ValueError):
            self.s.settle_obligation(row['id'],100,END,item['revision'])
        with self.assertRaises(ValueError):
            self.s.settle_obligation(row['id'],50001,END,updated['revision'])
        last = self.s.settle_obligation(row['id'],50000,END,updated['revision'])
        self.assertEqual(last['obligation']['state'],'settled')
        reopened = BillsService(BillStore(self.path))
        self.assertEqual(len(reopened.get_obligation(row['id'])['settlements']),2)
        reopened.update_ledger(last['entry']['id'],{'status':'reversed'},expected_revision=last['entry']['revision'])
        self.assertEqual(reopened.get_obligation(row['id'])['remaining_minor'],'50000')
        self.assertEqual(reopened.get_obligation(row['id'])['proof_refs'],['receipt-123'])

    def test_borrow_lend_multiple_repayments_and_currency_separation(self):
        for kind,receipt in [('lend','loan_collection'),('borrow','loan_repayment')]:
            row = self.entry(kind)
            for value in (20000,40000):
                new = self.s.settle_obligation(row['id'],value,END,row['revision'])
                self.assertEqual(new['entry']['kind'],receipt)
                row = new['obligation']
            self.assertEqual(row['state'],'settled')
        self.s.create_ledger(dict(name='外币',entry_type='income',currency='JPY',kind='borrow',occurred_at=END,amount_minor=99))
        totals = {r['currency']:r for r in self.s.list_obligations()['totals']}
        self.assertEqual(totals['CNY']['receivable_minor'],'0')
        self.assertEqual(totals['JPY']['payable_minor'],'99')
        for row in self.s.query_ledger()['totals']:
            self.assertEqual((row['income_minor'],row['expense_minor'],row['budget_minor']),('0','0','0'))

    def test_concurrent_settlement_and_stale_edits(self):
        row = self.entry('advance',100)
        workers = [BillsService(BillStore(self.path)) for _ in range(2)]
        def settle(s):
            try:
                return s.settle_obligation(row['id'],80,END,row['revision'])['entry']['amount_minor']
            except ValueError:
                return 0
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(settle,workers)),[0,80])
        self.assertEqual(self.s.get_obligation(row['id'])['remaining_minor'],'20')


if __name__=='__main__':
    unittest.main()
