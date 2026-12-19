"""Semantic ledger layer. No binary floating point or inferred exchange rates."""
import json
import re
from datetime import datetime
from decimal import Decimal
from fractions import Fraction

CREDITS = {'income','refund','borrow','loan_collection','reimbursement'}
DEBITS = {'expense','lend','advance','loan_repayment','credit_repayment','topup','withdrawal','transfer'}
KINDS = CREDITS | DEBITS | {'adjustment','reversal'}
SETTLES = {'refund':'expense','loan_collection':'lend','loan_repayment':'borrow','reimbursement':'advance'}
EXTRA = ('kind','channel','project','original_id','to_account_id','exclude_budget','fixed','tags','splits','fx')
ZERO = set('BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF'.split())
THREE = set('BHD IQD JOD KWD LYD OMR TND'.split())


def currency_digits(code):
    if not isinstance(code,str) or not re.fullmatch('[A-Z]{3}',code):
        raise ValueError('currency must be a three-letter uppercase currency code')
    return 0 if code in ZERO else 3 if code in THREE else 4 if code in ('CLF','UYW') else 2


def text(value, limit=256):
    if not isinstance(value,str) or len(value)>limit or '\0' in value:
        raise ValueError('invalid ledger metadata')
    return value.strip()


def conversion(entry, value):
    if value is None:
        return None
    if not isinstance(value,dict) or set(value)-{'currency','rate','at','source','converted_minor'}:
        raise ValueError('汇率记录无效。')
    code = value.get('currency')
    places = currency_digits(code)
    rate = value.get('rate')
    if not isinstance(rate,str) or not re.fullmatch(r'\d{1,14}(?:\.\d{1,18})?',rate) or Decimal(rate)<=0:
        raise ValueError('汇率必须为正数十进制字符串。')
    if code==entry['currency'] and Decimal(rate)!=1:
        raise ValueError('同币种折算汇率必须为 1。')
    stamp = text(value.get('at'))
    source = text(value.get('source'))
    if not source or not datetime.fromisoformat(stamp.replace('Z','+00:00')).tzinfo:
        raise ValueError('汇率需要来源和带时区的时间。')
    # Fraction preserves all significant digits even at the SQLite int64 limit.
    exact = Fraction(rate)*entry['amount_minor']*10**places/10**currency_digits(entry['currency'])
    return dict(currency=code,rate=rate,source=source,at=stamp,
                converted_minor=(2*exact.numerator+exact.denominator)//(2*exact.denominator))


def direction(payload, old):
    kind = payload.get('kind')
    if kind is None:
        kind = (old or {}).get('kind')
        if not kind or kind in ('income','expense'):
            kind = payload.get('entry_type',kind)
    if not isinstance(kind,str) or kind not in KINDS:
        raise ValueError('unknown transaction kind')
    expected = 'income' if kind in CREDITS else 'expense' if kind in DEBITS else None
    supplied = payload.get('entry_type')
    if not supplied and old and old.get('kind')==kind:
        supplied = old['entry_type']
    if supplied=='income' and kind in ('transfer','topup','withdrawal','credit_repayment') and not payload.get('to_account_id',(old or {}).get('to_account_id')):
        expected = supplied
    if supplied and expected and supplied!=expected:
        raise ValueError('交易类型与收支方向不一致。')
    return kind, supplied or expected or (old or {}).get('entry_type')


def normalize(entry, payload, existing):
    old = existing or {}
    currency_digits(entry['currency'])
    kind, _ = direction(payload,old)
    entry['kind'] = kind
    for key in ('channel','project'):
        entry[key] = text(payload.get(key,old.get(key,'')))
    for key in ('account_id','original_id','to_account_id'):
        v = payload.get(key,old.get(key))
        entry[key] = text(v) or None if v is not None else None
    if entry['to_account_id'] and (kind not in ('transfer','topup','withdrawal','credit_repayment')
                                    or entry['account_id']==entry['to_account_id']):
        raise ValueError('转入账户必须对应不同的资金账户。')
    for key in ('fixed','exclude_budget'):
        flag = payload.get(key,old.get(key,False))
        if type(flag) is not bool:
            raise ValueError('expected boolean: '+key)
        entry[key] = flag
    tags = payload.get('tags',old.get('tags',[]))
    if not isinstance(tags,list) or len(tags)>100:
        raise ValueError('invalid tags')
    entry['tags'] = list(dict.fromkeys(text(v,100) for v in tags if text(v,100)))
    splits = payload.get('splits',old.get('splits',[]))
    if not isinstance(splits,list) or len(splits)>200 or splits and kind not in ('expense','income'):
        raise ValueError('invalid splits')
    if splits and old.get('splits') and 'splits' not in payload and old['currency']!=entry['currency']:
        raise ValueError('变更币种请重新指定拆分金额。')
    entry['splits'] = []
    for part in splits:
        if (not isinstance(part,dict) or set(part)-{'amount_minor','category','project'}
                or type(part.get('amount_minor')) is not int or part['amount_minor']<=0
                or not text(part.get('category'))):
            raise ValueError('拆分项需要非空分类和正整数金额。')
        entry['splits'].append(dict(amount_minor=part['amount_minor'],category=text(part['category']),
                                    project=text(part.get('project',''))))
    if splits and sum(p['amount_minor'] for p in splits)!=entry['amount_minor']:
        raise ValueError('拆分金额合计与原始金额不符。')
    if old.get('fx') and old['currency']!=entry['currency'] and 'fx' not in payload:
        raise ValueError('原币种变化，请重新指定汇率或清除折算。')
    entry['fx'] = conversion(entry,payload.get('fx',old.get('fx')))
    return entry


def contributions(row,basis='consumption'):
    """Allocate remaining minor units by largest remainder, stable by original split order."""
    if basis not in ('consumption','cash'):
        raise ValueError('basis must be consumption or cash')
    if row['status']!='posted':
        return []
    kind = row.get('kind') or row['entry_type']
    direction = row['entry_type']
    amount = row['amount_minor']
    if basis=='consumption':
        if kind not in ('income','expense'):
            return []
        amount -= row.get('refunded_minor',0)
    budget = kind=='expense' and not row.get('exclude_budget')
    parts = row.get('splits') or [dict(amount_minor=row['amount_minor'],category=row['category'])]
    if len(parts)==1:
        values=[amount]
    else:
        ratios = [divmod(amount*part['amount_minor'],row['amount_minor']) for part in parts]
        values = [n for n,_ in ratios]
        for i in sorted(range(len(parts)),key=lambda i:-ratios[i][1])[:amount-sum(values)]:
            values[i] += 1
    return [dict(amount_minor=n,category=p['category'],project=p.get('project') or row.get('project',''),
                 entry_type=direction,budget_minor=n if budget else 0) for p,n in zip(parts,values)]


def unpack(row):
    item = dict(row)
    for k in ('tags','splits','fx'):
        if isinstance(item.get(k),str):
            item[k] = json.loads(item[k])
    for k in ('fixed','exclude_budget'):
        item[k] = bool(item[k])
    return item


def validate_link(db,row):
    """Check both endpoints in the same write transaction. Never infer a match by amount."""
    target = row.get('original_id')
    if target:
        parent = db.execute('''SELECT e.amount_minor,e.currency,l.status,l.entry_type,coalesce(x.kind,l.entry_type) kind
                       FROM financial_events e JOIN ledger_entries l ON e.id=l.event_id
                       LEFT JOIN ledger_extensions x ON e.id=x.event_id WHERE e.id=?''',(target,)).fetchone()
        if (not parent or target==row['id'] or parent['currency']!=row['currency']
                or (row['kind']=='reversal' and (parent['kind'] not in ('income','expense') or parent['entry_type']==row['entry_type']))
                or (row['kind']!='reversal' and SETTLES.get(row['kind'])!=parent['kind'])):
            raise ValueError('关联交易不存在，或类型、方向、币种不一致。')
        if row['status']=='posted':
            used = db.execute("""SELECT coalesce(sum(e.amount_minor),0) FROM ledger_extensions x
                  JOIN ledger_entries l ON x.event_id=l.event_id JOIN financial_events e ON e.id=x.event_id
                  WHERE x.original_id=? AND l.status='posted' AND e.id<>?""",(target,row['id'])).fetchone()[0]
            if parent['status']!='posted' or used+row['amount_minor']>parent['amount_minor']:
                raise ValueError('退款、还款或报销累计金额超过可结算余额。')
    paid = 0
    for child in db.execute('''SELECT x.kind,e.amount_minor,e.currency,l.status,l.entry_type FROM ledger_extensions x
                              JOIN ledger_entries l ON l.event_id=x.event_id JOIN financial_events e ON e.id=x.event_id
                              WHERE x.original_id=?''',(row['id'],)):
        if child['status']=='posted':
            paid += child['amount_minor']
        if (child['currency']!=row['currency'] or
                (child['kind']=='reversal' and (row['kind'] not in ('income','expense') or row['entry_type']==child['entry_type'])) or
                (child['kind']!='reversal' and SETTLES.get(child['kind'])!=row['kind'])):
            raise ValueError('已有结算流水，请先解除关联。')
    if paid and (row['status']!='posted' or paid>row['amount_minor']):
        raise ValueError('原交易已部分或全部结算。')
