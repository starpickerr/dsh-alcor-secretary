"""Range-constrained queries. All money is integral; only aggregate strings cross the JS boundary."""
from calendar import monthrange
from collections import Counter,defaultdict,OrderedDict
from copy import deepcopy
from heapq import heappush,heapreplace
from datetime import date,datetime,timedelta
from zoneinfo import ZoneInfo,ZoneInfoNotFoundError
import json

from .finance import KINDS, contributions, conversion, currency_digits, text, unpack
from .store import _LEDGER_SELECT

_METRICS = ('income','expense','cash_in','cash_out','budget')
_ORDER = {'date_desc':'occurred_at DESC,id DESC','date_asc':'occurred_at,id',
          'amount_asc':'amount_minor,id','amount_desc':'amount_minor DESC,id DESC'}


def _total(currency, sums):
    return dict(currency=currency,net_minor=str(sums['income']-sums['expense']),
                net_spend_minor=str(sums['expense']-sums['income']),
                **{k+'_minor':str(sums[k]) for k in _METRICS})


def _zone(name):
    if not name:
        return None
    try:
        return ZoneInfo(name)
    except (ValueError,TypeError,ZoneInfoNotFoundError) as error:
        raise ValueError('请指定有效的 IANA 时区。') from error


def _day(stamp, zone):
    if zone is None:
        return stamp[:10]
    when=datetime.fromisoformat(stamp.replace('Z','+00:00'))
    return (when.astimezone(zone) if when.tzinfo else when).date().isoformat()


def _amount(v):
    if isinstance(v,str) and v.isascii() and v.isdigit():
        v=int(v)
    if type(v) is not int or not 0<=v<=2**63-1:
        raise ValueError('金额范围需使用非负整数最小单位。')
    return v


def _where(db, start=None,end=None,q=None,category=None,tag=None,project=None,account_id=None,
           channel=None,currency=None,status=None,kind=None,entry_type=None,min_minor=None,
           max_minor=None,timezone=None,counterparty=None,fixed=None,exclude_budget=None):
    sql,args=[],[]
    zone=_zone(timezone)
    if zone:
        db.create_function('posting_day',1,lambda stamp:_day(stamp,zone),deterministic=True)
    day="posting_day(l.occurred_at)" if zone else "substr(l.occurred_at,1,10)"
    if start and end and start>end:
        raise ValueError('开始日期晚于结束日期。')
    for value,op,buffer in ((start,'>=',-2),(end,'<=',2)):
        if value:
            bound=date.fromisoformat(value)
            if zone:
                # Keep the expression index usable even when transactions have mixed UTC offsets.
                edge=min(date.max.toordinal(),max(1,bound.toordinal()+buffer))
                sql.append('substr(l.occurred_at,1,10) '+op+' ?')
                args.append(date.fromordinal(edge).isoformat())
            sql.append(day+' '+op+' ?')
            args.append(bound.isoformat())
    if q:
        sql.append('('+' OR '.join('instr(lower('+key+'),lower(?))>0' for key in ('e.name','e.note','l.counterparty','e.category'))+')')
        args.extend([text(q,500)]*4)
    for column,value in [('e.currency',currency),('l.status',status),('coalesce(x.kind,l.entry_type)',kind),
                         ('x.channel',channel),('l.counterparty',counterparty)]:
        if value is not None and (value!='' or column=='l.counterparty'):
            sql.append(column+'=?')
            args.append(text(value))
    for column,value in [('fixed',fixed),('exclude_budget',exclude_budget)]:
        if value is not None:
            if type(value) is not bool:
                raise ValueError('筛选开关需为布尔值。')
            sql.append('coalesce(x.'+column+',0)=?')
            args.append(value)
    if kind and kind not in KINDS:
        raise ValueError('交易类型无效。')
    if entry_type:
        if entry_type not in ('income','expense'):
            raise ValueError('无效收支方向。')
        if account_id:
            sql.append("CASE WHEN x.to_account_id=? THEN 'income' ELSE l.entry_type END=?")
            args.extend([account_id,entry_type])
        else:
            sql.append('l.entry_type=?')
            args.append(entry_type)
    if account_id:
        sql.append('(l.account_id=? OR x.to_account_id=?)')
        args.extend([text(account_id)]*2)
    if tag:
        sql.append('EXISTS (SELECT 1 FROM json_each(x.tags) WHERE value=?)')
        args.append(text(tag))
    if category or project:
        filters = []
        if category:
            filters.append("coalesce(nullif(json_extract(line.value,'$.category'),''), '未分类')=?")
            args.append(text(category))
        if project:
            filters.append("coalesce(nullif(json_extract(line.value,'$.project'),''),x.project,'')=?")
            args.append(text(project))
        sql.append("""EXISTS (SELECT 1 FROM json_each(CASE WHEN x.splits IS NULL OR x.splits='[]'
                  THEN json_array(json_object('category',e.category)) ELSE x.splits END) line WHERE """+' AND '.join(filters)+')')
    for value,op in ((min_minor,'>='),(max_minor,'<=')):
        if value not in ('',None):
            sql.append('e.amount_minor '+op+' ?')
            args.append(_amount(value))
    if account_id:
        # The same internal movement is an inflow on its destination account.
        query = _LEDGER_SELECT.replace('    l.entry_type,', "    CASE WHEN x.to_account_id=? THEN 'income' ELSE l.entry_type END AS entry_type,")
        args.insert(0,account_id)
    else:
        query = _LEDGER_SELECT
    where = ''.join(' AND '+condition for condition in sql)
    if start or end:
        query=query.replace('JOIN ledger_entries l ON','JOIN ledger_entries l INDEXED BY ledger_by_day ON')
    return query.replace('SELECT\n    e.id,','SELECT\n    '+day+' AS day, e.id,')+where,args


