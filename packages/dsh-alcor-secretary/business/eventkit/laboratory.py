"""Private per-Dev-home EventKit double and bounded, content-free incident traces."""
from collections import OrderedDict, deque
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
from uuid import uuid4
from zoneinfo import available_timezones

READS = {'status','request_access','calendars','events','lookup','lookup_identity',
         'reminder_status','reminder_request_access','reminder_lists','reminders','reminder_lookup'}
WRITES = {'upsert','delete','reminder_upsert','reminder_complete','reminder_delete'}
KINDS = ('calendar', 'reminders')
ZONES = available_timezones() | {'UTC'}
DATE = re.compile(r'\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d))?')


def dev_home():
    home = Path(os.environ.get('DSH_HOME', ''))
    if os.environ.get('ALCOR_DEV') is None and 'dsh-dev' not in [s.lower() for s in home.parts]:
        return None
    if not home.is_absolute() or home.name == '.dsh' or home.is_symlink():
        raise PermissionError('无法确认 Dev 数据目录。')
    return home


def policy():
    home = dev_home()
    if not home:
        return None
    try:
        data = json.loads((home / 'alcor-dev.json').read_text())
        if isinstance(data, dict):
            return data
    except (OSError, ValueError):
        pass
    return {}


def kind_of(op):
    return 'reminders' if op.startswith('reminder') else 'calendar'


def permitted(config, op, args):
    kind = kind_of(op)
    mode = config.get(kind)
    if mode == 'read':
        return op in READS
    if mode != 'scope' or op not in READS | WRITES:
        return False
    key = 'list_id' if kind == 'reminders' else 'calendar_id'
    target = config.get(kind+'Id')
    ids = [args[k] for k in (key, 'lookup_'+key) if k in args] + list(args.get(key+'s', []))
    return bool(target and config.get(kind+'Source') and (op not in WRITES or key in args)
                and all(i == target for i in ids))


def clean(row):
    # Positive field list: never serialize arbitrary user text, IDs, exception
    # messages, account labels, attendees, URLs, paths or opaque sub-objects.
    out = {}
    for key in ('due_on','start_at','end_at','planned_on','completed_at','occurrence_date','last_modified','remind_at'):
        value = row.get(key)
        if isinstance(value, str) and DATE.fullmatch(value):
            datetime.fromisoformat(value.replace('Z','+00:00'))
            out[key] = value
    if re.fullmatch(r'\d\d:\d\d(?::\d\d)?', str(row.get('due_time'))):
        out['due_time'] = row['due_time']
    for key in ('completed','floating','all_day','is_detached','writable'):
        if type(row.get(key)) is bool:
            out[key] = row[key]
    if row.get('timezone') in ZONES:
        out['timezone'] = row['timezone']
    for key in ('priority','alarm_count'):
        if type(row.get(key)) is int and 0 <= row[key] < 1000:
            out[key] = row[key]
    rule = row.get('recurrence') or {}
    frequency = rule.get('frequency','none')
    if frequency not in ('daily','weekly','monthly','yearly','none','unsupported'):
        raise ValueError('不支持的重复规则。')
    safe = {'frequency':frequency}
    for key in ('interval','count','rule_count'):
        if type(rule.get(key)) is int and 0 <= rule[key] <= 100000:
            safe[key] = rule[key]
    for key in ('days','months','month_days','week_numbers','year_days','set_positions'):
        safe[key] = [n for n in rule.get(key, [])[:366] if type(n) is int and abs(n) <= 366]
    if 'weekday_ordinals' in rule:
        safe['weekday_ordinals'] = [dict(day=r['day'], week=r['week']) for r in rule['weekday_ordinals'][:366]
                                    if type(r.get('day')) is int and 0 <= r['day'] <= 6
                                    and type(r.get('week')) is int and abs(r['week']) <= 53]
    until = rule.get('until')
    safe['until'] = until if isinstance(until,str) and DATE.fullmatch(until) else None
    out['recurrence'] = safe
    return out


