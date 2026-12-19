"""Device-local planning and deterministic evidence reviews, independent of ledger writes."""
from collections import defaultdict
from datetime import datetime, timedelta, timezone
import json
from uuid import uuid4

from .finance import contributions, currency_digits, text
from .plan_alerts import alerts, candidates, key, merchant_key
from .plan_periods import budget_breakdown, budget_summary, clock, cycle, day, local_time, subscription_summary


ZONE = 'Asia/Shanghai'
COMMON = dict(name='',currency='CNY',amount_minor=0,start=None,period='monthly',interval_days=None)
BUDGET = dict(COMMON,category='',project='',exclude_categories=[],exclude_projects=[],thresholds=[80,100],rollover=False)
SUBSCRIPTION = dict(COMMON,merchant='',status='active',trial_end=None,cancelled_on=None,reminder_days=3)


def _money(value):
    if isinstance(value,str) and value.isascii() and value.isdigit() and len(value)<=19:
        value=int(value)
    if type(value) is not int or not 0<value<2**63:
        raise ValueError('金额应为正整数最小货币单位。')
    return value


def _validate(kind,payload,previous):
    budget = kind=='budget'
    fields = BUDGET if budget else SUBSCRIPTION
    if not isinstance(payload,dict) or set(payload)-fields.keys():
        raise ValueError('规划字段无效。')
    item = {**fields,**previous,**payload}
    item['name'] = text(item['name'])
    if not item['name']:
        raise ValueError('需要填写名称。')
    currency_digits(item['currency'])
    item['amount_minor'] = str(_money(item['amount_minor']))
    start=day(item['start'])
    periods = ('monthly','yearly','custom') if budget else ('weekly','monthly','quarterly','yearly','custom')
    if item['period'] not in periods:
        raise ValueError('周期无效。')
    if item['period']=='custom':
        if type(item['interval_days']) is not int or not 1<=item['interval_days']<=3660:
            raise ValueError('自定义周期应为 1 至 3660 天。')
    else:
        item['interval_days']=None
    if budget:
        for field in ('category','project'):
            item[field]=text(item[field])
        for field in ('exclude_categories','exclude_projects'):
            values = item[field]
            if not isinstance(values,list) or len(values)>500 or any(not text(v) for v in values):
                raise ValueError('预算排除项无效。')
            item[field]=sorted({v.strip() for v in values})
        cuts=item['thresholds']
        if type(item['rollover']) is not bool or not isinstance(cuts,list) or len(cuts)>100 or any(
                type(point) is not int or not 1<=point<=100 for point in cuts):
            raise ValueError('预算结转或阈值无效。')
        item['thresholds']=sorted(set(cuts))
    else:
        item['merchant']=text(item['merchant']) or item['name']
        if item['status'] not in ('trial','active','paused','cancelled'):
            raise ValueError('订阅状态无效。')
        if type(item['reminder_days']) is not int or not 0<=item['reminder_days']<=365:
            raise ValueError('提前提醒天数无效。')
        if item['status']=='trial' and not item['trial_end']:
            raise ValueError('请填写试用结束日期。')
        if item['trial_end'] and day(item['trial_end'])<start:
            raise ValueError('试用结束日期不能早于开始日期。')
        if item['status']=='cancelled':
            item['cancelled_on']=item['cancelled_on'] or clock(None,ZONE)[0].isoformat()
            day(item['cancelled_on'])
        else:
            item['cancelled_on']=None
    return item


def _versions(db,kind,uid):
    rows = db.execute('SELECT document FROM bill_plan_versions WHERE plan_kind=? AND plan_id=? ORDER BY revision DESC',(kind,uid))
    return [json.loads(row[0]) for row in rows]


def _current(db,kind,archived=False):
    rows=db.execute("""SELECT document FROM bill_plan_versions AS p
        WHERE plan_kind=? AND NOT EXISTS (SELECT 1 FROM bill_plan_versions AS n
        WHERE n.plan_kind=p.plan_kind AND n.plan_id=p.plan_id AND n.revision>p.revision)
        ORDER BY rowid DESC""",(kind,))
    return [item for row in rows for item in [json.loads(row[0])] if archived or not item['archived']]


