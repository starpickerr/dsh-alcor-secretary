"""Finance facts for an enabled briefing source and explicit owner-created links.

The briefing source reads only. The existing briefing commit owns the checkpoint;
neither preview nor a failed model turn consumes any alert. No timer or settlement
is created here. An organizer completion is not evidence that money arrived.
"""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
from zoneinfo import ZoneInfo

from business.apple_provider import digest, native
from business.apple_briefing import AppleBriefingAdapter
from .finance import currency_digits


PREF = 'finance:briefing'
LINK = 'finance:link:'
LABELS = {'loan':'核对借贷到期情况','reimbursement':'跟进报销','subscription':'确认订阅续费','refund':'跟进退款'}
ALERTS = {'budget':('预算风险','budget'), 'renewal':('订阅即将续费','subscription'),
          'trial_end':('试用即将结束','subscription'), 'price_increase':('订阅扣款上涨','subscription'),
          'price_decrease':('订阅扣款下降','subscription'), 'cancelled_charge':('取消后仍有扣款','subscription'), 'large':('大额消费待核对','entry'),
          'pending_refund':('退款待跟进','refund'), 'reimbursement':('报销待跟进','reimbursement')}


def _get(owner,key,default=None):
    row = owner.meta.execute('SELECT document FROM settings WHERE key=?',(key,)).fetchone()
    return json.loads(row[0]) if row else default


def _preferences(owner):
    return _get(owner,PREF,dict(period='off',currency='CNY'))


def _money(minor, currency):
    return f'{Decimal(minor).scaleb(-currency_digits(currency)):f} {currency}'


def _summary(owner, day, zone, focus):
    saved = _preferences(owner)
    period = saved['period']
    for word,key in [('本周','week'),('上周','weekly'),('本月','month'),('上月','monthly')]:
        if word in focus and any(term in focus for term in ('账单','收支','财务','消费')):
            period = key
            break
    if period=='off':
        return
    if period in ('weekly','week'):
        monday = day-timedelta(days=day.weekday())
        start,end = (monday-timedelta(days=7),monday-timedelta(days=1)) if period=='weekly' else (monday,day)
    else:
        end = day.replace(day=1)-timedelta(days=1) if period=='monthly' else day
        start = end.replace(day=1)
    currency = saved['currency']
    result = owner.bills.query_ledger(start=str(start),end=str(end),currency=currency,basis='consumption',timezone=zone,limit=1)
    for row in result['totals']:
        if row['currency']==currency:
            title = f'{start} 至 {end} 收支摘要'
            text = '收入 '+_money(row['income_minor'],currency)+'，消费 '+_money(row['expense_minor'],currency)
            return title,text,dict(kind='summary',id=f'{start}:{end}:{currency}')


def briefing_source(owner,run_at,since=None,focus=''):
    """Only collect redacted, actionable facts. Never send notes, names or payment IDs to the model."""
    result = dict(source='alcor_bills',account_id='local',collected_at=run_at,items=[],cursors={'until':run_at},errors=[])
    enabled = owner.source_group_settings().get('alcor_bills')
    if enabled is None:
        enabled = any(s.get('source')=='alcor_bills' for s in owner.source_settings())
    if not enabled:
        return result
    zone = owner.briefing.actions.preferences().get('time_zone') or 'Asia/Shanghai'
    day = datetime.fromisoformat(run_at.replace('Z','+00:00')).astimezone(ZoneInfo(zone)).date()
    def emit(title,text,link):
        uid = 'finance:'+digest([title,link])
        signature = digest([title,text])
        saved = owner.briefing.store.get_source_item_by_key('alcor_bills','local',uid)
        if saved and saved[0].payload.get('finance_signature')==signature:
            return
        fact = title+'：'+text
        result['items'].append(dict(source_id=uid,title=title,snippet=text,occurred_at=run_at,
            payload=dict(body=fact,briefing_fact=fact,finance_signature=signature,finance_link=link)))
    insights = owner.bills.financial_insights(as_of=str(day),timezone=zone,alert_limit=30,for_briefing=True)
    for alert in insights['alerts']:
        if alert['kind'] not in ALERTS or alert.get('decision'):
            continue
        title,kind = ALERTS[alert['kind']]
        ids = alert.get('entry_ids') or []
        if any(owner.meta.execute('SELECT 1 FROM projection WHERE id=? AND archived=1',(uid,)).fetchone() for uid in ids):
            continue
        target = alert.get('target_id') or (ids[0] if ids else None)
        if not target:
            kind,target = 'anomaly',alert['id']
        fields = []
        if alert.get('amount_minor') is not None and alert.get('currency'):
            fields.append(_money(alert['amount_minor'],alert['currency']))
        if alert.get('date') and alert['kind'] not in ('budget','reimbursement','pending_refund'):
            fields.append(alert['date'])
        emit(title,' · '.join(fields) or '请核对账单',dict(kind=kind,id=target))
    summary = _summary(owner,day,zone,focus or '')
    if summary:
        emit(*summary)
    return result