class Traces:
    def __init__(self):
        self.items = OrderedDict()
        self.lock = threading.Lock()

    def record(self, op, args, response, error=None):
        if op not in WRITES | {'lookup','reminder_lookup','events','reminders'}:
            return
        kind = kind_of(op)
        key = 'reminder' if kind == 'reminders' else 'event'
        rows = (response or {}).get(key+'s') or [(response or {}).get(key) or args.get('expected_snapshot') or args]
        with self.lock:
            for row in rows[-64:]:
                identity = row.get(key+'_id') or args.get(key+'_id')
                if not identity:
                    continue
                handle = (kind, identity)
                token, steps = self.items.pop(handle, (uuid4().hex, deque(maxlen=16)))
                self.items[handle] = token, steps
                if len(self.items) > 64:
                    self.items.popitem(last=False)
                step = dict(op=op, result='error' if response is None else 'ok',
                            linked=bool(row.get('alcor_id') or args.get('alcor_id')), fields=clean(row))
                if response is None:
                    step['failure'] = error or 'unknown'
                if args.get('expected_snapshot'):
                    step['before'] = clean(args['expected_snapshot'])
                if response and response.get('completed_snapshot'):
                    step['completion'] = clean(response['completed_snapshot'])
                if not steps or steps[-1] != step:
                    steps.append(step)

    def clear_mock(self):
        with self.lock:
            for handle in list(self.items):
                if str(handle[1]).startswith('mock-'):
                    del self.items[handle]

    def export(self, token=None, mapping=None):
        with self.lock:
            result = []
            for (kind,identity), (key, steps) in reversed(self.items.items()):
                if not steps:
                    continue
                if token == key:
                    snapshot = dict(version=1, kind=kind, steps=list(steps))
                    if mapping:
                        state = mapping(kind,identity)
                        if state:
                            snapshot['mapping'] = state
                    return snapshot
                last = steps[-1]
                result.append(dict(token=key, kind=kind, op=last['op'], result=last['result'],
                                   date=last['fields'].get('due_on') or last['fields'].get('start_at',''), count=len(steps)))
            if token:
                raise ValueError('记录已过期，请重新选择。')
            return result


def normalized(snapshot):
    if snapshot.get('version') != 1 or snapshot.get('kind') not in KINDS or not 1 <= len(snapshot['steps']) <= 16:
        raise ValueError('诊断快照版本或内容无效。')
    steps = []
    for step in snapshot['steps']:
        if (step['op'] not in WRITES | {'lookup','reminder_lookup','events','reminders'}
                or kind_of(step['op']) != snapshot['kind'] or step['result'] not in ('ok','error')):
            raise ValueError('快照包含不支持的操作。')
        steps.append(dict(op=step['op'], result=step['result'], linked=step.get('linked') is True,
                          **{k:clean(step[k]) for k in ('fields','before','completion') if k in step}))
        if 'fields' not in steps[-1]:
            raise ValueError('快照缺少字段。')
        if step['result'] == 'error':
            failure = step.get('failure')
            steps[-1]['failure'] = failure if failure in ('not_applied','quiesced','unknown') else 'unknown'
    result = dict(version=1, kind=snapshot['kind'], steps=steps)
    mapping = snapshot.get('mapping')
    if mapping and mapping.get('state') in ('active','conflict','missing','other'):
        result['mapping'] = dict(state=mapping['state'],conflict=mapping.get('conflict') is True,
                                 origin='apple' if mapping.get('origin') == 'apple' else 'alcor')
    return result


def fixture(kind, uid, fields):
    reminder = kind == 'reminders'
    row = dict(source_id='mock', external_id=uid, series_key=uid, alcor_id='', url='', title='DEV · 诊断回放',
               timezone='UTC', floating=False, writable=True, alarms=[], last_modified='2026-12-01T00:00:00Z')
    if reminder:
        row.update(list_id='mock-reminders', reminder_id=uid, notes='', priority=0, completed=False,
                   completed_at=None, due_on=None, due_time=None, planned_on=None, remind_at=None, alarm_count=0)
    else:
        row.update(calendar_id='mock-calendar', event_id=uid, description='', location='', all_day=False,
                   attendees=[], is_detached=False, start_at='2026-12-01T09:00:00Z', end_at='2026-12-01T10:00:00Z')
    row.update(fields)
    row.setdefault('occurrence_date', row.get('start_at',''))
    rule = row.setdefault('recurrence',clean({})['recurrence'])
    for k,v in dict(interval=1,count=0,rule_count=int(rule['frequency']!='none')).items():
        rule.setdefault(k,v)
    row['recurrence_rules'] = [rule] if rule['frequency'] != 'none' else []
    return row