def _append(db,kind,item):
    now=datetime.now(timezone.utc).isoformat()
    saved=dict(item,updated_at=now,revision=item.get('revision',0)+1)
    db.execute('INSERT INTO bill_plan_versions VALUES(?,?,?,?)',
               (kind,saved['id'],saved['revision'],json.dumps(saved,ensure_ascii=False)))
    return saved


def rename_budget_categories(db,mapping):
    """Called inside the category owner's transaction; never rewrite audit history."""
    def resolve(name):
        result=mapping.get(name,name)
        if name and not result:
            raise ValueError('分类仍被预算引用，请指定迁移目标。')
        return result
    for plan in _current(db,'budget'):
        changed=dict(plan,category=resolve(plan['category']),
                     exclude_categories=sorted({resolve(x) for x in plan['exclude_categories']}))
        if changed!=plan:
            _append(db,'budget',changed)


def _save(db,kind,payload,uid,expected,archived=None):
    if uid is not None and (not isinstance(uid,str) or not uid):
        raise ValueError('缺少规划记录标识。')
    if uid is None and archived is None and expected is None:
        previous=dict(id=uuid4().hex,archived=False)
    else:
        versions=_versions(db,kind,uid)
        if not versions or type(expected) is not int or versions[0]['revision']!=expected:
            raise ValueError('记录不存在或已更新，请刷新。')
        previous=versions[0]
        if archived is not None:
            if previous['archived']==archived:
                raise ValueError('记录状态已变化。')
            return _append(db,kind,dict(previous,archived=archived))
        if previous['archived']:
            raise ValueError('请先恢复已归档的记录。')
    return _append(db,kind,_validate(kind,payload,previous))


def _facts(db,today,zone,budgets=None,*,search=''):
    """Read only planning fields, not notes, FX documents, tags or entire ledger objects.

    A budget-only query starts at the earliest active cycle (or original
    anchor for rollover). Keep a two-day buffer for mixed UTC offsets.
    """
    rows=[]
    totals=defaultdict(int)
    payments,parts=defaultdict(list),defaultdict(list)
    start=None
    if budgets is not None:
        windows=[]
        for plan in budgets:
            anchor=day(plan['start'])
            if anchor<=today:
                windows.append(anchor if plan['rollover'] else cycle(plan,anchor,today)[1])
        if not windows:
            return rows,payments,parts
        start=min(windows)
    sql="""SELECT e.id,e.amount_minor,e.currency,e.category,e.name,l.entry_type,
           l.account_id,l.status,l.occurred_at,l.counterparty,coalesce(x.kind,l.entry_type) kind,
           x.original_id,x.exclude_budget,x.splits,coalesce(x.project,'') project
           FROM ledger_entries l JOIN financial_events e ON l.event_id=e.id
           LEFT JOIN ledger_extensions x ON x.event_id=e.id
           WHERE l.status!='reversed' AND substr(l.occurred_at,1,10)<=?"""
    args=[(today+timedelta(days=2)).isoformat()]
    if search:
        # Search only the final debit, never remove its unrelated refund.
        sql=sql.replace('SELECT e.id,','SELECT instr(lower(e.note),lower(?)) AS matched_note,e.id,')
        args.insert(0,search)
    if start:
        sql+=' AND substr(l.occurred_at,1,10)>=?'
        args.append((start-timedelta(days=2)).isoformat())
    if budgets is not None:
        sql+=" AND l.status='posted' AND (l.entry_type='expense' OR x.original_id IS NOT NULL)"
    for row in db.execute(sql,args):
        stamp=local_time(row,zone)
        if stamp.date()>today or (start and stamp.date()<start):
            continue
        if row['status']=='posted' and row['original_id']:
            totals[row['original_id']]+=row['amount_minor']
        if budgets is not None and (row['kind']!='expense' or row['exclude_budget']):
            continue
        record=dict(row)
        record.update(stamp=stamp,day=stamp.date())
        rows.append(record)
    rows.sort(key=lambda row:(row['stamp'],row['id']))
    for row in rows:
        row['settled_minor']=totals[row['id']]
        if row['status']!='posted' or row['kind']!='expense':
            continue
        row['refunded_minor']=row['settled_minor']
        if budgets is None and row['amount_minor']>row['refunded_minor']:
            payments[merchant_key(row)].append(row)
        row['splits']=json.loads(row['splits']) if row['splits'] and row['splits']!='[]' else []
        for part in contributions(row):
            parts[row['currency']].append((row['day'],row['id'],part['category'],part['project'],part['budget_minor'],part['amount_minor']))
    return rows,payments,parts


