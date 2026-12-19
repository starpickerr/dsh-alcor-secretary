"""Reproduce finance errors with two isolated owner stores, never live peers."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.worker import Business
from business.peer_bills import apply, records, validate
from business.peer_sync import invoke, LocalChanged, DependencyPending
from business.bills.domain.reports import statement_reports

START = '2024-12-31T23:59:59+08:00'
END = '2025-01-03T08:30:00+08:00'
LEGACY = {'amount_minor','currency','category','name','note','entry_type','txn_type','counterparty',
          'occurred_at','status','account_id','planned_payment_id','archived'}


class FinanceReplication(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.a,self.b = [Business(Path(tmp.name)/name) for name in ('a','b')]
        for owner in (self.a,self.b):
            self.addCleanup(owner.apple.close)
            self.addCleanup(owner.meta.close)

    def add(self, identifier, kind, amount, **kwargs):
        return self.a.bills.create_ledger(dict(id=identifier,name='合成流水',kind=kind,currency='CNY',
                amount_minor=amount,occurred_at=kwargs.pop('occurred_at',START),**kwargs))

    def nine(self):
        self.add('purchase','expense',5000)
        # Materialize before the following year's refunds arrive.
        self.assertEqual(statement_reports(self.a.bills,'yearly',2024)[0]['expense_minor'],'5000')
        self.add('first','refund',1500,original_id='purchase',occurred_at=END)
        self.add('second','refund',500,original_id='purchase',occurred_at=END)
        for parent,child in [('advance','reimbursement'),('lend','loan_collection'),('borrow','loan_repayment')]:
            self.add(parent,parent,2500)
            self.add(child,child,1200,original_id=parent,occurred_at=END)

    def check_totals(self, owner):
        service = owner.bills
        result = service.query_ledger()
        self.assertEqual(result['total'],9)
        totals, = result['totals']
        self.assertEqual((totals['expense_minor'],totals['income_minor'],totals['budget_minor']),('3000','0','3000'))
        self.assertEqual((totals['cash_in_minor'],totals['cash_out_minor']),('6900','11200'))
        self.assertEqual(statement_reports(service,'yearly',2024)[0]['expense_minor'],'3000')
        self.assertEqual(service.finance_report(2024,12)['totals']['expense_minor'],'3000')
        self.assertEqual(service.finance_report(2025,1)['totals']['income_minor'],'0')
        self.assertEqual(service.finance_report(2025,1,basis='cash')['totals']['income_minor'],'4400')
        self.assertEqual(service.get_ledger('purchase')['refunded_minor'],2000)
        amounts, = service.list_obligations()['totals']
        self.assertEqual([amounts[k] for k in ('reimbursement_minor','receivable_minor','payable_minor')],['1300']*3)

    def test_owner_projection_and_old_envelope(self):
        self.nine()
        self.check_totals(self.a)
        state = records(self.a,'bills')
        key = 'ledger:first'
        with self.assertRaises(DependencyPending):
            apply(self.b,'bills',key,state[key])
        self.assertFalse(records(self.b,'bills'))
        self.assertEqual(state[key]['finance_v2']['original_id'],'ledger:purchase')
        for name in ('purchase','advance','lend','borrow','first','second','loan_collection','loan_repayment','reimbursement'):
            k = 'ledger:'+name
            apply(self.b,'bills',k,state[k])
            apply(self.b,'bills',k,state[k])
        self.check_totals(self.b)
        self.assertEqual(state,records(self.b,'bills'))
        old = {k:v for k,v in state[key].items() if k in LEGACY}
        validate('bills',key,old)
        with self.assertRaises(LocalChanged):
            apply(self.b,'bills',key,dict(old,note='legacy edit'))
        self.assertEqual(state,records(self.b,'bills'))

    def test_journal_child_first_roundtrip_then_ordinary_edit(self):
        self.nine()
        events = invoke(self.a,'export','bills','a'*64)['events']
        self.assertEqual(len(events),9)
        child = next(event for event in events if event['key']=='ledger:first')
        status = invoke(self.b,'receive','bills','b'*64,events=[child])
        self.assertEqual(status['pending'],1)
        self.assertEqual(status['pendingItems'][0]['reason'],'dependency')
        self.assertIsNone(self.b.bills.get_ledger('first'))
        status = invoke(self.b,'receive','bills','b'*64,events=list(reversed(events)))
        self.assertEqual(status['pending'],0)
        self.assertFalse(status['conflicts'])
        self.check_totals(self.b)
        self.assertEqual(invoke(self.b,'receive','bills','b'*64,events=events)['accepted'],0)
        self.b.bills.update_ledger('first',dict(note='return edit'))
        related = invoke(self.b,'export','bills','b'*64)['events']
        self.assertEqual(invoke(self.a,'receive','bills','a'*64,events=related)['pending'],0)
        self.assertEqual(self.a.bills.get_ledger('first')['note'],'return edit')
        self.check_totals(self.a)
        self.assertEqual(records(self.a,'bills'),records(self.b,'bills'))

    def test_import_identity_maps_to_different_local_parent(self):
        # Same external order, independently imported on two devices.
        key = 'a'*64
        for owner,identifier in ((self.a,'a-local'),(self.b,'b-local')):
            owner.bills.create_ledger(dict(id=identifier,name='payment',entry_type='expense',amount_minor=1600,occurred_at=START))
            with owner.bills.store.transaction() as db:
                db.execute('INSERT INTO bill_import_sources VALUES(?,?,?)',(key,'b'*64,identifier))
        self.add('credit','refund',400,original_id='a-local',occurred_at=END)
        with self.a.bills.store.transaction() as db:
            db.execute("INSERT INTO bill_import_sources VALUES (?,?,'credit')",('c'*64,'d'*64))
        refund_key = 'import:'+'c'*64
        value = records(self.a,'bills')[refund_key]
        self.assertEqual(value['entry']['finance_v2']['original_id'],'import:'+key)
        apply(self.b,'bills',refund_key,value)
        self.assertEqual(self.b.bills.get_ledger('b-local')['refunded_minor'],400)
        self.assertEqual(records(self.b,'bills')[refund_key],value)
        self.assertEqual(self.b.bills.query_ledger()['totals'][0]['expense_minor'],'1200')

    def test_invalid_cross_currency_and_overpayment_do_not_mutate_owner(self):
        self.add('purchase','expense',5000)
        self.add('refund','refund',2000,original_id='purchase',occurred_at=END)
        state = records(self.a,'bills')
        apply(self.b,'bills','ledger:purchase',state['ledger:purchase'])
        before = records(self.b,'bills')
        for changes in ({'currency':'JPY'}, {'amount_minor':'5001'}, {'entry_type':'expense'}):
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):
                    apply(self.b,'bills','ledger:refund',dict(state['ledger:refund'],**changes))
                self.assertEqual(records(self.b,'bills'),before)

    def test_new_fields_roundtrip_with_old_ordinary_records(self):
        self.add('ordinary','income',100)
        self.add('split','expense',300,channel='card',project='p',fixed=True,exclude_budget=True,
                 tags=['a','b'],splits=[dict(amount_minor=200,category='A'),dict(amount_minor=100,category='B')],
                 fx=dict(currency='USD',at=START,rate='0.15',source='synthetic'))
        state = records(self.a,'bills')
        self.assertEqual(set(state['ledger:ordinary']),LEGACY)
        for key,value in state.items():
            apply(self.b,'bills',key,value)
        self.assertEqual(records(self.b,'bills'),state)
        entry = self.b.bills.get_ledger('split')
        self.assertEqual(entry['tags'],['a','b'])
        self.assertEqual(entry['fx']['converted_minor'],45)
        self.assertEqual(entry['splits'][1]['amount_minor'],100)
        totals, = self.b.bills.query_ledger()['totals']
        self.assertEqual((totals['income_minor'],totals['expense_minor'],totals['budget_minor']),('100','300','0'))


if __name__ == '__main__':
    unittest.main()