def _allocated(row,basis,category=None,project=None):
    for part in contributions(row,basis):
        if category and category!=(part['category'] or '未分类') or project and project!=part['project']:
            continue
        yield part


class _ExactSum:
    def __init__(self):
        self.total = 0

    def step(self,value):
        self.total += value

    def finalize(self):
        # sqlite3 cannot marshal aggregate integers beyond signed 64 bits.
        return str(self.total)


def _group(db, query, args, basis, category, project):
    daily = defaultdict(Counter)
    total = 0
    if category or project:
        # A division can span multiple categories; use the same integer allocation as budgets.
        for item in db.execute(query,args):
            total+=1
            row=unpack(item)
            sums=daily[row['day'],row['currency']]
            for part in _allocated(row,basis,category,project):
                sums[part['entry_type']]+=part['amount_minor']
            for part in _allocated(row,'consumption',category,project):
                sums['budget']+=part['budget_minor']
            for part in _allocated(row,'cash',category,project):
                sums['cash_in' if part['entry_type']=='income' else 'cash_out']+=part['amount_minor']
    else:
        db.create_aggregate('amount_sum',1,_ExactSum)
        for day,code,typ,kind,exclude,status,n,amount,refund in db.execute("""
            SELECT day,currency,entry_type,kind,exclude_budget,status,count(*),amount_sum(amount_minor),amount_sum(refunded_minor)
            FROM ("""+query+""") GROUP BY day,currency,entry_type,kind,exclude_budget,status""",args):
            amount,refund=int(amount),int(refund)
            total+=n
            sums=daily[day,code]
            if status!='posted':
                continue
            sums['cash_in' if typ=='income' else 'cash_out']+=amount
            if kind=='expense' and not exclude:
                sums['budget']+=amount-refund
            if basis=='cash' or kind in ('income','expense'):
                sums[typ]+=amount if basis=='cash' else amount-refund
    totals = defaultdict(Counter)
    days = defaultdict(list)
    for (day,code),sums in sorted(daily.items()):
        totals[code].update(sums)
        days[day].append(_total(code,sums))
    return dict(total=total,totals=[_total(k,v) for k,v in sorted(totals.items())],
                days=[dict(date=day,totals=days[day]) for day in sorted(days,reverse=True)])