def _recent_payments(db,today,zone):
    """Read candidates in descending charge order; retain at most three hits per merchant."""
    payments=defaultdict(list)
    seen={}
    sql="""SELECT e.id,e.currency,e.amount_minor,e.name,l.counterparty,l.occurred_at,
           coalesce((SELECT sum(refund.amount_minor) FROM ledger_extensions r
              JOIN ledger_entries posted ON posted.event_id=r.event_id AND posted.status='posted'
              JOIN financial_events refund ON refund.id=r.event_id
              WHERE r.original_id=e.id AND planning_visible(posted.occurred_at)),0) refunded
           FROM ledger_entries l JOIN financial_events e ON e.id=l.event_id
           LEFT JOIN ledger_extensions x ON x.event_id=e.id
           WHERE l.entry_type='expense' AND l.status='posted'
             AND coalesce(x.kind,'expense')='expense' AND l.occurred_at<?
           ORDER BY l.occurred_at DESC,l.event_id DESC"""
    high=(today+timedelta(days=2)).isoformat()
    db.create_function('planning_visible',1,lambda v:local_time({'occurred_at':v},zone).date()<=today,deterministic=True)
    for row in db.execute(sql,(high,)):
        group=merchant_key(row)
        if len(payments[group])==3 and row['occurred_at'][:10]<seen[group]:
            continue
        stamp=local_time(row,zone)
        if stamp.date()>today or row['refunded']>=row['amount_minor']:
            continue
        group_rows=payments[group]
        group_rows.append(dict(row,stamp=stamp,day=stamp.date()))
        group_rows.sort(key=lambda r:(r['stamp'],r['id']))
        if len(group_rows)>3:
            group_rows.pop(0)
        if len(group_rows)==3:
            seen[group]=(group_rows[0]['day']-timedelta(days=2)).isoformat()
    return payments


def _decision_map(db):
    rows=db.execute('SELECT evidence,topic,decision FROM bill_plan_reviews').fetchall()
    return {r[0]:r[2] for r in rows},{r[1] for r in rows if r[2]=='mute'}


def _record(db,uid,topic,decision):
    if decision=='reset':
        db.execute('DELETE FROM bill_plan_reviews WHERE evidence=? OR (topic=? AND decision=?)',(uid,topic,'mute'))
    else:
        db.execute('INSERT OR REPLACE INTO bill_plan_reviews VALUES(?,?,?,?)',
                   (uid,topic,decision,datetime.now(timezone.utc).isoformat()))


def _candidate_rows(db,payments,plans,today,include):
    decisions,_=_decision_map(db)
    return [dict(c,decision=decisions.get(c['id'])) for c in candidates(payments,plans,today)
            if include or c['id'] not in decisions]


def _report(service,db,as_of,timezone,large_minor,include):
    today,zone=clock(as_of,timezone)
    rows,payments,parts=_facts(db,today,zone)
    budgets=[budget_summary(p,parts[p['currency']],today) for p in _current(db,'budget')]
    subscriptions=[subscription_summary(p,today) for p in _current(db,'subscription')]
    totals=defaultdict(lambda:[0,0])
    for plan in subscriptions:
        total=totals[plan['currency']]
        total[0]+=int(plan['monthly_minor'])
        total[1]+=int(plan['yearly_minor'])
    imported=dict(db.execute("""SELECT entry_id,source FROM bill_import_rows
        WHERE entry_id IS NOT NULL AND owns_entry=1""")) if db.execute(
            "SELECT 1 FROM sqlite_master WHERE name='bill_import_rows'").fetchone() else {}
    decisions,muted=_decision_map(db)
    results=[]
    for item in alerts(rows,payments,parts,budgets,subscriptions,imported,today,
                       None if large_minor is None else _money(large_minor)):
        decision='mute' if item['_topic'] in muted else decisions.get(item['id'])
        if not decision or include:
            results.append(dict(item,decision=decision))
    return dict(budgets=budgets,subscriptions=subscriptions,
                candidates=_candidate_rows(db,payments,subscriptions,today,include),alerts=results,
                totals=[dict(currency=code,monthly_minor=str(m),yearly_minor=str(y))
                        for code,(m,y) in sorted(totals.items())])


