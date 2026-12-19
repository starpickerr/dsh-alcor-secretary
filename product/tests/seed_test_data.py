"""Generate reproducible Alcor test data without reading or writing a Profile."""

import argparse
from datetime import date, timedelta
import json
import re


DOMAINS = ('tasks', 'calendar', 'bills', 'knowledge')


def actions(tag, count, domains=DOMAINS):
    """Yield organizer requests in dependency order; folders precede their notes."""
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,40}', tag):
        raise ValueError('tag must contain 1–40 ASCII letters, digits, hyphens or underscores')
    if not 1 <= count <= 1000:
        raise ValueError('count per domain must be between 1 and 1000')

    collection = f'合成资料-{tag}'
    if 'knowledge' in domains:
        yield dict(domain='knowledge', method='create_folder', arguments={'name': collection})
    for i in range(count):
        key = f'{tag}-{i}'
        day = date(2026, 12, 1) + timedelta(days=i)
        records = {
            'tasks': ('create_todo', dict(payload={'title': f'合成事务 {key}'})),
            'calendar': ('create_event', dict(title=f'合成日程 {key}',
                         start_at=f'{day}T09:00:00Z', end_at=f'{day}T10:00:00Z')),
            'bills': ('create_ledger', dict(id=f'fixture-{key}', name=f'合成账单 {key}',
                      amount_minor=500 + i, currency='USD' if i % 2 else 'CNY',
                      entry_type='expense', occurred_at=f'{day}T12:00:00Z')),
            'knowledge': ('create_note', dict(title=f'合成资料 {key}', text=f'# {key}\n', collection=collection)),
        }
        for domain in domains:
            method, arguments = records[domain]
            yield dict(domain=domain, method=method, arguments=arguments)


def dev_samples():
    task, event = actions('Dev', 1, ('tasks','calendar'))
    return {'reminders':dict(**task['arguments']['payload'], due_on='2026-12-01', due_time='09:00',
                             recurrence=dict(frequency='weekly', interval=1, days=[1])),
            'calendar':event['arguments']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', required=True, help='distinct label for each test device or batch')
    parser.add_argument('--count', type=int, default=6, help='records per domain (default: 6)')
    options = parser.parse_args()
    try:
        requests = list(actions(options.tag, options.count))
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(requests, indent=2))


def daily_editions(day):
    """Two revisions for an empty mock-mail Dev profile. Never open a store here."""
    day = date.fromisoformat(day).isoformat()
    for updated in (False, True):
        start = '14:30' if updated else '15:30'
        stamp = f'{day}T{"09:00" if updated else "08:00"}:00+08:00'
        meeting = f'项目评审定在 {start}，请在会前检查演示稿和数据来源。'
        lead = '评审提前一小时，午休前需要确认两张图表。' if updated else '下午有项目评审，上午先核对演示稿。'
        notices = [('评审时间与会议室',meeting), ('演示稿校对','核对第 3 页和第 8 页的来源标注。')]
        if updated:
            notices.append(('资料归档','明早交付修订版，请保留本次评审记录。'))
        items = [dict(source='email',account_id='dev-local',source_id=f'dev-edition-{day}-{i}',
                      occurred_at=stamp if i != 1 else f'{day}T08:00:00+08:00',section='action',score=95-i*10,sender='DEV · 项目组',title=title,
                      snippet=snippet,payload={'_briefing_reason':'含明确的时间或交付要求。','body':snippet})
                 for i,(title,snippet) in enumerate(notices)]
        body = (lead+'\n\n## 今日重点\n\n**11:30 前**，核对第 3 页和第 8 页的来源标注。'
                '\n\n## 今日安排\n\n'+meeting+'\n\n> **AI 建议**：会前留出 20 分钟试播。')
        if updated:
            body += '\n\n## 重要变化\n\n评审从 15:30 调整到 14:30，地点不变。\n\n## 明日预告\n\n明早交付修订版。'
        yield dict(title='DEV 示例 · '+('评审提前，先核对两张图表' if updated else '下午评审，演示稿待校对'),
                   run_at=stamp,body=body+'\n\n## 其他动态\n\n共享资料已归档。',items=items,
                   mail=[dict(row,id=row['source_id'],category='selected',filter_reason='含明确的时间或交付要求。') for row in items],
                   fetched_count=len(items),kept_count=len(items),source_windows={'email:dev-local':dict(
                       source='email',account_id='dev-local',start=f'{day}T00:00:00+08:00',end=stamp,name='DEV · 模拟邮箱')})


