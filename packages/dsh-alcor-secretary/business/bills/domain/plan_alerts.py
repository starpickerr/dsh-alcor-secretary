"""Deterministic, read-only evidence for billing plans; never author transactions."""
import hashlib
import json
from collections import defaultdict
from datetime import date, timedelta
from unicodedata import normalize

from .plan_periods import day, shift, subscription_summary


def key(*values):
    return hashlib.sha256(json.dumps(values,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def merchant(name):
    return ' '.join(normalize('NFKC',name).casefold().split())


def merchant_key(row):
    return row['currency'],merchant(row['counterparty'] or row['name'])


def cadence(dates):
    gaps = [(right-left).days for left,right in zip(dates,dates[1:])]
    if min(gaps)<5:
        return None
    for period,months in [('monthly',1),('quarterly',3),('yearly',12)]:
        if all(abs((stamp-shift(dates[0],index*months)).days)<=2 for index,stamp in enumerate(dates)):
            return period,None
    if all(abs(n-7)<=1 for n in gaps):
        return 'weekly',None
    if len(set(gaps))==1 and gaps[0]<=3660:
        return 'custom',gaps[0]
    return None


def candidates(payments, subscriptions, today):
    known = {(s['currency'],merchant(s['merchant'])) for s in subscriptions}
    result = []
    for (currency,shop),rows in payments.items():
        if (currency,shop) in known or len(rows)<3:
            continue
        evidence = rows[-3:]
        amounts = [row['amount_minor'] for row in evidence]
        if min(amounts)<=0 or max(amounts)*100>min(amounts)*120:
            continue
        detected = cadence([row['day'] for row in evidence])
        if not detected:
            continue
        period,days=detected
        last=evidence[-1]
        result.append(subscription_summary(dict(id=key('candidate',currency,shop,period,days),
            entry_ids=[r['id'] for r in evidence],name=last['name'],merchant=last.get('counterparty') or last['name'],
            currency=currency,amount_minor=str(amounts[-1]),period=period,interval_days=days,
            start=evidence[0]['day'].isoformat(),status='active',reminder_days=3),today))
    return result


def alerts(rows, payments, parts, budgets, subscriptions, imported, today, large_minor):
    from .finance import currency_digits
    result={}
    def add(kind,title,reason,currency,amount,entries,stamp,target=None,scope=None,event=None):
        topic = key(kind,currency,scope or target)
        identity = key(topic,event if event is not None else entries)
        result[identity]=dict(id=identity,kind=kind,title=title,reason=reason,currency=currency,
            amount_minor=str(amount),entry_ids=entries,date=stamp.isoformat(),target_id=target,_topic=topic)

    seen={}
    months=defaultdict(dict)
    for row in rows:
        amount,unit,uid,stamp = row['amount_minor'],row['currency'],row['id'],row['day']
        if row['kind']=='refund' and row['status']=='pending' and (today-stamp).days>=7:
            add('pending_refund','退款待到账','退款已满 7 日仍未入账，请核对渠道记录。',unit,amount,[uid],stamp,uid)
        if row['status']!='posted':
            continue
        if uid in imported:
            months[(imported[uid],unit,row.get('account_id'))][stamp.replace(day=1)]=uid
        if row['kind']=='advance' and (today-stamp).days>=30:
            left=amount-int(row.get('settled_minor',0))
            if left>0:
                add('reimbursement','长期未报销','垫付已满 30 天，仍有未收回金额。',unit,left,[uid],stamp,uid)
        if row['kind']!='expense' or amount<=0:
            continue
        limit = large_minor or 1000*10**currency_digits(unit)
        shop=merchant_key(row)[1]
        if amount>=limit:
            add('large','大额支出','单笔支出达到大额阈值。',unit,amount,[uid],stamp,uid,shop)
        token=unit,shop,amount
        previous=seen.get(token)
        if previous and (row['stamp']-previous['stamp']).total_seconds()<=120:
            add('duplicate','疑似重复扣费','两分钟内同商家、同币种、同金额。',unit,amount,[previous['id'],uid],stamp,uid,shop)
        seen[token]=row

    for group,history in months.items():
        dates=sorted(history)
        for left,right in zip(dates,dates[1:]):
            if shift(left,1)<right:
                add('import_gap','导入月份可能缺失',f'{left:%Y-%m} 与 {right:%Y-%m} 之间未见同渠道导入流水，请核对。',
                    group[1],0,[history[left],history[right]],shift(left,1),scope=group)

    current = today.replace(day=1)
    previous = shift(current,-1)
    for unit,items in parts.items():
        categories = defaultdict(lambda:[0,0,[]])
        for stamp,uid,cat,_,_,amount in items:
            if stamp>=previous and cat and amount>0:
                bucket=categories[cat]
                bucket[int(stamp>=current)] += amount
                bucket[2].append(uid)
        for cat,(before,now,entries) in categories.items():
            if before>0 and now>=2*before:
                add('category_spike','分类支出激增',cat+' 本月累计支出已达到上月全月的两倍。',unit,now,list(dict.fromkeys(entries)),today,
                    scope=cat,event=current.isoformat())

    for plan in budgets:
        used,limit=int(plan['used_minor']),int(plan['available_minor'])
        reached=[t for t in plan['thresholds'] if used*100>=t*limit]
        if reached or used>limit:
            step='over' if used>limit else max(reached)
            msg='已超出本期额度' if used>limit else f'已使用至少 {step}%'
            add('budget','预算提醒',plan['name']+'：'+msg,plan['currency'],used,plan['entry_ids'],today,
                plan['id'],event=[plan['period_start'],step])

    for plan in subscriptions:
        unit,uid=plan['currency'],plan['id']
        due=date.fromisoformat(plan['next_due']) if plan['next_due'] else None
        charges=payments.get((unit,merchant(plan['merchant'])),())
        if due and due<=today+timedelta(days=plan['reminder_days']) and not any(r['day']==due for r in charges):
            trial=plan.get('trial_end')==due.isoformat()
            add('trial_end' if trial else 'renewal','试用即将结束' if trial else '预计续费',
                plan['name']+'：仅为日期预测，不代表已扣款。',unit,plan['amount_minor'],[],due,uid,event=due.isoformat())
        start=day(plan['start'])
        cancelled=day(plan['cancelled_on']) if plan['status']=='cancelled' else None
        for charge in charges:
            if charge['day']<start:
                continue
            evidence=[charge['id']]
            if cancelled and charge['day']>=cancelled:
                add('cancelled_charge','取消后疑似扣费',plan['name']+' 取消后同商家仍有支出。',unit,
                    charge['amount_minor'],evidence,charge['day'],uid)
            elif charge['amount_minor']<int(plan['amount_minor']):
                add('price_decrease','订阅可能降价',plan['name']+' 同商家支出低于约定金额。',unit,
                    charge['amount_minor'],evidence,charge['day'],uid)
            elif charge['amount_minor']>int(plan['amount_minor']):
                add('price_increase','订阅可能涨价',plan['name']+' 同商家支出高于约定金额。',unit,
                    charge['amount_minor'],evidence,charge['day'],uid)
    return sorted(result.values(),key=lambda a:(a['date'],a['id']),reverse=True)
