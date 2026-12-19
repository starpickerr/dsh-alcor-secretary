import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'packages/dsh-alcor-secretary'))
from business.bills.domain.service import BillsService
from business.bills.domain.store import BillStore


class PlanningTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.service = BillsService(BillStore(Path(tmp.name)/'bills.sqlite3'))

    def post(self, day, amount, **fields):
        base = dict(name='Video',category='生活/娱乐',counterparty='Video',amount_minor=amount,
                    currency='CNY',entry_type='expense',kind='expense',occurred_at=day+'T12:00:00+08:00')
        return self.service.create_ledger({**base,**fields})

    def test_budget(self):
        s = self.service
        self.post('2024-01-21',400)
        self.post('2024-02-02',200,exclude_budget=True)
        self.post('2024-02-03',400,currency='JPY')
        included = self.post('2024-02-05',800)
        payload = dict(name='生活',amount_minor=1000,currency='CNY',category='生活',start='2024-01-01',rollover=True)
        budget = s.save_budget(payload,idempotency_key='save')
        self.assertEqual(budget,s.save_budget(payload,idempotency_key='save'))
        current, = s.list_budgets(as_of='2024-02-10')
        self.assertEqual((current['used_minor'],current['available_minor'],current['ratio_bp']),('800','1600',5000))
        self.assertEqual((current['days_left'],current['forecast_minor'],current['daily_minor']),(20,'2320','40'))
        self.assertEqual(current['entry_ids'],[included['id']])
        s.save_budget(dict(name='改名'),budget['id'],1)
        with self.assertRaises(ValueError):
            s.delete_budget(budget['id'],1)
        s.delete_budget(budget['id'],2)
        self.assertFalse(s.list_budgets())
        s.restore_budget(budget['id'],3)
        self.assertEqual(len(s.budget_history(budget['id'])),4)
        self.assertEqual(len(s.store.list_ledgers()),4)

    def test_budget_detail_matches_the_visible_allocation_not_the_raw_transaction(self):
        s = self.service
        plan = s.save_budget(dict(name='家庭',amount_minor=50000,currency='CNY',start='2026-01-20',
                                category='生活',project='家',exclude_categories=['生活/旅游'],exclude_projects=['科研']))
        first = self.post('2026-01-21',10000,project='家',note='筛选词',splits=[
            dict(amount_minor=3000,category='生活/娱乐'),
            dict(amount_minor=2000,category='生活/娱乐',project='家'),
            dict(amount_minor=4000,category='生活/娱乐',project='科研'),
            dict(amount_minor=1000,category='生活/旅游')])
        self.post('2026-02-01',4000,kind='refund',entry_type='income',original_id=first['id'])
        self.post('2026-02-04',2000,kind='refund',entry_type='income',original_id=first['id'])
        second = self.post('2026-02-02',1234,project='家')
        self.post('2026-02-02',1000,project='家',category='生活/餐饮')
        for changes in [dict(exclude_budget=True),dict(currency='JPY'),dict(status='pending'),dict(status='reversed'),
                        dict(kind='transfer'),dict(kind='income',entry_type='income')]:
            self.post('2026-01-22',1999,project='家',**changes)
        self.post('2026-02-10',1999,project='家')
        self.post('2026-01-19',1999,project='家')
        before = s.store.list_ledgers()
        current, = s.list_budgets(as_of='2026-02-03')
        self.assertEqual(current['as_of'],'2026-02-03')
        query = dict(id=plan['id'],category='生活/娱乐',as_of=current['as_of'],expected_revision=1)
        page=s.budget_detail(**query,limit=1)
        self.assertEqual((page['total'],page['used_minor'],page['category_minor'],page['amount_minor']),(2,'5234','4234','4234'))
        self.assertEqual(page['category_minor'],current['reasons'][0]['amount_minor'])
        self.assertEqual(page['items'][0]['id'],second['id'])
        next_page=s.budget_detail(**query,offset=1,limit=1)
        self.assertEqual((next_page['items'][0]['amount_minor'],next_page['items'][0]['original_minor']),('3000','10000'))
        search=s.budget_detail(**query,q='筛选词')
        self.assertEqual((search['total'],search['amount_minor'],search['category_minor']),(1,'3000','4234'))
        self.assertNotIn('筛选词',str(search))
        self.assertEqual(s.store.list_ledgers(),before)
        self.assertEqual(s.budget_detail(plan['id'],'生活/娱乐',as_of='2026-01-31')['amount_minor'],'5000')
        self.assertEqual(s.budget_detail(plan['id'],'生活/旅游',as_of='2026-02-03')['total'],0)
        with self.assertRaises(ValueError):
            s.budget_detail(**query,limit=0)
        s.save_budget(dict(name='已修改'),plan['id'],1)
        with self.assertRaises(ValueError):
            s.budget_detail(**query)

    def test_candidates(self):
        s = self.service
        for d in ('2024-01-31','2024-02-29','2024-03-31'):
            self.post(d,1000)
        day = '2024-04-01'
        candidate, = s.subscription_candidates(as_of=day)
        self.assertEqual(candidate['period'],'monthly')
        s.review_candidate(candidate['id'],'ignore',as_of=day)
        self.assertEqual(s.subscription_candidates(as_of=day),[])
        s.review_candidate(candidate['id'],'reset',as_of=day)
        result = s.review_candidate(candidate['id'],'confirm',as_of=day,idempotency_key='confirm')
        self.assertEqual(result,s.review_candidate(candidate['id'],'confirm',as_of=day,idempotency_key='confirm'))
        self.assertEqual(len(s.store.list_ledgers()),3)
        self.assertEqual(s.subscription_candidates(as_of=day),[])
        subscription, = s.list_subscriptions(as_of=day)
        self.assertEqual((subscription['next_due'],subscription['yearly_minor']),('2024-04-30','12000'))
        self.post('2024-04-30',1200)
        alert, = [a for a in s.financial_insights(as_of='2024-05-01')['alerts'] if a['kind']=='price_increase']
        s.review_alert(alert['id'],'reviewed',as_of='2024-05-01')
        self.assertNotIn(alert['id'],[a['id'] for a in s.financial_insights(as_of='2024-05-02')['alerts']])
        s.save_subscription(dict(status='cancelled',cancelled_on='2024-04-29'),subscription['id'],1)
        report = s.financial_insights(as_of='2024-05-01')
        self.assertIn('cancelled_charge',{a['kind'] for a in report['alerts']})
        self.assertEqual(report['subscriptions'][0]['monthly_minor'],'0')


    def test_net_consumption_as_of_removes_settled_refund_only_once(self):
        s=self.service
        paid=self.post('2024-02-03',500,splits=[
            dict(amount_minor=250,category='生活/餐饮',project='家'),
            dict(amount_minor=250,category='科研',project='论文')])
        self.post('2024-02-15',200,kind='refund',entry_type='income',original_id=paid['id'])
        self.post('2024-02-08',200,kind='transfer')
        self.post('2024-02-08',100,category='生活/超市',project='论文')
        s.save_budget(dict(name='生活',amount_minor=300,start='2024-01-01',exclude_projects=['论文']))
        before,=s.list_budgets(as_of='2024-02-14')
        after,=s.list_budgets(as_of='2024-02-15')
        self.assertEqual((before['used_minor'],after['used_minor']),('250','150'))
        self.assertEqual(after['reasons'],[dict(category='生活/餐饮',amount_minor='150',entry_ids=[paid['id']])])
        s.save_budget(dict(name='项目',amount_minor=100,project='论文',start='2024-01-01',exclude_categories=['生活']))
        project=next(b for b in s.list_budgets(as_of='2024-02-15') if b['name']=='项目')
        self.assertEqual((project['used_minor'],project['over_minor']),('150','50'))

    def test_custom_year_and_timezone(self):
        s=self.service
        huge=9007199254740993
        s.save_budget(dict(name='自定',start='2024-02-28',period='custom',interval_days=3,amount_minor=huge))
        self.post('2024-02-29',huge,occurred_at='2024-02-29T23:30:00Z')
        before,=s.list_budgets(as_of='2024-02-29',timezone='Asia/Shanghai')
        after,=s.list_budgets(as_of='2024-03-01',timezone='Asia/Shanghai')
        self.assertEqual((before['used_minor'],after['used_minor']),('0',str(huge)))
        self.assertEqual((after['ratio_bp'],after['end'],after['days_left']),(10000,'2024-03-01',1))
        s.save_budget(dict(name='年',start='2024-02-29',period='yearly',amount_minor=100))
        for date,start in [('2025-02-28','2025-02-28'),('2028-02-29','2028-02-29')]:
            annual=next(r for r in s.list_budgets(as_of=date) if r['period']=='yearly')
            self.assertEqual(annual['period_start'],start)
        with self.assertRaises(ValueError):
            s.list_budgets(as_of='2024-02-30')
        with self.assertRaises(ValueError):
            s.list_budgets(timezone='Missing/Zone')

    def test_trial_pause_resume_and_mixed_costs(self):
        s=self.service
        trial=s.save_subscription(dict(name='试用',start='2024-01-01',amount_minor=1200,status='trial',
                                       trial_end='2024-02-29',period='yearly'))
        s.save_subscription(dict(name='季度',currency='JPY',start='2024-01-31',amount_minor=300,period='quarterly'))
        s.save_subscription(dict(name='周',start='2024-01-01',amount_minor=300,period='weekly'))
        s.save_subscription(dict(name='自定',start='2024-01-01',amount_minor=100,period='custom',interval_days=10))
        report=s.financial_insights(as_of='2024-02-28',timezone=None)
        self.assertEqual(report['totals'],[
            dict(currency='CNY',monthly_minor='1705',yearly_minor='20460'),
            dict(currency='JPY',monthly_minor='100',yearly_minor='1200')])
        self.assertIn('trial_end',{a['kind'] for a in report['alerts']})
        s.save_subscription(dict(status='paused'),trial['id'],1)
        sub=next(v for v in s.list_subscriptions(as_of='2024-03-01') if v['id']==trial['id'])
        self.assertIsNone(sub['next_due'])
        s.save_subscription(dict(status='active'),trial['id'],2)
        sub=next(v for v in s.list_subscriptions(as_of='2024-03-01') if v['id']==trial['id'])
        self.assertEqual(sub['next_due'],'2025-02-28')
        s.delete_subscription(trial['id'],3)
        self.assertEqual(len(s.list_subscriptions()),3)
        s.restore_subscription(trial['id'],4)
        self.assertEqual(len(s.subscription_history(trial['id'])),5)
        self.assertEqual(s.store.list_ledgers(),[])

    def test_alert_evidence_and_review_scope(self):
        s=self.service
        self.post('2024-03-02',100)
        self.post('2024-04-02',200)
        self.post('2024-04-02',200)
        self.post('2024-04-03',50,kind='refund',entry_type='income',status='pending')
        self.post('2024-04-12',50,kind='refund',entry_type='income',status='pending')
        self.post('2024-03-02',800,kind='advance')
        s.save_budget(dict(name='提醒',start='2024-04-01',amount_minor=500,thresholds=[80]))
        q=dict(as_of='2024-04-14',large_minor=200)
        before=s.store.list_ledgers()
        report=s.financial_insights(**q)
        alerts=report['alerts']
        self.assertEqual(len([a for a in alerts if a['kind']=='pending_refund']),1)
        self.assertEqual({a['kind'] for a in alerts},{'large','duplicate','reimbursement','pending_refund','category_spike','budget'})
        self.assertEqual(len({a['id'] for a in alerts}),len(alerts))
        large=next(a for a in alerts if a['kind']=='large')
        s.review_alert(large['id'],'mute',**q)
        self.assertFalse(any(a['kind']=='large' for a in s.financial_insights(**q)['alerts']))
        self.assertEqual(len(s.financial_insights(**q,include_reviewed=True)['alerts']),len(alerts))
        s.review_alert(large['id'],'reset',**q)
        self.assertEqual(s.financial_insights(**q),report)
        self.assertEqual(s.store.list_ledgers(),before)

    def test_reject_invalid_mutations_and_conflicting_retries(self):
        s=self.service
        payload=dict(name='餐饮',start='2025-01-01',amount_minor=100)
        for invalid in [dict(amount_minor=True),dict(amount_minor=10.5),dict(currency='usd'),dict(rollover=1),
                        dict(period='custom',interval_days=0),dict(thresholds=[101]),dict(unknown=True)]:
            with self.subTest(payload=invalid),self.assertRaises(ValueError):
                s.save_budget({**payload,**invalid})
        saved=s.save_budget(payload,idempotency_key='key')
        with self.assertRaises(ValueError):
            s.save_budget({**payload,'name':'别的'},idempotency_key='key')
        with self.assertRaises(ValueError):
            s.save_budget(dict(amount_minor=200),saved['id'])
        self.assertEqual(s.budget_history(saved['id']),[saved])


    def test_worker_transactions_preserve_budget_history_and_bound_lookup(self):
        from business.worker import Business
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as root:
            worker=Business(Path(root),apple_native=True)
            try:
                with patch.object(worker.bills.store,'list_ledgers',side_effect=AssertionError('unbounded ledger read')):
                    self.assertEqual(worker.invoke('bills','list_budgets',{}),[])
                    request=dict(payload=dict(name='月',amount_minor=850,start='2024-01-01'))
                    saved=worker.invoke('bills','save_budget',request,'save')
                    self.assertEqual(worker.invoke('bills','save_budget',request,'save'),saved)
                    self.assertEqual(len(worker.invoke('bills','list_budgets',dict(as_of='2024-02-01'))),1)
                    self.assertEqual(worker.invoke('bills','financial_insights',{})['alerts'],[])
            finally:
                worker.apple.close()
                worker.meta.close()

    def test_estimated_price_cut_and_import_gap_are_never_new_transactions(self):
        from base64 import b64encode
        s=self.service
        head = '交易时间,交易分类,交易对方,商品说明,收/支,金额,交易状态,交易订单号,备注'
        lines=[f'2024-{month:02d}-01 12:00:00,娱乐,Video,订阅,支出,6.00,交易成功,test-order-{month},示例'
               for month in (1,3)]
        doc=dict(name='test.csv',content=b64encode(('\n'.join([head]+lines)).encode()).decode())
        self.assertEqual(s.import_files([doc])['imported'],2)
        s.save_subscription(dict(name='Video',start='2024-02-01',amount_minor=1000))
        report=s.financial_insights(as_of='2024-03-31')
        self.assertTrue({'price_decrease','import_gap','renewal'}<={a['kind'] for a in report['alerts']})
        self.assertEqual(len(s.store.list_ledgers()),2)

    def test_converted_amount_never_leaks_into_another_currency_budget(self):
        s=self.service
        self.post('2024-02-03',1200,currency='USD',fx=dict(rate='7.08001',currency='CNY',
            source='manual',at='2024-02-03T00:00:00Z'))
        for currency in ('CNY','USD'):
            s.save_budget(dict(name='生活',start='2024-02-01',currency=currency,amount_minor=1500))
        records=s.list_budgets(as_of='2024-02-15')
        self.assertEqual({r['currency']:r['used_minor'] for r in records},{'USD':'1200','CNY':'0'})


    def test_alert_page_and_briefing_expiry(self):
        s=self.service
        self.post('2024-01-01',120000)
        self.post('2024-04-01',120000)
        self.post('2024-04-02',120000)
        q=dict(as_of='2024-04-03',alert_limit=1)
        first=s.financial_insights(**q)
        second=s.financial_insights(**q,alert_offset=1)
        self.assertEqual(first['alert_total'],3)
        self.assertNotEqual(first['alerts'],second['alerts'])
        item=first['alerts'][0]
        self.assertEqual(s.financial_insights(**q,alert_id=item['id'])['alerts'],[item])
        s.review_alert(item['id'],'ignore',as_of=q['as_of'])
        result=s.financial_insights(**q,for_briefing=True)
        self.assertEqual(result['alert_total'],1)
        self.assertNotIn('subscriptions',result)
        self.assertEqual(result['alerts'][0]['date'],'2024-04-01')
        with self.assertRaises(ValueError):
            s.financial_insights(alert_limit=501)

    def test_arc_of_calendar_recurrence_and_forecast_does_not_mutate(self):
        s=self.service
        sub=s.save_subscription(dict(name='Video',amount_minor=900,start='2024-01-31'))
        self.assertEqual(s.list_subscriptions(as_of='2024-02-01')[0]['next_due'],'2024-02-29')
        self.assertEqual(s.list_subscriptions(as_of='2024-03-01')[0]['next_due'],'2024-03-31')
        self.assertEqual(s.list_subscriptions(as_of='2024-04-01')[0]['next_due'],'2024-04-30')
        self.assertEqual(s.store.list_ledgers(),[])
        self.post('2024-04-30',900)
        self.assertEqual(s.financial_insights(as_of='2024-04-30')['alerts'],[])
        s.save_subscription(dict(status='paused'),sub['id'],1)
        self.assertFalse(s.financial_insights(as_of='2024-05-30')['alerts'])
        self.assertEqual(len(s.store.list_ledgers()),1)


if __name__=='__main__':
    unittest.main()
