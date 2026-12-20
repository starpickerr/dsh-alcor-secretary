"""EventKit ↔ organizer adapter. No SQLite, permissions, dispatch or retries."""
from datetime import date, datetime
from zoneinfo import ZoneInfo


def instant(value):
    stamp = datetime.fromisoformat(value.replace('Z','+00:00'))
    if not stamp.tzinfo:
        raise ValueError('请提供带时区的时间。')
    return stamp


def to_organizer(domain, row, uid, group, writable):
    from business.eventkit.timezones import normalize_timezone
    zone = normalize_timezone(row['timezone'])
    rule = row['recurrence']
    can_write = bool(writable and row['writable'])
    out = dict(id=uid, category_id=group, title=row['title'] or '未命名', url=row.get('url',''),
               alarms=row.get('alarms',[]), floating=row['floating'], timezone=zone,
               repeat_timezone=zone, native_recurrence=rule, repeat_frequency=rule['frequency'],
               repeat_days=rule.get('days',[]), repeat_interval=rule.get('interval',1),
               repeat_until=recurrence_end(rule.get('until'),zone), updated_at=row.get('last_modified',''),
               apple=dict(direct=True,can_modify=can_write,can_delete=can_write))
    if domain == 'tasks':
        priority = row.get('priority',0)
        out.update(source_type='apple_reminder', native_managed=True, status='completed' if row['completed'] else 'todo',
                   priority=0 if not priority else 3 if priority<=4 else 2 if priority<=6 else 1,
                   **{k:row.get(k) for k in ('due_on','due_time','planned_on','completed_at','notes','remind_at')})
    else:
        out.update(source_type='apple_calendar', attendees=row.get('attendees',[]), **{k:row[k] for k in ('start_at','end_at','all_day','description','location')})
    return out

def to_eventkit(domain, old, patch):
    task = domain=='tasks'
    keys = ['title','url','alarms','floating']
    keys += ['notes','due_on','due_time','timezone','planned_on','remind_at'] if task else [
        'description','location','start_at','end_at','all_day']
    fields = {k:patch.get(k,(old or {}).get(k)) for k in keys if k in patch or k in (old or {})}
    if not isinstance(fields.get('title'),str) or not fields['title'].strip():
        raise ValueError('标题不能为空。')
    if old:
        # Never overwrite fields the editor did not change (e.g. location alarms, legacy URLs).
        for k in ('alarms','url','remind_at'):
            if fields.get(k)==old.get(k):
                fields.pop(k,None)
    zone = patch.get('repeat_timezone') or fields.get('timezone') or (old or {}).get('timezone') or 'UTC'
    ZoneInfo(zone)
    fields['timezone'] = zone
    if task:
        if ('completed' in patch or 'completed_at' in patch or patch.get('status','todo')!='todo'
                or 'status' in patch and old and old.get('completed')):
            raise ValueError('请使用提醒事项的完成或重新打开操作。')
        if patch.get('flagged') or patch.get('checklist') or patch.get('reminder_delivery'):
            raise ValueError('该提醒字段暂不支持写入 Apple。')
        if 'alarms' in fields and 'remind_at' in fields:
            raise ValueError('请只选择一种提醒方式。')
        if fields.get('due_on'):
            date.fromisoformat(fields['due_on'])
        if fields.get('due_time'):
            if not fields.get('due_on'):
                raise ValueError('截止时间需要日期。')
            datetime.strptime(fields['due_time'],'%H:%M')
        if 'priority' in patch:
            original = (old or {}).get('priority',0)
            mapped = 0 if not original else 3 if original<=4 else 2 if original<=6 else 1
            if patch['priority']!=mapped:
                fields['priority'] = {0:0,1:9,2:5,3:1}[patch['priority']]
        if not isinstance(patch.get('tags',[]), list) or not all(isinstance(t,str) for t in patch.get('tags',[])):
            raise ValueError('标签格式无效。')
    elif instant(fields['start_at'])>=instant(fields['end_at']):
        raise ValueError('结束时间必须晚于开始时间。')
    rule = (old or {}).get('recurrence',{})
    repeat = dict(repeat_frequency=rule.get('frequency','none'),repeat_interval=rule.get('interval',1),
                  repeat_days=rule.get('days',[]),repeat_until=recurrence_end(rule.get('until'),zone))
    desired = {k:patch.get(k,v) for k,v in repeat.items()}
    if not old or desired!=repeat:
        if old and (rule.get('count') or rule.get('rule_count',0)>1 or rule.get('frequency')=='unsupported'
                    or any(rule.get(k) for k in ('month_days','months','week_numbers','year_days','set_positions'))
                    or any(day.get('week') for day in rule.get('weekday_ordinals',[]))):
            raise ValueError('复杂重复规则请在 Apple 中修改。')
        if desired['repeat_frequency'] not in ('none','daily','weekly','monthly','yearly') or not 1<=desired['repeat_interval']<=99:
            raise ValueError('不支持的重复规则。')
        if task and desired['repeat_frequency']!='none' and not fields.get('due_on'):
            raise ValueError('重复提醒需要截止日期。')
        if desired['repeat_until']:
            date.fromisoformat(desired['repeat_until'])
        fields.update(desired,set_recurrence=True)
    if not task:
        if patch.get('edit_scope','this') not in ('this','future'):
            raise ValueError('请选择修改范围。')
        fields['series'] = patch.get('edit_scope')=='future'
    return fields