def _origin(owner,kind,uid):
    if kind=='subscription':
        value = next((r for r in owner.bills.list_subscriptions() if r['id']==uid),None)
        if not value:
            raise ValueError('订阅不可用。')
        return value.get('next_due'),value['status'] not in ('active','trial')
    if kind=='refund':
        entry = owner.bills.get_ledger(uid)
        if not entry or entry['kind'] not in ('expense','refund'):
            raise ValueError('退款来源不可用。')
        return None,(entry['status']=='posted' if entry['kind']=='refund'
                     else int(entry.get('refunded_minor',0))>=int(entry['amount_minor']))
    value = owner.bills.get_obligation(uid)
    if not value or value['kind'] not in (('advance',) if kind=='reimbursement' else ('lend','borrow')):
        raise ValueError('关联来源与账单类型不符。')
    return None,value['state']=='settled'


def _mode(owner,domain):
    return owner.apple.mode(domain) if owner.apple_native else 'local'


def _links(owner):
    for (doc,) in owner.meta.execute("SELECT document FROM settings WHERE key LIKE 'finance:link:%'"):
        row = json.loads(doc)
        if row['mode']==_mode(owner,row['domain']):
            yield row


def _current(owner,domain,uid):
    if owner.apple_native:
        return AppleBriefingAdapter(owner.apple,domain).current(uid)
    if domain=='tasks':
        return owner.invoke(domain,'get_todo',dict(todo_id=uid))
    return owner.invoke(domain,'get_event',dict(id=uid))


def _status(owner,link):
    row = dict(link,status='unavailable',settled=False)
    try:
        occurrence,settled = _origin(owner,link['kind'],link['id'])
        row['settled'] = settled
        row['current'] = occurrence==link['occurrence']
        if not link.get('target_id'):
            return dict(row,status='uncertain')
        target = _current(owner,link['domain'],link['target_id'])
        if target:
            row['status'] = target.get('status') or 'scheduled'
    except (LookupError,ValueError,RuntimeError,PermissionError):
        pass  # Keep disconnected links. Never automatically recreate them.
    return row


def _create(owner,domain,kind,when,key):
    stamp = datetime.fromisoformat(when.replace('Z','+00:00'))
    if stamp.tzinfo is None or stamp<=datetime.now(timezone.utc):
        raise ValueError('请指定带时区的未来提醒时间。')
    if domain=='tasks':
        zone = owner.briefing.actions.preferences().get('time_zone') or 'UTC'
        local = stamp.astimezone(ZoneInfo(zone))
        payload = dict(title=LABELS[kind],due_on=str(local.date()),due_time=local.strftime('%H:%M'),
                       timezone=zone,remind_at=stamp.isoformat())
        return owner.invoke(domain,'create_todo',dict(payload=payload),key)
    payload = dict(title=LABELS[kind],start_at=stamp.isoformat(),end_at=(stamp+timedelta(minutes=15)).isoformat())
    if owner.apple_native:
        payload['alarms'] = [dict(offset=0)]
    return owner.invoke(domain,'create_event',payload,key)