class PlanningMixin:
    def _planning_write(self,op,token,params,work):
        digest=key(op,params)
        with self.store.transaction() as db:
            if not db.in_transaction:
                db.execute('BEGIN IMMEDIATE')
            if token:
                row=db.execute('SELECT digest,result FROM bill_plan_receipts WHERE operation=?',(token,)).fetchone()
                if row:
                    if row[0]!=digest:
                        raise ValueError('幂等键已用于其他请求。')
                    return json.loads(row[1])
                if self.store.get_operation_receipt(token):
                    raise ValueError('操作标识已使用。')
            saved=work(db)
            if token:
                self._save_receipt(token,op,digest,saved['id'])
                db.execute('INSERT INTO bill_plan_receipts VALUES(?,?,?)',(token,digest,json.dumps(saved)))
            return saved

    def _save_plan(self,kind,payload,uid,revision,token,archived=None):
        action={None:'save',True:'delete',False:'restore'}[archived]
        return self._planning_write(action+'_'+kind,token,[payload,uid,revision],
            lambda db:_save(db,kind,payload,uid,revision,archived))

    def save_budget(self,payload,id=None,expected_revision=None,*,idempotency_key=None):
        return self._save_plan('budget',payload,id,expected_revision,idempotency_key)

    def save_subscription(self,payload,id=None,expected_revision=None,*,idempotency_key=None):
        return self._save_plan('subscription',payload,id,expected_revision,idempotency_key)

    def delete_budget(self,id,expected_revision,*,idempotency_key=None):
        return self._save_plan('budget',{},id,expected_revision,idempotency_key,True)

    def restore_budget(self,id,expected_revision,*,idempotency_key=None):
        return self._save_plan('budget',{},id,expected_revision,idempotency_key,False)

    def delete_subscription(self,id,expected_revision,*,idempotency_key=None):
        return self._save_plan('subscription',{},id,expected_revision,idempotency_key,True)

    def restore_subscription(self,id,expected_revision,*,idempotency_key=None):
        return self._save_plan('subscription',{},id,expected_revision,idempotency_key,False)

    def budget_history(self,id):
        with self.store.transaction() as db:
            return _versions(db,'budget',id)

    def subscription_history(self,id):
        with self.store.transaction() as db:
            return _versions(db,'subscription',id)

    def list_budgets(self,as_of=None,timezone=ZONE,include_archived=False):
        today,zone=clock(as_of,timezone)
        with self.store.transaction() as db:
            plans=_current(db,'budget',include_archived)
            parts=_facts(db,today,zone,plans)[2]
            return [budget_summary(p,parts[p['currency']],today) for p in plans]

    def budget_detail(self,id,category=None,as_of=None,timezone=ZONE,expected_revision=None,q='',offset=0,limit=50):
        """Omit category for all eligible allocations, grouped by original payment."""
        if type(offset) is not int or offset<0 or type(limit) is not int or not 1<=limit<=500:
            raise ValueError('请使用有效的预算明细分页参数。')
        today,zone=clock(as_of,timezone)
        if category is not None:
            category=text(category) or '未分类'
        search=text(q,500)
        with self.store.transaction() as db:
            if not db.in_transaction:
                db.execute('BEGIN')
            saved=db.execute("SELECT document FROM bill_plan_versions WHERE plan_kind='budget' "
                             "AND plan_id=? ORDER BY revision DESC LIMIT 1",(text(id),)).fetchone()
            if not saved:
                raise ValueError('找不到该预算。')
            plan=json.loads(saved[0])
            if expected_revision is not None and (type(expected_revision) is not int or expected_revision!=plan['revision']):
                raise ValueError('预算已修改，请刷新后再查看。')
            rows,_,parts=_facts(db,today,zone,[plan],search=search)
            summary,groups=budget_breakdown(plan,parts[plan['currency']],today)
        daily=defaultdict(int)
        if category is None:
            allocations=defaultdict(int)
            for group in groups.values():
                for uid,amount in group.items():
                    allocations[uid]+=amount
        else:
            allocations=groups.get(category,{})
        matches=total=0
        items=[]
        for row in reversed(rows):
            amount=allocations.get(row['id'])
            if not amount:
                continue
            if category is None:
                daily[row['day'].isoformat()]+=amount
            if search and not row['matched_note'] and not any(
                    search.casefold() in row[field].casefold() for field in ('name','counterparty')):
                continue
            if offset<=matches<offset+limit:
                items.append(dict(id=row['id'],date=row['day'].isoformat(),category=category,name=row['name'],
                                  currency=row['currency'],amount_minor=str(amount),original_minor=str(row['amount_minor'])))
            total+=amount
            matches+=1
        fields=('id','name','revision','currency','period_start','end','as_of','used_minor','available_minor')
        return dict({k:summary[k] for k in fields},category=category,category_minor=str(sum(allocations.values())),
                    amount_minor=str(total),total=matches,items=items,offset=offset,limit=limit,
                    **({'daily':[dict(date=d,amount_minor=str(daily[d])) for d in sorted(daily)]}
                       if category is None else {}))

    def list_subscriptions(self,as_of=None,timezone=ZONE,include_archived=False):
        today,_=clock(as_of,timezone)
        with self.store.transaction() as db:
            return [subscription_summary(p,today) for p in _current(db,'subscription',include_archived)]

    def subscription_candidates(self,as_of=None,timezone=ZONE):
        today,zone=clock(as_of,timezone)
        with self.store.transaction() as db:
            return _candidate_rows(db,_recent_payments(db,today,zone),_current(db,'subscription'),today,False)

    def financial_insights(self,as_of=None,timezone=ZONE,large_minor=None,include_reviewed=False,
                           alert_limit=None,alert_offset=0,alert_id=None,*,for_briefing=False):
        if (type(alert_offset) is not int or alert_offset<0 or alert_limit is not None
                and (type(alert_limit) is not int or not 1<=alert_limit<=500)):
            raise ValueError('异常分页参数无效。')
        with self.store.transaction() as db:
            report=_report(self,db,as_of,timezone,large_minor,include_reviewed)
            items=report['alerts']
            if alert_id is not None:
                items=[a for a in items if a['id']==alert_id]
            if for_briefing:
                cutoff=(clock(as_of,timezone)[0]-timedelta(days=7)).isoformat()
                priority=('cancelled_charge','trial_end','renewal','budget','pending_refund',
                          'reimbursement','price_increase','price_decrease','large')
                items=[a for a in items if a['kind'] in priority and
                       (a['kind'] in ('pending_refund','reimbursement') or a['date']>=cutoff)]
                items.sort(key=lambda a:priority.index(a['kind']))
                report={}
            report['alert_total']=len(items)
            report['alerts']=items[alert_offset:None if alert_limit is None else alert_offset+alert_limit]
            for item in report['alerts']:
                item.pop('_topic')
            return report

    def review_candidate(self,id,decision,as_of=None,timezone=ZONE,payload=None,*,idempotency_key=None):
        if payload is not None and (not isinstance(payload,dict) or decision!='confirm'):
            raise ValueError('仅确认订阅候选时可以提供订阅内容。')
        if decision not in ('confirm','ignore','reset'):
            raise ValueError('请选择确认、忽略或重置。')
        def save(db):
            today,zone=clock(as_of,timezone)
            items=_candidate_rows(db,_recent_payments(db,today,zone),_current(db,'subscription'),today,True)
            candidate=next((c for c in items if c['id']==id),None)
            if not candidate:
                raise ValueError('候选已失效。')
            result=dict(id=id,decision=decision)
            if decision=='confirm':
                defaults={k:v for k,v in candidate.items() if k in SUBSCRIPTION}
                result['subscription']=_save(db,'subscription',{**defaults,**(payload or {})},None,None)
            _record(db,id,id,'reset' if decision=='confirm' else decision)
            return result
        return self._planning_write('review_candidate',idempotency_key,[id,decision,as_of,timezone,payload],save)

    def review_alert(self,id,decision,as_of=None,timezone=ZONE,large_minor=None,*,idempotency_key=None):
        if decision not in ('ignore','reviewed','mute','reset'):
            raise ValueError('请选择忽略、已核对、不再提醒或重置。')
        def save(db):
            items=_report(self,db,as_of,timezone,large_minor,True)['alerts']
            item=next((row for row in items if row['id']==id),None)
            if not item:
                raise ValueError('异常已变化，请刷新。')
            _record(db,id,item['_topic'],decision)
            return dict(id=id,decision=decision)
        return self._planning_write('review_alert',idempotency_key,[id,decision,as_of,timezone,large_minor],save)