def apply_reminder_alarms(row, request):
    """Mirror ReminderBridge's first alarm date and public alarm list on writes."""
    if 'alarms' in request:
        alarms = request['alarms']
        if len(alarms) > 50 or any('location' in alarm for alarm in alarms):
            raise ValueError('位置提醒或超过 50 个提醒，无法写入。')
    elif 'remind_at' in request:
        if any(not alarm.get('absolute') for alarm in row.get('alarms', [])):
            raise ValueError('请在 Apple 中核对相对提醒或位置提醒。')
        alarms = [{'absolute': request['remind_at']}] if request['remind_at'] else []
    else:
        return
    public = [dict(absolute=alarm['absolute'], offset=0) if alarm.get('absolute')
              else dict(offset=alarm['offset']) for alarm in alarms]
    row.update(alarms=sorted(public, key=lambda alarm: json.dumps(alarm, sort_keys=True)),
               alarm_count=len(public), remind_at=public[0].get('absolute') if public else None)


class MockStore:
    def __init__(self, home):
        self.file = home / 'alcor-apple-mock.sqlite3'

    def call(self, op, **args):
        with closing(sqlite3.connect(self.file, isolation_level='IMMEDIATE')) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS items(kind TEXT, id TEXT PRIMARY KEY, body TEXT)')
            db.execute('BEGIN IMMEDIATE')
            def put(kind, uid, row):
                db.execute('INSERT OR REPLACE INTO items VALUES(?,?,?)',(kind,uid,json.dumps(row)))
                return row
            if op == 'reset':
                db.execute('DELETE FROM items')
                return {}
            if op == 'seed':
                for kind, fields in args['samples'].items():
                    uid = 'mock-sample-'+kind
                    put(kind, uid, fixture(kind,uid,fields))
                return {}
            if op == 'replay':
                snapshot = normalized(args['snapshot'])
                kind = snapshot['kind']
                uid = 'mock-replay-'+kind
                row = None
                for step in snapshot['steps']:
                    if row is None or 'before' in step:
                        row = fixture(kind,uid,step.get('before', step['fields']))
                    if step['result'] == 'ok':
                        row = fixture(kind,uid,step['fields'])
                    if step['linked'] or snapshot.get('mapping'):
                        row['alcor_id'] = 'mock-local-'+kind
                    put(kind,uid,row)
                    if step['result'] == 'ok' and step['op'] in ('delete','reminder_delete'):
                        db.execute('DELETE FROM items WHERE id=?',(uid,))
                        row = None
                return snapshot
            if op == 'summary':
                return [dict(kind=k, sample=uid.startswith('mock-sample-'), **clean(json.loads(body)))
                        for k, uid, body in db.execute("SELECT kind, id, body FROM items ORDER BY id LIKE 'mock-sample-%' DESC LIMIT 32")]
            kind = kind_of(op)
            reminder = kind == 'reminders'
            key, group = ('reminder','list') if reminder else ('event','calendar')
            target = 'mock-'+kind
            if op in ('status','reminder_status','request_access','reminder_request_access'):
                return dict(supported=True,authorization='full_access',granted=True,watch_control_version=1,
                            approved_export_version=1,delete_write_version=1,identity_lookup_version=1)
            if op in ('calendars','reminder_lists'):
                source = dict(id='mock',title='Dev 模拟',can_create=False)
                catalog = dict(id=target,title='🧪 Alcor Dev · 模拟',source=source['title'],source_id='mock',
                               color='#34C759' if reminder else '#FF9500',immutable=True,writable=True)
                if not reminder:
                    catalog['subscribed']=False
                return {group+'s':[catalog],'source_ids':['mock'],'sources':[source],
                        'default_id':target,'default_source_id':'mock'}
            if op in ('events','reminders'):
                if args[group+'_ids'] != [target]:
                    raise PermissionError('不能在模拟库中读取真实来源。')
                rows = [json.loads(body) for body, in db.execute('SELECT body FROM items WHERE kind=?',(kind,))]
                if not reminder:
                    instant = lambda s: datetime.fromisoformat(s.replace('Z','+00:00'))
                    rows = [r for r in rows if instant(r['start_at']) < instant(args['end']) and instant(r['end_at']) > instant(args['start'])]
                return {key+'s':rows,'successful_'+group+'_ids':[target],'failed_'+group+'_ids':[]}
            if args.get(group+'_id') != target or args.get('lookup_'+group+'_id',target) != target:
                raise PermissionError('模拟操作只允许测试来源。')
            uid = args.get(key+'_id')
            result = db.execute('SELECT body FROM items WHERE kind=? AND id=?',(kind,uid)).fetchone()
            row = json.loads(result[0]) if result else None
            if op in ('lookup','reminder_lookup'):
                return {key:row}
            if op not in WRITES or (uid and not row) or ('expected_snapshot' in args and args['expected_snapshot'] != row):
                raise ValueError('模拟记录已变化或操作不受支持。')
            if op in ('delete','reminder_delete'):
                db.execute('DELETE FROM items WHERE kind=? AND id=?',(kind,uid))
                return {'deleted':True}
            uid = uid or 'mock-'+uuid4().hex
            row = row or fixture(kind,uid,{})
            for k in ('title','notes','description','location','all_day','due_on','due_time','timezone','completed',
                      'start_at','end_at','priority','planned_on','alcor_id','url','floating'):
                if k in args:
                    row[k] = args[k]
            if op == 'reminder_upsert':
                apply_reminder_alarms(row, args)
            if not reminder and 'alarms' in args:
                row['alarms'] = args['alarms']
            if not reminder and 'start_at' in args:
                row['occurrence_date'] = row['start_at']
            if args.get('set_recurrence') or 'native_recurrence' in args or 'repeat_frequency' in args:
                rule = args.get('native_recurrence') or dict(frequency=args.get('repeat_frequency','none'),
                    interval=args.get('repeat_interval',1), days=args.get('repeat_days',[]), until=args.get('repeat_until'))
                row['recurrence'] = clean({'recurrence':rule})['recurrence']
                row['recurrence'].setdefault('interval',1)
                row['recurrence_rules'] = [] if row['recurrence']['frequency']=='none' else [row['recurrence']]
            row['last_modified'] = datetime.now(timezone.utc).isoformat()
            if op == 'reminder_complete':
                row['completed'] = args.get('completed', True)
                row['completed_at'] = row['last_modified'] if row['completed'] else None
                completed = dict(row)
                rule = row['recurrence']
                if row['completed'] and row.get('due_on') and rule['frequency'] in ('weekly','daily'):
                    period = 7 if rule['frequency']=='weekly' else 1
                    day = date.fromisoformat(row['due_on']) + timedelta(days=period*rule['interval'])
                    if rule.get('count') != 1 and (not rule.get('until') or day.isoformat() <= rule['until'][:10]):
                        row.update(completed=False,completed_at=None,due_on=day.isoformat())
                        if rule.get('count'):
                            row['recurrence'] = dict(rule,count=rule['count']-1)
                            row['recurrence_rules'] = [row['recurrence']]
                return {key:put(kind,uid,row),'completed_snapshot':completed}
            return {key:put(kind,uid,row)}


