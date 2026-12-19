"""Verify the exact fixture that is used for desktop acceptance, in isolation."""
from collections import Counter
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.worker import Business
from seed_test_data import seed_finance


class Fixture(unittest.TestCase):
    def test_seed_restart_and_scope(self):
        with tempfile.TemporaryDirectory() as root:
            owner = Business(Path(root))
            calls = Counter()
            def invoke(domain,method,args,key):
                self.assertEqual(domain,'bills')
                self.assertTrue(key)
                calls[method] += 1
                return owner.invoke(domain,method,args,key)
            try:
                with self.assertRaises(ValueError):
                    seed_finance(invoke,tag='../unsafe')
                self.assertFalse(calls)
                demo = seed_finance(invoke)
                self.assertGreaterEqual(demo['entries'],250)
                self.assertEqual(owner.bills.query_ledger()['total'],demo['entries'])
                self.assertEqual(seed_finance(invoke),demo)
            finally:
                owner.apple.close()
                owner.meta.close()
            restored = Business(Path(root))
            try:
                store = restored.bills
                self.assertEqual(store.query_ledger()['total'],demo['entries'])
                self.assertEqual(len(store.list_accounts()),3)
                self.assertEqual(len(store.list_subscriptions()),3)
                self.assertEqual(len(store.list_budgets()),3)
                self.assertEqual(store.query_ledger(start='2024-12-01',end='2024-12-31')['total'],0)
                for year in (2025,2026):
                    for month in range(1,13):
                        self.assertTrue(store.list_ledger(year,month))
                for kind in ('advance','lend','borrow'):
                    self.assertGreater(store.list_obligations(kind=kind)['total'],0)
                self.assertEqual(store.get_obligation(demo['advance'])['remaining_minor'],'40000')
                report = store.financial_insights(as_of='2026-12-13')
                self.assertTrue(report['candidates'])
                kinds = {row['kind'] for row in report['alerts']}
                self.assertFalse({'duplicate','budget','large','reimbursement','renewal','pending_refund',
                                  'price_increase','cancelled_charge'}-kinds, kinds)
                self.assertEqual(store.query_ledger(kind='refund',status='posted')['total'],3)
                self.assertEqual(store.get_ledger(demo['split'])['splits'][1]['amount_minor'],5000)
                self.assertEqual(store.get_ledger(demo['purchase'])['refunded_minor'],5000)
                self.assertEqual(store.query_ledger(currency='JPY')['total'],1)
                self.assertEqual(store.query_ledger(kind='transfer')['total'],24)
            finally:
                restored.apple.close()
                restored.meta.close()


if __name__ == '__main__':
    unittest.main()
