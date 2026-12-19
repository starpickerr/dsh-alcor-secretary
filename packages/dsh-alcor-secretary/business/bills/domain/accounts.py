"""Optional book accounts and settlement tracking, derived from posted ledger events."""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from functools import wraps
import hashlib
from inspect import signature
import json
import re
import sqlite3
from uuid import uuid4

from .finance import SETTLES, currency_digits, text


_ACCOUNT_KINDS = ('wechat', 'alipay', 'bank', 'credit', 'campus', 'cash', 'custom')
_SETTLEMENTS = {parent: child for child, parent in SETTLES.items() if child != 'refund'}
_OUTSTANDING = {'advance': 'reimbursement_minor', 'lend': 'receivable_minor', 'borrow': 'payable_minor'}


def _minor(value):
    if type(value) is not int or abs(value) > 2**63 - 1:
        raise ValueError('金额须以最小货币单位的整数表示。')
    return value


def _day(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        raise ValueError('日期格式应为 YYYY-MM-DD。')
    return date.fromisoformat(value).isoformat()


def _check_revision(current, expected):
    if type(expected) is not int or current['revision'] != expected:
        raise ValueError('revision conflict: 记录已变化，请刷新后重试。')


def _command(action):
    """Serialize checks and writes. Replay via durable IDs, not duplicated bill documents."""
    spec = signature(action)

    @wraps(action)
    def guarded(self, *args, **kwargs):
        bound = spec.bind(self, *args, **kwargs)
        bound.apply_defaults()
        arguments = dict(bound.arguments)
        arguments.pop('self')
        key = arguments.pop('idempotency_key')
        method = action.__name__
        with self.store.transaction() as db:
            if not db.in_transaction:
                db.execute('BEGIN IMMEDIATE')
            if key is not None:
                if not text(key, 256):
                    raise ValueError('缺少有效的操作标识。')
                fingerprint = hashlib.sha256(json.dumps(
                    [method,arguments], sort_keys=True, allow_nan=False).encode()).hexdigest()
                prior = self.store.get_operation_receipt(key)
                if prior:
                    if prior['request_digest'] != fingerprint or prior['method'] != method:
                        raise ValueError('idempotency conflict: 操作标识已用于其他请求。')
                    return self._account_result(method, prior['result_id'])
            identifier = action(self, *args, **kwargs)
            result = self._account_result(method, identifier)
            if key is not None:
                self._save_receipt(key, method, fingerprint, identifier)
            return result
    return guarded


def validate_accounts(db, entry, existing):
    """Ordinary untracked bills and unchanged historical account codes remain valid."""
    for field in ('account_id', 'to_account_id'):
        account = entry.get(field)
        if not account:
            continue
        row = db.execute('SELECT currency,archived FROM bill_accounts WHERE id=?', (account,)).fetchone()
        unchanged = existing and existing.get(field) == account and existing['currency'] == entry['currency']
        if not row:
            if unchanged:
                continue
            raise ValueError('找不到资金账户。')
        if row['currency'] != entry['currency']:
            raise ValueError('流水与资金账户币种不同。')
        if row['archived'] and not (unchanged and existing['amount_minor'] == entry['amount_minor']
                                    and existing['entry_type'] == entry['entry_type']
                                    and existing['status'] == entry['status']):
            raise ValueError('请先恢复已归档的账户。')


def _account(db, identifier):
    row = db.execute('SELECT * FROM bill_accounts WHERE id=?', (identifier,)).fetchone()
    if not row:
        raise KeyError('找不到资金账户。')
    return dict(row, complete=bool(row['complete']), archived=bool(row['archived']))


def _account_fields(name, kind, currency, opening_minor, complete, archived):
    currency_digits(currency)
    name = text(name, 100)
    if not name or kind not in _ACCOUNT_KINDS:
        raise ValueError('账户名称或类型无效。')
    if type(complete) is not bool or type(archived) is not bool:
        raise ValueError('请明确指定账户完整性和归档状态。')
    return name, kind, currency, _minor(opening_minor), complete, archived


# An internal transfer has one event and two opposite account movements.
# Sum with Python integers: using SQLite TOTAL would lose low bits, and SUM
# can overflow at 64 bits even when the final signed balance is in range.
def _balance(db, account):
    movements = db.execute("""
        SELECT l.entry_type, e.amount_minor FROM ledger_entries l
          JOIN financial_events e ON e.id=l.event_id
          WHERE l.account_id=? AND e.currency=? AND l.status='posted'
        UNION ALL
        SELECT 'income', e.amount_minor FROM ledger_extensions x
          JOIN financial_events e ON e.id=x.event_id
          JOIN ledger_entries l ON l.event_id=x.event_id
          WHERE x.to_account_id=? AND e.currency=? AND l.status='posted'
            AND x.kind IN ('transfer','topup','withdrawal','credit_repayment')
    """, (account['id'], account['currency'])*2)
    incoming = outgoing = count = 0
    for direction, amount in movements:
        count += 1
        if direction == 'income':
            incoming += amount
        else:
            outgoing += amount
    return dict(account, opening_minor=str(account['opening_minor']), entry_count=count,
                inflow_minor=str(incoming), outflow_minor=str(outgoing),
                balance_minor=str(account['opening_minor'] + incoming - outgoing),
                balance_kind='book' if account['complete'] else 'estimated')


_OBLIGATION = """
SELECT e.id,e.name,e.amount_minor,e.currency,e.revision,l.counterparty,l.occurred_at,x.kind,
       d.due_on,d.proof_refs,
       COALESCE((SELECT SUM(c.amount_minor) FROM ledger_extensions p
                 JOIN ledger_entries j ON j.event_id=p.event_id
                 JOIN financial_events c ON c.id=p.event_id
                 WHERE p.original_id=x.event_id AND j.status='posted'
                   AND p.kind=CASE x.kind WHEN 'advance' THEN 'reimbursement'
                     WHEN 'lend' THEN 'loan_collection' ELSE 'loan_repayment' END),0) AS paid
FROM ledger_extensions x JOIN ledger_entries l ON l.event_id=x.event_id
JOIN financial_events e ON e.id=x.event_id
LEFT JOIN bill_obligation_details d ON d.event_id=x.event_id
WHERE l.status='posted' AND x.kind IN ('advance','lend','borrow')
"""


def _obligation(row, today):
    paid = row['paid']
    remaining = row['amount_minor'] - paid
    if remaining < 0:
        raise ValueError('流水结算金额异常，需核对。')
    data = dict(row)
    data.pop('paid')
    return dict(data, entry_id=row['id'], proof_refs=json.loads(row['proof_refs'] or '[]'),
                amount_minor=str(row['amount_minor']), settled_minor=str(paid), remaining_minor=str(remaining),
                state='settled' if remaining == 0 else 'partial' if paid else 'open',
                overdue=bool(remaining and row['due_on'] and row['due_on'] < today))


class AccountsMixin:
    def _account_result(self, method, identifier):
        if method in ('create_account', 'update_account'):
            return self.get_account(identifier)
        row = self.get_ledger(identifier)
        if not row:
            raise ValueError('操作已提交，原流水不再存在；请核对记录。')
        if method == 'settle_obligation':
            return dict(entry=row, obligation=self.get_obligation(row['original_id']))
        if method == 'save_obligation' and row['kind'] in _SETTLEMENTS:
            return self.get_obligation(identifier)
        return row

    def get_account(self, id):
        with self.store.transaction() as db:
            return _balance(db, _account(db, id))

    def list_accounts(self, include_archived=False, currency=None):
        if type(include_archived) is not bool:
            raise ValueError('include_archived 应为布尔值。')
        if currency is not None:
            currency_digits(currency)
        with self.store.transaction() as db:
            ids = db.execute("""SELECT id FROM bill_accounts
                WHERE (? OR archived=0) AND (? IS NULL OR currency=?)
                ORDER BY archived,name,id""", (include_archived,currency,currency))
            return [_balance(db,_account(db,identifier)) for identifier, in ids]

    @_command
    def create_account(self, name, kind='custom', currency='CNY', opening_minor=0, complete=False, *, idempotency_key=None):
        values = _account_fields(name,kind,currency,opening_minor,complete,False)
        identifier = 'acc-' + uuid4().hex
        with self.store.transaction() as db:
            try:
                db.execute('INSERT INTO bill_accounts(id,name,kind,currency,opening_minor,complete,archived) VALUES (?,?,?,?,?,?,?)',
                           (identifier,*values))
            except sqlite3.IntegrityError:
                raise ValueError('相同币种下已存在同名账户，请检查已归档账户。') from None
        return identifier

    @_command
    def update_account(self, id, patch, expectedRevision, *, idempotency_key=None):
        if not isinstance(patch,dict) or not patch or set(patch)-{'name','kind','opening_minor','complete','archived'}:
            raise ValueError('账户修改字段无效。')
        with self.store.transaction() as db:
            row = _account(db,id)
            _check_revision(row, expectedRevision)
            row.update(patch)
            values = _account_fields(*(row[k] for k in ('name','kind','currency','opening_minor','complete','archived')))
            try:
                db.execute("""UPDATE bill_accounts SET name=?,kind=?,currency=?,opening_minor=?,complete=?,
                              archived=?,revision=revision+1 WHERE id=?""", (*values,id))
            except sqlite3.IntegrityError:
                raise ValueError('相同币种下已存在同名账户。') from None
        return id

    @_command
    def transfer_funds(self, account_id, to_account_id, amount_minor, occurred_at,
                       name='账户转账', note='', *, idempotency_key=None):
        if not account_id or not to_account_id or account_id == to_account_id or _minor(amount_minor) <= 0:
            raise ValueError('请选择不同的转出、转入账户并指定正数金额。')
        with self.store.transaction() as db:
            currency = _account(db,account_id)['currency']
            if _account(db,to_account_id)['currency'] != currency:
                raise ValueError('转入与转出账户币种须一致。')
            return self.create_ledger(dict(name=text(name),note=text(note,4000),kind='transfer',entry_type='expense',
                amount_minor=amount_minor,currency=currency,occurred_at=occurred_at,
                account_id=account_id,to_account_id=to_account_id))['id']

    @_command
    def adjust_balance(self, account_id, delta_minor, occurred_at, note='', *, idempotency_key=None):
        if not _minor(delta_minor):
            raise ValueError('请提供非零调整差额。')
        with self.store.transaction() as db:
            return self.create_ledger(dict(name='余额调整',note=text(note,4000),kind='adjustment',
                entry_type='income' if delta_minor > 0 else 'expense', amount_minor=abs(delta_minor),
                currency=_account(db,account_id)['currency'],occurred_at=occurred_at,account_id=account_id))['id']

    def list_obligations(self, kind=None, currency=None, state=None, as_of=None, offset=0, limit=100):
        if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 500:
            raise ValueError('分页范围错误。')
        if kind is not None and kind not in _SETTLEMENTS:
            raise ValueError('未知的应收应付类型。')
        if state not in (None,'open','partial','settled','overdue'):
            raise ValueError('未知的结算状态。')
        if currency is not None:
            currency_digits(currency)
        today = date.today().isoformat() if as_of is None else _day(as_of)
        groups = defaultdict(lambda:dict.fromkeys(_OUTSTANDING.values(),0))
        count,items = 0,[]
        with self.store.transaction() as db:
            rows = db.execute(_OBLIGATION + """
                  AND (? IS NULL OR x.kind=?) AND (? IS NULL OR e.currency=?)
                  ORDER BY d.due_on IS NULL,d.due_on,l.occurred_at DESC,e.id""", (kind,kind,currency,currency))
            for row in rows:
                item = _obligation(row,today)
                if state == 'overdue' and not item['overdue'] or state not in (None,'overdue',item['state']):
                    continue
                groups[item['currency']][_OUTSTANDING[item['kind']]] += int(item['remaining_minor'])
                if offset <= count < offset+limit:
                    items.append(item)
                count += 1
        totals = [dict(currency=code,**{key:str(value) for key,value in values.items()})
                  for code,values in sorted(groups.items())]
        return dict(total=count,items=items,totals=totals)

    def get_obligation(self, id):
        with self.store.transaction() as db:
            row = db.execute(_OBLIGATION+' AND e.id=?',(id,)).fetchone()
            if not row:
                raise KeyError('未找到已入账的借款或垫付。')
            ids = db.execute("""SELECT x.event_id FROM ledger_extensions x JOIN ledger_entries l ON l.event_id=x.event_id
                             WHERE x.original_id=? AND x.kind=? ORDER BY l.occurred_at,x.event_id""",
                             (id,_SETTLEMENTS[row['kind']]))
            return dict(_obligation(row,date.today().isoformat()),
                        settlements=[self.get_ledger(key) for key, in ids])

    @_command
    def save_obligation(self, id, patch, expectedRevision, *, idempotency_key=None):
        if not isinstance(patch,dict) or not patch or set(patch)-{'kind','due_on','proof_refs'}:
            raise ValueError('只允许修改款项类型、截止日期或凭证关联。')
        with self.store.transaction() as db:
            row = self.get_ledger(id)
            if not row or row['status'] != 'posted':
                raise ValueError('请选择已入账的原始流水。')
            _check_revision(row,expectedRevision)
            kind = patch.get('kind',row['kind'])
            restoring = kind == row['entry_type'] and row['kind'] in _SETTLEMENTS
            if (not restoring and kind not in _SETTLEMENTS
                    or row['kind'] not in (kind,row['entry_type']) and not restoring
                    or ('income' if kind in ('borrow','income') else 'expense') != row['entry_type']):
                raise ValueError('原始流水方向或类型不适用。')
            current = db.execute('SELECT due_on,proof_refs FROM bill_obligation_details WHERE event_id=?',(id,)).fetchone()
            due = patch.get('due_on',current['due_on'] if current else None)
            if due is not None:
                due = _day(due)
            refs = patch.get('proof_refs',json.loads(current['proof_refs']) if current else [])
            if (not isinstance(refs,list) or len(refs)>100 or
                any(not isinstance(key,str) or not re.fullmatch(r'[\w:-]{1,160}',key) for key in refs)):
                raise ValueError('凭证应使用不含路径的有效标识。')
            self.update_ledger(id,{'kind':kind},expected_revision=expectedRevision)
            if not restoring:
                db.execute("""INSERT INTO bill_obligation_details(event_id,due_on,proof_refs) VALUES (?,?,?)
                        ON CONFLICT(event_id) DO UPDATE SET due_on=excluded.due_on, proof_refs=excluded.proof_refs""",
                        (id,due,json.dumps(list(dict.fromkeys(refs)))))
        return id

    @_command
    def settle_obligation(self, id, amount_minor, occurred_at, expectedRevision, account_id=None,
                          note='', *, idempotency_key=None):
        with self.store.transaction() as db:
            item = self.get_obligation(id)
            _check_revision(item,expectedRevision)
            if not 0 < _minor(amount_minor) <= int(item['remaining_minor']):
                raise ValueError('金额必须为正且不超过未结金额。')
            kind = _SETTLEMENTS[item['kind']]
            entry = self.create_ledger(dict(
                name={'loan_repayment':'偿还借款','loan_collection':'收回借款','reimbursement':'报销到账'}[kind],
                entry_type='expense' if kind == 'loan_repayment' else 'income',
                currency=item['currency'],kind=kind,counterparty=item['counterparty'],account_id=account_id,
                amount_minor=amount_minor,original_id=id,occurred_at=occurred_at,note=text(note,4000)))
            # The settlement is its own ledger fact; invalidate an open parent editor too.
            db.execute('UPDATE financial_events SET revision=revision+1, updated_at=? WHERE id=?',
                       (entry['created_at'],id))
            return entry['id']