def seed_finance(invoke, tag='FinanceDev', as_of='2026-12-13'):
    """Populate only the isolated bills owner provided by the caller.

    This module has no profile discovery, filesystem access, connector calls or
    scheduler. Every action is a normal owner invocation with a stable request
    ID, so a replay cannot duplicate a transaction or reset an edited sample.
    """
    from uuid import uuid5, NAMESPACE_URL
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,40}', tag):
        raise ValueError('invalid finance fixture tag')
    today = date.fromisoformat(as_of)
    start = today.replace(day=1)
    prefix = f'fixture-{tag}-{today}'
    calls = 0

    def write(method, key, **args):
        return invoke('bills', method, args, str(uuid5(NAMESPACE_URL, f'{prefix}:{method}:{key}')))

    def account(label, kind, opening):
        return write('create_account', kind, name=f'DEV · {label} {tag}',kind=kind,
                     opening_minor=opening, complete=False)['id']

    bank = account('银行卡','bank',360000)
    wallet = account('零钱','wechat',68000)
    card = account('信用卡','credit',-27000)

    def entry(key, day, name, category, amount, kind='expense', hour='12:30', **args):
        nonlocal calls
        calls += 1
        args.setdefault('account_id',wallet)
        args.setdefault('channel','微信支付')
        args.setdefault('counterparty',name)
        args.setdefault('tags',['DEV'])
        return write('create_ledger',key,id=prefix+'-'+key,name=name,note=f'DEV · {tag} 合成样例',
                     category=category,amount_minor=amount,kind=kind,occurred_at=f'{day}T{hour}:00+08:00',**args)

    # Twenty-four distinct months; vary dates and amounts without a random seed.
    for index in range(24):
        year, month = divmod(start.year*12+start.month-1-23+index,12)
        first = date(year,month+1,1)
        def add(offset, *values, **fields):
            stamp = first + timedelta(days=offset)
            if stamp <= today:
                return entry(f'm{index}-{offset}',stamp,*values,**fields)
        add(0,'实习津贴','工作/工资',435000+index*4000,'income',account_id=bank,channel='银行卡')
        add(1,'房租','居住/房租',135000 if index<12 else 148000,fixed=True,account_id=bank,channel='银行卡')
        add(2,'钱包补充','其他',78000,'transfer',account_id=bank,to_account_id=wallet,channel='银行卡')
        add(3,'共享单车','交通/公交',250+index*15)
        add(4,'音乐会员','订阅/音乐',1800,fixed=True,account_id=card,channel='支付宝')
        add(5,'打印与装订','学习/文具',980+index*63,project='实验室',tags=['DEV','科研'])
        add(6,'午餐','餐饮/食堂',1350+index*30,counterparty='南区食堂')
        add(8,'文献云盘','订阅/云存储',2800 if index<23 else 3800,fixed=True)
        add(9,'水果','餐饮/水果',2500+index*127,channel='支付宝')
        add(10,'晚间打车','交通/打车',4580+index*80)
        add(12,'咖啡','餐饮/饮品',1980,counterparty='街角咖啡')
        add(15,'项目算力','科研/服务器',8000+index*991,project='实验室',tags=['DEV','科研'],exclude_budget=True)
        add(19,'图书','学习/教材',6500+index*227)
        add(23,'朋友聚餐','餐饮/聚餐',13200+index*467)
        add(25,'月末信用卡还款','其他',1800,'credit_repayment',account_id=bank,to_account_id=card,channel='银行卡')

    purchase = entry('purchase',start-timedelta(days=2),'无线鼠标','购物/数码',15900)
    for i,amount in enumerate((3000,2000)):
        entry(f'partial{i}',min(today,start+timedelta(days=i)),'鼠标部分退款','购物/数码',amount,
              'refund',original_id=purchase['id'])
    january = date(today.year,1,1)
    original = entry('previous-year',january-timedelta(days=1),'退订车票','交通/高铁',21500)
    entry('cross-year',january,'车票全额退款','交通/高铁',21500,'refund',original_id=original['id'])
    entry('pending',today-timedelta(days=8),'退款等待入账','其他',5800,'refund',status='pending')
    split = entry('split',today,'超市购物','购物/日用品',15000,splits=[
        dict(category='餐饮/水果',amount_minor=8000),dict(category='购物/日用品',amount_minor=5000),
        dict(category='学习/文具',amount_minor=2000,project='实验室')])
    entry('large',today,'实验室显示器','购物/数码',189900,project='实验室',account_id=bank,channel='银行卡')
    for i in (0,1):
        entry(f'duplicate{i}',today,'候车咖啡','餐饮/饮品',2580,hour=f'14:0{i}',counterparty='站台咖啡')
    entry('foreign',today,'日文图书','学习/教材',3200,currency='JPY',account_id=None,channel='其他')
    entry('cancelled-charge',today,'视频会员','订阅/视频',2500)
    for kind,name,principal,paid in [('advance','材料垫付',60000,20000),('borrow','临时周转',100000,50000),
                                     ('lend','出差借款',85000,30000)]:
        row = entry(kind,today-timedelta(days=36),name,'其他',principal,kind,account_id=bank,
                    channel='银行卡',project='实验室',tags=['DEV','项目'])
        saved = write('save_obligation',kind,id=row['id'],expectedRevision=row['revision'],
                      patch=dict(due_on=str(today+timedelta(days=-1 if kind=='advance' else 4)),
                                 proof_refs=['DEV:receipt:'+kind]))
        write('settle_obligation',kind,id=row['id'],amount_minor=paid,account_id=bank,
              occurred_at=f'{today}T10:00:00+08:00',expectedRevision=saved['revision'])
        calls += 1
    for label, amount, fields in [
        ('生活费',300000,dict(exclude_categories=['科研'])),
        ('餐饮',52000,dict(category='餐饮')),
        ('项目支出',280000,dict(project='实验室',period='yearly',start=str(january))),
    ]:
        write('save_budget',label,payload=dict({'name':'DEV · '+label,'amount_minor':amount,'start':str(start)},**fields))
    for label,amount,fields in [
        ('文献云盘',2800,dict(start=str(start-timedelta(days=23)))),
        ('视频会员',2500,dict(status='cancelled',cancelled_on=str(today-timedelta(days=2)))),
        ('智能笔记',6800,dict(start=str(today+timedelta(days=2)))),
    ]:
        write('save_subscription',label,payload=dict({'name':'DEV · '+label,'merchant':label,
              'amount_minor':amount,'start':str(today-timedelta(days=90))},**fields))
    return dict(tag=tag,entries=calls,months=24,advance=prefix+'-advance',
                split=split['id'],purchase=purchase['id'],bank=bank)


if __name__ == '__main__':
    main()