def _link(owner,kind,id,domain,when=None,target_id=None):
    if not isinstance(kind,str) or kind not in LABELS or not isinstance(id,str) or not id.strip() or domain not in ('tasks','calendar'):
        raise ValueError('无效的账单提醒。')
    if ((when is None)==(target_id is None)
            or when is not None and (not isinstance(when,str) or not when.strip())
            or target_id is not None and (not isinstance(target_id,str) or not target_id.strip())):
        raise ValueError('请选择已有记录或指定提醒时间。')
    if owner.meta.execute('SELECT 1 FROM projection WHERE id=? AND archived=1',(id,)).fetchone():
        raise ValueError('账单已归档，不再新建关联。')
    occurrence,settled = _origin(owner,kind,id)
    if settled:
        raise ValueError('该事项已结清或不再有效。')
    mode = _mode(owner,domain)
    key = LINK+digest([kind,id,domain,mode,occurrence])
    if target_id:
        if owner.apple_native:
            if not native(target_id) and not target_id.startswith('ekb:'):
                raise ValueError('需要当前可访问的 Apple 项目。')
            # Versioned handles must still resolve under the current account and mode.
            target_id = AppleBriefingAdapter(owner.apple,domain).get(target_id)['id']
        else:
            if native(target_id) or target_id.startswith('ekb:') or '@' in target_id:
                raise ValueError('需要本机事务或日程 ID。')
            target = _current(owner,domain,target_id)
            if (not target or target['id']!=target_id or target.get('apple_pending')
                    or owner.meta.execute('SELECT 1 FROM projection WHERE id=? AND archived=1',(target_id,)).fetchone()):
                raise ValueError('关联目标已变化。')
    row = dict(kind=kind,id=id,domain=domain,mode=mode,occurrence=occurrence,when=when)
    if target_id:
        row['target_id'] = target_id
    with owner.meta:
        # Serialize the reverse uniqueness check and claim, even with multiple workers.
        claimed = owner.meta.execute('INSERT OR IGNORE INTO settings VALUES (?,?)',(key,json.dumps(row))).rowcount
        if not claimed:
            previous = _get(owner,key)
            if not previous or not previous.get('target_id'):
                raise ValueError('上次结果待核对，未重复创建提醒。')
            if target_id and previous['target_id']!=target_id or when and when!=previous.get('when'):
                raise ValueError('已有其他关联，请在原事务或日程中修改。')
        elif target_id and any(other.get('target_id')==target_id and other['domain']==domain and
                               other!=row for other in _links(owner)):
            raise ValueError('该目标已关联其他账单。')
    if not claimed:
        return _status(owner,previous)
    if not target_id:
        # Persist only a claim until the external write has been re-read successfully.
        try:
            target = _create(owner,domain,kind,when,key)
        except (ValueError,PermissionError):
            if not owner.apple_native or not _get(owner,'eventkit:op:'+digest(key)):
                with owner.meta:
                    owner.meta.execute('DELETE FROM settings WHERE key=?',(key,))
            raise
        target_id = AppleBriefingAdapter(owner.apple,domain).link(target)['id'] if owner.apple_native else target['id']
        row['target_id'] = target_id
        with owner.meta:
            owner.meta.execute('UPDATE settings SET document=? WHERE key=?',(json.dumps(row),key))
    return _status(owner,row)


def dispatch(owner,method,args,request_id=None):
    if method=='finance_links':
        if set(args)-{'kind','domain','id','target_id'}:
            raise ValueError('无效筛选条件。')
        items = [_status(owner,r) for r in _links(owner) if all(r.get(k)==v for k,v in args.items())]
        return dict(items=items,preferences=_preferences(owner))
    if not isinstance(request_id,str) or not request_id:
        raise ValueError('账单联动需要操作标识。')
    if method=='link_finance_reminder':
        return _link(owner,**args)
    if method=='set_finance_briefing':
        if set(args)!={'period','currency'} or args['period'] not in ('off','weekly','monthly'):
            raise ValueError('请选择有效的汇总周期和币种。')
        currency_digits(args['currency'])
        with owner.meta:
            owner.meta.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(PREF,json.dumps(args)))
        return args
    raise ValueError('未知联动操作。')


def decorate(owner,records,domain=None):
    """Match only already visible records; never scan Apple to render a backlink."""
    aliases = {(row['domain'],row['target_id']):dict(kind=row['kind'],id=row['id']) for row in _links(owner) if row.get('target_id')}
    if not aliases:
        return records
    for outer in records:
        raw = outer.get('business',outer)
        kind = domain or {'task':'tasks','event':'calendar'}.get(outer.get('kind'))
        if not kind or not isinstance(raw,dict):
            continue
        uid = raw.get('id')
        if owner.apple_native:
            handle = owner.apple.handles.get(uid)
            if not handle or handle[0]!=kind:
                continue
            prefix = AppleBriefingAdapter(owner.apple,kind).prefix()
            uid = 'ekb:'+digest([prefix,handle[1],handle[2]])
        if (kind,uid) in aliases:
            raw['finance_link'] = aliases[kind,uid]
    return records
