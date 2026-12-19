"""Calendar-anchored planning. Every public money field uses a decimal minor-unit string."""
from calendar import monthrange
from collections import defaultdict
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def day(value):
    if not isinstance(value, str) or len(value) != 10:
        raise ValueError('日期应为 YYYY-MM-DD。')
    parsed = date.fromisoformat(value)
    if parsed.isoformat()!=value or not 1900 <= parsed.year <= 9988:
        raise ValueError('日期超出可规划范围。')
    return parsed


def clock(as_of, timezone):
    if timezone is None or timezone=='':
        return (day(as_of) if as_of is not None else date.today()),None
    try:
        zone = ZoneInfo(timezone)
    except (ValueError, TypeError, ZoneInfoNotFoundError) as error:
        raise ValueError('时区不可用。') from error
    return (day(as_of) if as_of is not None else datetime.now(zone).date()), zone


def local_time(row, zone):
    stamp = datetime.fromisoformat(row['occurred_at'].replace('Z','+00:00'))
    return stamp.astimezone(zone) if stamp.tzinfo or zone is None else stamp.replace(tzinfo=zone)


def nearest(value, divisor):
    return (2*value+divisor)//(2*divisor)


def shift(anchor, months):
    year, month = divmod(anchor.year*12+anchor.month-1+months,12)
    return date(year,month+1,min(anchor.day,monthrange(year,month+1)[1]))


def cycle(plan, anchor, when):
    """Return the index and inclusive start. Always recompute from the original anchor."""
    if when <= anchor:
        return 0,anchor
    span = {'monthly':1,'quarterly':3,'yearly':12}.get(plan['period'])
    if span:
        n = ((when.year-anchor.year)*12+when.month-anchor.month)//span
        if shift(anchor,n*span)>when:
            n -= 1
        return n,shift(anchor,n*span)
    length = 7 if plan['period']=='weekly' else plan['interval_days']
    n = (when-anchor).days//length
    return n,anchor+timedelta(days=length*n)


def boundary(plan, anchor, n):
    span = {'monthly':1,'quarterly':3,'yearly':12}.get(plan['period'])
    if span:
        return shift(anchor,span*n)
    return anchor+timedelta(days=n*(7 if plan['period']=='weekly' else plan['interval_days']))


def in_category(category, parent):
    return category==parent or category.startswith(parent+'/')


def budget_summary(plan, parts, today):
    return budget_breakdown(plan, parts, today)[0]


def budget_breakdown(plan, parts, today):
    """Return summary plus exact per-category transaction allocations."""
    anchor = day(plan['start'])
    n,start = cycle(plan,anchor,today)
    end = boundary(plan,anchor,n+1)-timedelta(days=1)
    allowance = int(plan['amount_minor'])
    spent, causes = defaultdict(int),defaultdict(dict)
    ids = {}
    for stamp, uid, category, project, amount, _ in parts:
        if stamp<anchor or stamp>today or amount<=0 or (stamp<start and not plan['rollover']):
            continue
        if plan['category'] and not in_category(category,plan['category']):
            continue
        if plan['project'] and project!=plan['project']:
            continue
        if project in plan['exclude_projects'] or any(in_category(category,p) for p in plan['exclude_categories']):
            continue
        index = n if stamp>=start else cycle(plan,anchor,stamp)[0]
        spent[index] += amount
        if index==n:
            bucket = causes[category or '未分类']
            bucket[uid] = bucket.get(uid,0)+amount
            ids[uid] = None
    # Carry positive balances only; skipping empty cycles is constant-time.
    carry = prev = 0
    if plan['rollover']:
        for index in sorted(i for i in spent if i<n):
            carry = max(0,carry+(index-prev+1)*allowance-spent[index])
            prev = index+1
        carry += (n-prev)*allowance
    available = allowance+carry
    used = spent[n]
    left = available-used
    days = (end-start).days+1
    elapsed = max(0,(today-start).days+1)
    days_left = min(days,(end-today).days+1)
    reasons = [dict(category=cat,amount_minor=str(sum(group.values())),entry_ids=list(group))
               for cat,group in causes.items()]
    reasons.sort(key=lambda r:(-int(r['amount_minor']),r['category']))
    return dict(plan,as_of=today.isoformat(),period_start=start.isoformat(),end=end.isoformat(),days_left=days_left,
                used_minor=str(used),remaining_minor=str(left),over_minor=str(max(0,-left)),carried_minor=str(carry),
                available_minor=str(available),daily_minor=str(max(0,left)//days_left),
                forecast_is_estimate=True,forecast_minor=str(nearest(used*days,max(1,elapsed))),ratio_bp=nearest(used*10000,available),
                entry_ids=list(ids),reasons=reasons),causes


def subscription_summary(plan, today):
    active = plan['status'] in ('active','trial') and not plan.get('archived')
    anchor = day(plan.get('trial_end') or plan['start'])
    n,due = cycle(plan,anchor,today)
    if due<today:
        due=boundary(plan,anchor,n+1)
    # Cost is annualized, not a cash-flow claim. Daily intervals use the actual
    # length of this calendar year; weekly, monthly, quarterly and yearly use
    # the standard 52/12/4/1 billing cycles for price comparison.
    multiplier = {'weekly':52,'monthly':12,'quarterly':4,'yearly':1}.get(plan['period'])
    amount = int(plan['amount_minor']) if active else 0
    if multiplier:
        total,divisor = amount*multiplier,1
    else:
        total = amount*(date(today.year,12,31).timetuple().tm_yday)
        divisor = plan['interval_days']
    return dict(plan,estimated=True,next_due=due.isoformat() if active else None,
                monthly_minor=str(nearest(total,divisor*12)),yearly_minor=str(nearest(total,divisor)))
