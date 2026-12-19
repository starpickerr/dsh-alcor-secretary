"""Offline payment-import integration, using the actual bills store and synthetic rows."""
import base64
import csv
import io
import tempfile
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'packages/dsh-alcor-secretary'))
from business.bills.domain.service import BillsService
from business.bills.domain.store import BillStore
from business.bills.domain.export import build_ledger_csv


def document(text, name='导出.csv', **opts):
    return dict(name=name,content=base64.b64encode(text.encode()).decode(),**opts)


def payment(*rows, **opts):
    return document('交易时间,交易对方,商品说明,收/支,金额,交易状态,交易订单号,原交易订单号\n'+'\n'.join(rows), **opts)


CHARGE = '2024/2/29 12:00,合成商家,交通卡,支出,12.34,支付成功,orderA,'
REFUND = '2025-01-01 01:23:00,合成商家,退款,收入,4.00,退款成功,r1,orderA'


class ImportCases(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.service = BillsService(BillStore(Path(tmp.name)/'test.sqlite3'))

    def rows(self):
        return self.service.store.list_ledgers()

    def test_refund_before_original_and_multiple_capped(self):
        first = self.service.import_files([payment(REFUND)])
        self.assertEqual(first['pending'],1)
        self.assertEqual(self.rows()[0]['kind'],'refund')
        preview = self.service.import_files([payment(CHARGE)],dry_run=True)
        self.assertEqual(preview['ready'],1)
        self.assertEqual(self.service.import_history()['total'],1)
        result = self.service.import_files([payment(CHARGE)])
        original,refund = self.rows()
        self.assertEqual(refund['original_id'],original['id'])
        self.assertEqual(result['refunds'],1)
        self.assertEqual(self.service.list_import_reviews()['total'],0)
        self.assertEqual(self.service.import_files([payment(REFUND)])['duplicates'],1)
        extra = REFUND.replace('r1','r2').replace('4.00','8.34')
        self.assertEqual(self.service.import_files([payment(extra)])['refunds'],1)
        over = self.service.import_files([payment(REFUND.replace('r1','r3'))],partial=True)
        self.assertEqual(over['pending'],1)
        self.assertEqual(sum(r['amount_minor'] for r in self.rows() if r.get('original_id')==original['id']),1234)
        self.assertEqual(self.service.undo_import(result['batch_id'])['protected'],1)

    def test_distinct_scope_same_id_and_safe_undo(self):
        files = [payment(CHARGE,source_account=account) for account in ['primary','secondary']]
        result=self.service.import_files(files)
        self.assertEqual(result['imported'],2)
        self.assertEqual(self.service.import_files(files)['duplicates'],2)
        edited=self.rows()[0]
        self.service.update_ledger(edited['id'],dict(note='changed'))
        self.assertEqual(self.service.undo_import(result['batch_id'],dry_run=True)['protected'],1)
        self.assertTrue(all(row['status']=='posted' for row in self.rows()))
        undo=self.service.undo_import(result['batch_id'])
        self.assertEqual((undo['undone'],undo['protected']),(1,1))
        self.assertEqual(self.service.undo_import(result['batch_id'])['undone'],0)
        self.assertEqual([r['id'] for r in self.rows() if r['status']=='posted'],[edited['id']])

    def test_cross_channel_and_reversible_resolution(self):
        old=self.service.create_ledger(dict(entry_type='expense',amount_minor=1234,name='交通卡',
            occurred_at='2024-02-29T12:01:00+08:00',counterparty='合成商家'))
        self.service.import_files([payment(CHARGE)])
        review,=self.service.list_import_reviews()['items']
        self.assertEqual(review['kind'],'duplicate')
        self.assertIn(old['id'],review['candidates'])
        self.assertEqual(sum(r['status']=='posted' for r in self.rows()),2)
        self.service.review_import(review['review_id'],'merge',target_id=old['id'])
        self.assertEqual(sum(r['status']=='posted' for r in self.rows()),1)
        self.service.review_import(review['review_id'],'restore')
        self.assertEqual(sum(r['status']=='posted' for r in self.rows()),2)

    def test_mapping_exact_minor_and_partial_file_failure(self):
        mapping = {'occurred_at':'时间','amount':'金额','currency':'币','name':'摘要','entry_type':'类型'}
        data = document('时间,金额,币,摘要,类型\n2024-02-29,1.234,KWD,境外,支出\n2024-02-29,2.2,JPY,日元,支出\n',
            provider='bank',mapping=mapping)
        result=self.service.import_files([document('bad'),data],partial=True)
        self.assertEqual(result['imported'],1)
        self.assertEqual(self.rows()[0]['amount_minor'],1234)
        self.assertEqual(self.rows()[0]['currency'],'KWD')
        self.assertEqual(result['skipped'],2)
        batch=self.service.import_detail(result['batch_id'])
        self.assertTrue(any(r['row']==3 and r['reason'] for r in batch['items']))
        self.assertEqual(self.service.import_files([data])['duplicates'],1)

    def test_export_protects_hidden_formula(self):
        self.service.import_files([payment(CHARGE)])
        row=self.rows()[0]
        value=build_ledger_csv([{**row,'name':'\ufeff =1+1','note':'\n+danger'}])
        rec=list(csv.reader(io.StringIO(value)))[1]
        self.assertTrue(rec[5].startswith("'") and rec[7].startswith("'"))


    def test_status_changes_replay_and_protect_user_edits(self):
        pending=payment(CHARGE.replace('支付成功','处理中'))
        committed=self.service.import_files([pending], idempotency_key='A')
        self.assertEqual(committed,self.service.import_files([pending],idempotency_key='A'))
        with self.assertRaises(ValueError):
            self.service.import_files([payment(CHARGE)],idempotency_key='A')
        self.assertEqual(self.rows()[0]['status'],'pending')
        updated=self.service.import_files([payment(CHARGE)])
        self.assertEqual(updated['updated'],1)
        self.assertEqual(self.rows()[0]['status'],'posted')
        self.assertEqual(self.service.undo_import(updated['batch_id'])['undone'],1)
        self.assertEqual(self.rows()[0]['status'],'pending')
        self.service.update_ledger(self.rows()[0]['id'],dict(note='user'))
        conflict=self.service.import_files([payment(CHARGE)],partial=True)
        self.assertEqual(conflict['pending'],1)
        self.assertEqual(self.rows()[0]['note'],'user')

    def test_refund_metadata_alone_cannot_authorize_failed_or_incomplete_posting(self):
        header='交易时间,商品,收/支,金额,当前状态,交易单号,退款单号,退款时间,退款金额'
        for index,status in enumerate(['退款失败','退款处理中','交易关闭','等待退款','退款审核中','退款未到账','退款已拒绝','退款取消']):
            with self.subTest(status=status):
                source=document(f'{header}\n2026-02-01 15:00:00,茶,支出,20,{status},o{index},r{index},2026-03-01 17:20:00,20')
                result=self.service.import_files([source],partial=True)
                self.assertEqual((result['imported'],result['pending']),(0,1))
        self.assertFalse(self.rows())
        separate=document(header+',退款状态\n2026-02-01 15:00:00,茶,支出,20,支付成功,o9,r9,2026-03-01 17:20:00,20,退款失败')
        self.assertEqual(self.service.import_files([separate])['pending'],1)
        incoming=payment(REFUND.replace('退款成功','退款审核中'))
        self.assertEqual(self.service.import_files([incoming])['pending'],1)
        self.assertFalse(self.rows())

    def test_identical_refund_amount_and_id_with_different_original_requires_review(self):
        self.service.import_files([payment(CHARGE,CHARGE.replace('orderA','orderB'),REFUND)])
        original=self.rows()[-1]['original_id']
        changed=payment(REFUND.replace('orderA','orderB'))
        with self.assertRaises(ValueError):
            self.service.import_files([changed])
        receipt=self.service.import_files([changed],partial=True)
        self.assertEqual((receipt['duplicates'],receipt['pending'],receipt['imported']),(0,1,0))
        self.assertEqual(self.rows()[-1]['original_id'],original)
        self.assertEqual(self.service.import_files([payment(REFUND)])['duplicates'],1)

    def test_undo_overlapping_files_walks_own_status_chain_but_never_user_edits(self):
        pending=payment(CHARGE.replace('支付成功','处理中'))
        posted=payment(CHARGE)
        result=self.service.import_files([pending,posted])
        self.assertEqual((result['imported'],result['updated']),(1,1))
        self.assertEqual(self.rows()[0]['status'],'posted')
        self.assertEqual(self.service.undo_import(result['batch_id'],dry_run=True)['protected'],0)
        self.assertEqual(self.rows()[0]['status'],'posted')
        undo=self.service.undo_import(result['batch_id'])
        self.assertEqual((undo['undone'],undo['protected']),(1,0))
        self.assertEqual(self.rows()[0]['status'],'reversed')
        self.assertEqual(self.service.undo_import(result['batch_id'])['undone'],0)
        second=self.service.import_files([pending,posted],partial=True)
        self.assertEqual(second['imported'],0)
        self.assertEqual(self.rows()[0]['status'],'reversed')

    def test_legacy_status_receipts_only_adopt_unique_exact_predecessor(self):
        pending=payment(CHARGE.replace('支付成功','处理中'))
        result=self.service.import_files([pending,payment(CHARGE)])
        with self.service.store.transaction() as db:
            db.execute("""UPDATE bill_import_rows SET before_change=json_remove(before_change,'$.review_id')
                          WHERE before_change IS NOT NULL""")
        self.assertEqual(self.service.undo_import(result['batch_id'])['protected'],0)
        self.assertEqual(self.rows()[0]['status'],'reversed')

    def test_undo_status_batch_then_reimport_remains_version_safe(self):
        pending=payment(CHARGE.replace('支付成功','处理中'))
        posted=payment(CHARGE)
        self.service.import_files([pending])
        amendment=self.service.import_files([posted])
        self.service.undo_import(amendment['batch_id'])
        self.assertEqual(self.service.import_files([posted])['updated'],1)
        self.assertEqual(self.rows()[0]['status'],'posted')
        self.assertEqual(len(self.rows()),1)

    def test_receipt_suggestions_need_confirmation(self):
        from unittest.mock import patch
        from business.bills.domain.receipts import suggest
        self.assertNotIn('amount_text',suggest('实付金额：1.00元\n实付金额：2.00元'))
        file=document('synthetic','sample.pdf')
        with patch('business.bills.domain.receipts.recognize',return_value='实付金额：2.00元\n商品：茶\n商家：测试\n交易时间：2026-10-05 12:00:00'):
            self.assertEqual(self.service.import_files([file])['pending'],1)
            self.assertFalse(self.rows())
            review, = self.service.list_import_reviews()['items']
            self.assertEqual(review['payload']['amount_minor'],200)
            self.assertEqual(review['payload']['name'],'茶')
            self.assertEqual(self.service.import_files([file])['duplicates'],1)
            data = {k:v for k,v in review['payload'].items() if k!='amount_text'}
            self.service.review_import(review['review_id'],'correct',payload=dict(data,entry_type='expense'))
            self.assertEqual(len(self.rows()),1)
            self.assertEqual(self.service.import_files([file])['duplicates'],1)
            self.assertEqual(self.service.undo_import(review['batch_id'])['protected'],1)

    def test_full_refund_summary_requires_independent_evidence(self):
        header='交易时间,商品,收/支,金额,当前状态,交易单号,退款单号,退款时间,退款金额'
        combined=document(header+'\n2026-02-01 15:00:00,茶,支出,20,退款成功,o1,r1,2026-03-01 17:20:00,20')
        result=self.service.import_files([combined])
        self.assertEqual((result['imported'],result['raw_count'],result['refunds']),(2,1,1))
        self.assertEqual(self.service.import_files([combined])['duplicates'],2)
        self.assertEqual(self.service.undo_import(result['batch_id'])['undone'],2)
        self.assertEqual(sum(r['status']=='posted' for r in self.rows()),0)
        missing=document(header+'\n2026-02-01 15:00:00,茶,支出,20,退款成功,o2,,,20')
        self.assertEqual(self.service.import_files([missing])['pending'],1)

    def test_alternative_encoding_and_uncertain_wall_time(self):
        text='交易日期;收支方向;交易金额;状态;订单号;币种\n2024.02.29;支出;1.00;已完成;a1;人民币'
        file=dict(name='test.csv',provider='generic',content=base64.b64encode(text.encode('utf-16')).decode())
        self.assertEqual(self.service.import_files([file])['imported'],1)
        invalid=payment(CHARGE.replace('2024/2/29 12:00','2024-11-03 01:30'),timezone='America/New_York')
        self.assertEqual(self.service.import_files([invalid])['pending'],1)
        unsafe=payment(CHARGE.replace('12.34','1e309'))
        self.assertEqual(self.service.import_files([unsafe])['pending'],1)

    def test_unlink_and_restore_refund_without_automatic_rebinding(self):
        result=self.service.import_files([payment(CHARGE,REFUND)])
        self.assertEqual(result['refunds'],1)
        review, = self.service.list_import_reviews(state='all')['items']
        self.service.review_import(review['review_id'],'unlink')
        self.assertIsNone(self.rows()[1]['original_id'])
        self.service.review_import(review['review_id'],'link',target_id=self.rows()[0]['id'])
        self.assertEqual(self.rows()[1]['original_id'],self.rows()[0]['id'])
        self.assertEqual(self.service.undo_import(result['batch_id'])['protected'],2)


if __name__=='__main__':
    unittest.main()
