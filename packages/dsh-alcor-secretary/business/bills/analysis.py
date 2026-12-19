"""Bounded, exact finance projections for Agent explanations and filtered exports."""
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal, localcontext, ROUND_HALF_UP
import re

from .domain.analytics import _allocated, _where
from .domain.finance import currency_digits, unpack


def _integer(value):
    if type(value) is int or isinstance(value, str) and re.fullmatch(r'-?[0-9]{1,30}', value):
        return int(value)
    raise ValueError('金额必须为最小单位整数。')


def _ratio(n, d, percentage=False):
    if not d:
        return None
    with localcontext() as context:
        context.prec = 70
        value = Decimal(n) * (100 if percentage else 1) / Decimal(d)
        return str(value.quantize(Decimal('0.01' if percentage else '1'), rounding=ROUND_HALF_UP))


def amount(currency, amount=None, amount_minor=None, base_minor=None):
    places = currency_digits(currency)
    if (amount is None) == (amount_minor is None):
        raise ValueError('请指定十进制金额或最小单位金额之一。')
    if amount is not None:
        if not isinstance(amount,str) or not re.fullmatch(r'-?[0-9]{1,19}(?:\.[0-9]{1,4})?',amount):
            raise ValueError('请传入十进制金额字符串。')
        scaled = Decimal(amount).scaleb(places)
        if scaled != scaled.to_integral_value():
            raise ValueError('金额精度超出币种要求。')
        amount_minor = int(scaled)
    value = _integer(amount_minor)
    with localcontext() as context:
        context.prec = 70
        result = dict(currency=currency,amount_minor=str(value),amount=format(Decimal(value).scaleb(-places),'f'))
    if base_minor is not None:
        base = _integer(base_minor)
        result.update(base_minor=str(base),delta_minor=str(value-base),
                      percent=_ratio(value,base,True),change_percent=_ratio(value-base,abs(base),True))
    return result


def _exclude(values):
    if not isinstance(values,list) or len(values)>1000 or any(not isinstance(k,str) or not k.strip() for k in values):
        raise ValueError('请指定有效排除范围。')
    return set(values)


def compare(svc,start,end,currency,baseline_start=None,baseline_end=None,basis='consumption',
            exclude_categories=None,exclude_projects=None,exclude_ids=None,**filters):
    """One SQLite snapshot for both windows; never sum across currencies."""
    currency_digits(currency)
    if basis not in ('consumption','cash') or (baseline_start is None)!=(baseline_end is None):
        raise ValueError('统计口径或对比时间范围无效。')
    excluded = [_exclude(v if v is not None else []) for v in (exclude_categories,exclude_projects,exclude_ids)]
    def period(db,first,last):
        lower,upper = date.fromisoformat(first),date.fromisoformat(last)
        days = (upper-lower).days+1
        months = (upper.year-lower.year)*12+upper.month-lower.month+1
        if days<1:
            raise ValueError('结束日期必须不早于开始日期。')
        query,args = _where(db,start=first,end=last,currency=currency,status='posted',**filters)
        totals,groups,samples = Counter(),Counter(),defaultdict(list)
        count = 0
        for entry in db.execute(query+' ORDER BY occurred_at DESC,id', args):
            row = unpack(entry)
            if row['id'] in excluded[2]:
                continue
            included = False
            for part in _allocated(row,basis,filters.get('category'),filters.get('project')):
                cat = part['category'] or '未分类'
                if cat in excluded[0] or part['project'] in excluded[1]:
                    continue
                included = True
                totals[part['entry_type']] += part['amount_minor']
                if part['entry_type']=='expense':
                    groups[cat] += part['amount_minor']
                    if len(samples[cat])<3 and row['id'] not in samples[cat]:
                        samples[cat].append(row['id'])
            count += int(included)
        expense,income = totals['expense'],totals['income']
        return (dict(start=first,end=last,days=days,calendar_months=months,entry_count=count,
                     income_minor=str(income),expense_minor=str(expense),net_minor=str(income-expense),
                     average_day_minor=_ratio(expense,days),average_month_minor=_ratio(expense,months)),
                groups,samples)

    with svc.store._conn() as db:
        if not db.in_transaction:
            db.execute('BEGIN')
        current,groups,samples = period(db,start,end)
        previous,old,old_samples = (period(db,baseline_start,baseline_end) if baseline_start is not None
                                    else (None,Counter(),defaultdict(list)))
    result = dict(current=current,baseline=previous,currency=currency,basis=basis,
                  filters=dict(filters,exclude_categories=sorted(excluded[0]),exclude_projects=sorted(excluded[1]),
                               exclude_ids=sorted(excluded[2])))
    if previous:
        base = int(previous['expense_minor'])
        delta = int(current['expense_minor'])-base
        result.update(delta_minor=str(delta),change_percent=_ratio(delta,base,True))
    result['categories'] = [
        dict(category=cat,expense_minor=str(groups[cat]),baseline_minor=str(old[cat]) if previous else None,
             delta_minor=str(groups[cat]-old[cat]) if previous else None,
             change_percent=_ratio(groups[cat]-old[cat],old[cat],True) if previous else None,
             sample_ids=samples[cat],baseline_sample_ids=old_samples[cat])
        for cat in sorted(groups.keys() | old.keys(),key=lambda k:(-abs(groups[k]-old[k]),k))]
    return result


def export_rows(svc, params):
    start,end = params['start'],params['end']
    filters = params.get('filters') or {}
    if not filters:
        return svc.list_ledger_between(start,end)
    if not isinstance(filters,dict) or set(filters) - {
            'q','counterparty','category','tag','project','account_id','channel','currency',
            'status','kind','entry_type','min_minor','max_minor','timezone','fixed','exclude_budget'}:
        raise ValueError('导出筛选范围无效。')
    if not start or not end:
        raise ValueError('导出需要起止日期。')
    with svc.store._conn() as db:
        sql,args = _where(db,start=start,end=end,**filters)
        return [unpack(row) for row in db.execute(sql+' ORDER BY occurred_at,id',args)]