def recurrence_end(value, zone):
    if not value or len(value)==10:
        return value or None
    return instant(value).astimezone(ZoneInfo(zone)).date().isoformat()


def _alarms(rows):
    # EventKit sorts alarms and supplies a zero relative offset for absolute dates.
    from collections import Counter
    return Counter(('absolute',instant(row['absolute'])) if row.get('absolute') else
                   ('relative',row['offset']) for row in rows)


def confirmed(domain, payload, fresh):
    """Only a scoped reread, not the provider's save result, confirms the write."""
    if any(fresh.get(k)!=payload[k] for k in (
            'title','notes','location','description','due_on','due_time','all_day','url','priority','planned_on'
    ) if k in payload):
        return False
    if domain=='calendar' and any(instant(fresh[k])!=instant(payload[k]) for k in ('start_at','end_at')):
        return False
    # Undated reminders have no EventKit components to hold a clock or time zone.
    clock = domain=='calendar' or payload.get('due_on')
    if clock and 'floating' in payload and fresh['floating'] is not payload['floating']:
        return False
    if clock and not fresh['floating']:
        aliases = {'UTC','GMT','Etc/UTC','Etc/GMT'}
        if fresh['timezone']!=payload['timezone'] and not {fresh['timezone'],payload['timezone']}<=aliases:
            return False
    if 'alarms' in payload and _alarms(payload['alarms'])!=_alarms(fresh['alarms']):
        return False
    if domain == 'tasks':
        alarms = fresh.get('alarms', [])
        if fresh.get('alarm_count', len(alarms)) != len(alarms):
            return False
        if 'remind_at' in payload:
            wanted, actual = payload['remind_at'], fresh.get('remind_at')
            if bool(wanted) != bool(actual) or wanted and instant(wanted) != instant(actual):
                return False
            expected = [{'absolute': wanted}] if wanted else []
            if _alarms(alarms) != _alarms(expected):
                return False
        elif 'alarms' not in payload and 'expected_snapshot' in payload:
            # A title or notes edit must not silently discard native alarms.
            if payload['expected_snapshot'].get('alarms', []) != alarms:
                return False
    if payload.get('set_recurrence'):
        rule = fresh['recurrence']
        if rule['frequency']!=payload['repeat_frequency']:
            return False
        if rule['frequency']!='none':
            if rule['interval']!=payload['repeat_interval'] or recurrence_end(rule.get('until'),payload['timezone'])!=payload['repeat_until']:
                return False
            if rule['frequency']=='weekly' and sorted(rule['days'])!=sorted(payload['repeat_days']):
                return False
    return True