def exercise(bridge, action, snapshot=None, samples=None, kind=None, target=None):
    config = policy()
    if config is None:
        raise PermissionError('仅限开发环境。')
    if action in ('targets','bind') and kind in KINDS and config.get(kind) == 'read':
        catalog = bridge.call('calendars' if kind == 'calendar' else 'reminder_lists')
        if action == 'targets' or target is not None:
            options = [dict(id=r['id'], source=r['source_id'], title=r['title'], account=r.get('source',''))
                       for r in catalog['calendars' if kind == 'calendar' else 'lists']
                       if r.get('dev_selectable') and r.get('source_id') and r.get('id') and r.get('title')]
            if action == 'targets':
                return options
            if options.count(target) != 1:
                raise ValueError('来源已变化，请重新选择。')
            return target
        matches = [r for r in catalog['calendars' if kind == 'calendar' else 'lists'] if r['title'] == '🧪 Alcor Dev']
        if len(matches) != 1:
            raise ValueError('需要且只能有一个名为 🧪 Alcor Dev 的测试来源。')
        return dict(id=matches[0]['id'], source=matches[0]['source_id'])
    if action == 'inspect' and kind in KINDS and config.get(kind,'mock') == 'mock':
        if kind == 'reminders':
            return len(bridge.call('reminders',list_ids=['mock-reminders'])['reminders'])
        return len(bridge.call('events',calendar_ids=['mock-calendar'],start='1900-01-01T00:00:00Z',end='2200-01-01T00:00:00Z')['events'])
    if action not in ('seed','reset','summary','replay','complete'):
        raise ValueError('不支持的测试操作。')
    if action != 'summary' and any(config.get(k,'mock') != 'mock' for k in KINDS):
        raise PermissionError('请先将两个 Apple 服务切回模拟模式。')
    if action == 'complete':
        where = dict(list_id='mock-reminders', reminder_id='mock-sample-reminders')
        current = bridge.call('reminder_lookup', **where)['reminder']
        if not current:
            raise ValueError('请先生成每周提醒。')
        result = bridge.call('reminder_complete', **where, expected_snapshot=current, completed=True)
        return {'next':result['reminder']['due_on']}
    if action == 'reset':
        bridge.traces.clear_mock()
    return bridge.mock.call(action, snapshot=snapshot, samples=samples)