def _converted(db,query,args,basis,category,project,target):
    """Convert each selected posting at its saved quote, never borrow a different row's rate."""
    currency_digits(target)
    sources,sums = Counter(),Counter()
    covered=missing=0
    for item in db.execute(query,args):
        if item['status']!='posted':
            continue
        row = unpack(item)
        code = row['currency']
        fx = row.get('fx')
        if code!=target:
            if not fx or fx.get('currency')!=target:
                missing+=1
                continue
            sources[code,fx['source'],fx['at'],fx['rate']]+=1
        covered+=1
        def convert(amount):
            if not amount or code==target:
                return amount
            return conversion(dict(currency=code,amount_minor=amount),fx)['converted_minor']
        cash=sum(part['amount_minor'] for part in _allocated(row,'cash',category,project))
        cost=sum(part['amount_minor'] for part in _allocated(row,'consumption',category,project))
        sums['cash_in' if row['entry_type']=='income' else 'cash_out']+=convert(cash)
        sums[row['entry_type']]+=convert(cash if basis=='cash' else cost)
        if row['kind']=='expense' and not row['exclude_budget']:
            sums['budget']+=convert(cost)
    quotes=[dict(currency=code,source=source,at=at,rate=rate,count=count)
            for (code,source,at,rate),count in sources.most_common(50)]
    return dict(currency=target,covered_count=covered,missing_count=missing,totals=_total(target,sums),
                sources=quotes,source_count=len(sources))


def _bounds(year,month,as_of):
    if type(year) is not int or not 2<=year<=9999 or month is not None and (type(month) is not int or not 1<=month<=12):
        raise ValueError('报表年月无效。')
    start = date(year,month or 1,1)
    end = date(year,month or 12,monthrange(year,month or 12)[1])
    prev_start = (start-timedelta(days=1)).replace(day=1) if month else start.replace(year=year-1)
    prev_end = start-timedelta(days=1)
    if start<=as_of<=end:
        end = as_of
        prev_month = prev_start.month if month else end.month
        prev_end = date(prev_start.year,prev_month,min(end.day,monthrange(prev_start.year,prev_month)[1]))
    return start,end,prev_start,prev_end


class AnalyticsMixin:
    def _cached(self,db,key,build):
        # Every report and its epoch come from the same WAL snapshot. Never cache
        # uncommitted changes inside an import/rollback or rely on second-precision stamps.
        if db.in_transaction:
            return build()
        db.execute('BEGIN')
        version = db.execute('SELECT n FROM ledger_epoch WHERE id=1').fetchone()[0]
        if getattr(self,'_report_epoch',None)!=version:
            self._report_epoch=version
            self._report_cache=OrderedDict()
        if key in self._report_cache:
            self._report_cache.move_to_end(key)
            return deepcopy(self._report_cache[key])
        value=build()
        if len(self._report_cache)>=12:
            self._report_cache.popitem(last=False)
        self._report_cache[key]=deepcopy(value)
        return value

    def ledger_periods(self,year=None,currency=None,basis='consumption',as_of=None,timezone=None):
        """Batch month cards; retain the lightweight, yearless count-only index."""
        if year is not None and (type(year) is not int or not 1<=year<=9999):
            raise ValueError('账单年份无效。')
        if currency:
            currency_digits(currency)
        if basis not in ('consumption','cash'):
            raise ValueError('统计口径无效。')
        today=date.fromisoformat(as_of) if as_of else datetime.now(_zone(timezone)).date()
        with self.store._conn() as db:
            if year is None:
                sql="""SELECT substr(l.occurred_at,1,7) AS period,e.currency,count(*)
                       FROM ledger_entries l INDEXED BY ledger_month_index
                       JOIN financial_events e ON l.event_id=e.id"""
                if currency:
                    sql+=' WHERE e.currency=?'
                sql+=' GROUP BY period,e.currency ORDER BY period DESC,e.currency'
                return self._cached(db,('periods',None,currency),lambda:[
                    dict(year=int(key[:4]),month=int(key[5:7]),currency=code,count=n)
                    for key,code,n in db.execute(sql,[currency] if currency else [])])

            def cards():
                # Use the report's indexed day/currency scope and linked refund
                # lookup. The row count still includes pending/reversed records.
                query,args=_where(db,start=f'{year:04d}-01-01',end=f'{year:04d}-12-31',
                                  currency=currency,timezone=timezone)
                amount='amount_minor' if basis=='cash' else (
                    "CASE WHEN kind IN ('income','expense') THEN amount_minor-refunded_minor ELSE 0 END")
                db.create_aggregate('amount_sum',1,_ExactSum)
                sql=f"""WITH postings AS (
                          SELECT substr(day,1,7) AS period,currency,entry_type,
                                 CASE WHEN status='posted' AND (substr(day,1,7)!=? OR day<=?)
                                      THEN {amount} ELSE 0 END AS value
                          FROM ({query}))
                        SELECT period,currency,count(*),
                               amount_sum(CASE WHEN entry_type='income' THEN value ELSE 0 END),
                               amount_sum(CASE WHEN entry_type='expense' THEN value ELSE 0 END)
                        FROM postings GROUP BY period,currency ORDER BY period DESC,currency"""
                cutoff=today.isoformat()
                return [dict(year=year,month=int(period[5:7]),currency=code,count=n,
                             income_minor=income,expense_minor=expense)
                        for period,code,n,income,expense in db.execute(sql,[cutoff[:7],cutoff,*args])]

            return self._cached(db,('periods',year,currency,basis,today,timezone),cards)

    def query_ledger(self, *, offset=0,limit=100,sort='date_desc',basis='consumption',convert_to=None,**filters):
        if (type(offset) is not int or not 0<=offset<2**63 or type(limit) is not int
                or not 1<=limit<=500 or sort not in _ORDER or basis not in ('consumption','cash')):
            raise ValueError('分页、排序或统计口径无效。')
        with self.store._conn() as db:
            query,args=_where(db,**filters)
            cache_key=('group',basis,convert_to,json.dumps(filters,sort_keys=True,ensure_ascii=False))
            def summarize():
                inputs = db,query,args,basis,filters.get('category'),filters.get('project')
                result = _group(*inputs)
                if convert_to is not None:
                    result['converted'] = _converted(*inputs,convert_to)
                return result
            result = self._cached(db,cache_key,summarize)
            rows = db.execute(query+' ORDER BY '+_ORDER[sort]+' LIMIT ? OFFSET ?',args+[limit,offset])
            return dict(result,items=[unpack(r) for r in rows],offset=offset,limit=limit,basis=basis)

    def finance_report(self,year,month=None,currency='CNY',basis='consumption',timezone=None,as_of=None):
        currency_digits(currency)
        if basis not in ('consumption','cash'):
            raise ValueError('统计口径无效。')
        today=date.fromisoformat(as_of) if as_of else datetime.now(_zone(timezone)).date()
        first,last,before,until=_bounds(year,month,today)
        with self.store._conn() as db:
            key=('report',year,month,currency,basis,timezone,today)
            return self._cached(db,key,lambda:self._report(db,year,month,currency,basis,timezone,first,last,before,until))

    def _report(self,db,year,month,currency,basis,timezone,first,last,before,until):
        span=(last-first).days+1
        months=last.month-first.month+1
        days=defaultdict(Counter)
        current,previous=Counter(),Counter()
        categories,prior=Counter(),Counter()
        merchants=Counter()
        leaders={'income':[],'expense':[]}
        rankings={'income':Counter(),'expense':Counter()}
        counts=Counter()
        for start,end,summary,buckets in ((before,until,previous,prior),(first,last,current,categories)):
            query,args = _where(db,start=start.isoformat(),end=end.isoformat(),currency=currency,status='posted',timezone=timezone)
            # Keep full notes, metadata and tags out of the scan. Fetch only the
            # bounded set of winning rows in full after computing their ranks.
            sql="""SELECT day,id,amount_minor,category,name,entry_type,counterparty,kind,
                          coalesce(fixed,0),exclude_budget,splits,refunded_minor FROM ("""+query+")"
            for day,uid,value,cat,name,typ,merchant,kind,fixed,exclude,splits,refund in db.execute(sql,args):
                cash='cash_in' if typ=='income' else 'cash_out'
                total=value if basis=='cash' else value-refund if kind in ('expense','income') else 0
                budget=value-refund if kind=='expense' and not exclude else 0
                summary[typ]+=total
                summary[cash]+=value
                summary['budget']+=budget
                if total:
                    if splits=='[]':
                        parts=[(cat or '未分类',total)]
                    else:
                        row=dict(splits=json.loads(splits),entry_type=typ,kind=kind,amount_minor=value,
                                 refunded_minor=refund,status='posted',category=cat)
                        parts=[(r['category'],r['amount_minor']) for r in contributions(row,basis)]
                    for label,part in parts:
                        buckets[typ,label]+=part
                        if summary is current:
                            rankings[typ][label,name]+=part
                            counts[typ,label,name]+=1
                if summary is previous:
                    continue
                key = day if month else day[:7]+'-01'
                days[key][typ]+=total
                days[key][cash]+=value
                days[key]['budget']+=budget
                if typ=='expense' and total:
                    merchants[merchant]+=total
                    current['fixed' if fixed else 'variable']+=total
                if total:
                    heap=leaders[typ]
                    if len(heap)<20:
                        heappush(heap,(total,uid))
                    elif (total,uid)>heap[0]:
                        heapreplace(heap,(total,uid))
        for typ,items in leaders.items():
            leaders[typ]=[dict(self.store.get_ledger(uid),report_minor=amount)
                          for amount,uid in sorted(items,reverse=True)]
        def ranking(typ):
            total=current[typ]
            return [dict(id=json.dumps([typ,label,name],ensure_ascii=False),category=label,name=name,amount_minor=str(n),entry_count=counts[typ,label,name],
                         share_basis_points=(10000*n+total//2)//total if total else 0)
                    for (label,name),n in rankings[typ].most_common(30)]
        trend=[]
        cumulative=0
        for i in range(monthrange(year,month)[1] if month else 12):
            day=date(year,month or i+1,i+1 if month else 1)
            values=_total(currency,days[day.isoformat()])
            cumulative+=int(values['net_minor'])
            trend.append(dict(date=day.isoformat(),**values,cumulative_minor=str(cumulative),future=day>last))
        def category_list(direction):
            keys = {name for typ,name in categories.keys()|prior.keys() if typ==direction}
            return [dict(category=name,amount_minor=str(categories[direction,name]),previous_minor=str(prior[direction,name]))
                    for name in sorted(keys,key=lambda k:(-categories[direction,k],k))]
        return dict(currency=currency,basis=basis,days=span,months=months,start=first.isoformat(),end=last.isoformat(),
                    previous_start=before.isoformat(),previous_end=until.isoformat(),
                    totals=_total(currency,current),previous=_total(currency,previous),trend=trend,
                    categories=category_list('expense'),income_categories=category_list('income'),
                    merchants=[dict(counterparty=k,amount_minor=str(v)) for k,v in merchants.most_common(30) if v],
                    rankings={k:ranking(k) for k in rankings},
                    largest=leaders['expense'],income_largest=leaders['income'],
                    fixed_minor=str(current['fixed']),variable_minor=str(current['variable']),
                    day_average_minor=str((current['expense']+span//2)//span),
                    month_average_minor=str((current['expense']+months//2)//months))
