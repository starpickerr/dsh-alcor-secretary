"""Replicate bill facts, not device-local scheduler IDs, receipts or derived statements."""
import json
import re
from contextlib import contextmanager
from uuid import uuid4

from business.bills.domain.finance import EXTRA, direction, normalize, unpack
from business.bills.domain.service import _now_iso, parse_occurred_at

_COMMON = ('amount_minor', 'currency', 'category', 'name', 'note')
_LEDGER = ('entry_type', 'txn_type', 'counterparty', 'occurred_at', 'status', 'account_id', 'planned_payment_id')
_PLAN = ('due_at', 'status', 'recurrence_type', 'recurrence_rule', 'reminder_days', 'completed_at')
_HEX = re.compile('[a-f0-9]{64}')
_PERIOD = re.compile(r'([0-9]{4,})-(0[0-9]|1[0-2]):(.+)', re.DOTALL)
_PERIOD_KEY = "printf('%04d-%02d:%s',year,coalesce(month,0),currency)"



@contextmanager
def _snapshot(business, write=False):
    with business.bills.store.transaction() as db:
        db.execute('ATTACH DATABASE ? AS owner', (str(business.root / 'projection.sqlite3'),))
        db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        yield db


def _project(row, fields):
    result = {name: row[name] for name in _COMMON + fields}
    result['amount_minor'] = str(result['amount_minor'])  # The JS gateway cannot represent all SQLite integers.
    if fields == _PLAN:
        result['reminder_days'] = json.loads(result['reminder_days'])
    else:
        result['archived'] = bool(row['archived'])
    return result


def _portable_extension(row):
    if row['kind'] is None:
        return None
    decoded = unpack(row)
    meta = {key:decoded[key] for key in EXTRA}
    if not row['requires_v2'] and meta['kind']==row['entry_type'] and not any(meta[k] for k in EXTRA if k!='kind'):
        return None
    if meta['original_id']:
        meta['original_id'] = ('import:'+row['original_key'] if row['original_key'] else 'ledger:'+meta['original_id'])
    # Preserve int64 and arbitrarily large converted minor units through JSON/JS.
    for split in meta['splits']:
        split['amount_minor']=str(split['amount_minor'])
    if meta['fx']:
        meta['fx']['converted_minor']=str(meta['fx']['converted_minor'])
    return meta


def _receive_extension(value):
    meta = value['finance_v2']
    if not isinstance(meta,dict) or set(meta)!=set(EXTRA):
        raise ValueError('Invalid ledger extension')
    try:
        fields=dict(meta,splits=[dict(part,amount_minor=int(part['amount_minor'])) for part in meta['splits']])
        original = meta.get('original_id')
        if original is not None and (not isinstance(original,str) or not re.fullmatch(r'ledger:.+|import:[0-9a-f]{64}',original)):
            raise ValueError()
        row = dict(amount_minor=int(value['amount_minor']),currency=value['currency'],entry_type=value['entry_type'])
        normalize(row,dict(**fields,entry_type=value['entry_type'],account_id=value['account_id']),None)
        # Require a canonical round trip, not just a permissive JSON parse.
        for key in EXTRA:
            if key not in ('splits','fx') and row[key]!=fields[key]:
                raise ValueError()
        if [dict(p,amount_minor=str(p['amount_minor'])) for p in row['splits']]!=meta['splits']:
            raise ValueError()
        if row['fx'] and dict(row['fx'],converted_minor=str(row['fx']['converted_minor']))!=meta['fx']:
            raise ValueError()
    except (ValueError,TypeError,KeyError,OverflowError) as error:
        raise ValueError('Invalid ledger extension') from error
    return {k:row[k] for k in EXTRA}


def _scan(db, kind=None, identifier=None):
    result = {}
    if kind in (None, 'plan'):
        sql = 'SELECT * FROM financial_events e JOIN planned_payments p ON p.event_id=e.id'
        if kind:
            sql += ' WHERE e.id=?'
        for row in db.execute(sql, (identifier,) if kind else ()):
            result['plan:' + row['event_id']] = _project(row, _PLAN)
    if kind in (None, 'ledger', 'import'):
        sql = '''SELECT e.*, l.*, s.external_key, s.digest, p.archived,
                        x.kind,x.channel,x.project,x.original_id,x.to_account_id,x.exclude_budget,x.fixed,
                        x.tags,x.splits,x.fx,x.requires_v2,orig.external_key original_key
                 FROM financial_events e
                 JOIN ledger_entries l ON l.event_id=e.id
                 LEFT JOIN bill_import_sources s ON s.ledger_id=e.id
                 LEFT JOIN ledger_extensions x ON x.event_id=e.id
                 LEFT JOIN bill_import_sources orig ON orig.ledger_id=x.original_id
                 LEFT JOIN owner.projection p ON p.id=e.id AND p.kind='bill' '''
        if kind == 'import':
            sql += ' WHERE s.external_key=?'
        elif kind == 'ledger':
            sql += ' WHERE s.external_key IS NULL AND e.id=?'
        for row in db.execute(sql, (identifier,) if kind else ()):
            entry = _project(row, _LEDGER)
            extra = _portable_extension(row)
            if extra:
                entry['finance_v2'] = extra
            if row['external_key'] is None:
                result['ledger:' + row['id']] = entry
            else:
                result['import:' + row['external_key']] = {'digest': row['digest'], 'entry': entry}
    if kind in (None, 'import'):
        sql = '''SELECT s.external_key, s.digest FROM bill_import_sources s
                 LEFT JOIN ledger_entries l ON l.event_id=s.ledger_id WHERE l.event_id IS NULL'''
        if kind:
            sql += ' AND s.external_key=?'
        for row in db.execute(sql, (identifier,) if kind else ()):
            result['import:' + row['external_key']] = {'digest': row['digest'], 'entry': None}
    if kind in (None, 'period'):
        sql = "SELECT year,month,currency,note FROM period_statements WHERE note!=''"
        if kind:
            sql += ' AND ' + _PERIOD_KEY + '=?'
        for row in db.execute(sql, (identifier,) if kind else ()):
            key = f"period:{row['year']:04d}-{row['month'] or 0:02d}:{row['currency']}"
            result[key] = {'note': row['note']}
    return result


def records(business, domain):
    if domain != 'bills':
        raise ValueError('Invalid bill sync domain')
    with _snapshot(business) as db:
        return _scan(db)


def validate(domain, key, value):
    if domain != 'bills' or not isinstance(key, str):
        raise ValueError('Invalid bill sync key')
    kind, _, identifier = key.partition(':')
    if kind not in ('plan', 'ledger', 'import', 'period') or not identifier or '\0' in identifier:
        raise ValueError('Invalid bill sync key')
    if kind == 'period':
        if not _PERIOD.fullmatch(identifier):
            raise ValueError('Invalid bill period')
        if value is not None and (not isinstance(value, dict) or set(value) != {'note'} or
                                  not isinstance(value['note'], str) or not value['note']):
            raise ValueError('Invalid bill period note')
        return
    if kind == 'import':
        if not _HEX.fullmatch(identifier) or not isinstance(value, dict) or set(value) != {'digest', 'entry'}:
            raise ValueError('Invalid bill import identity')
        if not isinstance(value['digest'], str) or not _HEX.fullmatch(value['digest']):
            raise ValueError('Invalid bill import digest')
        value = value['entry']
    if value is None:
        return
    fields = _COMMON + (_PLAN if kind == 'plan' else _LEDGER + ('archived',))
    extended = kind!='plan' and isinstance(value,dict) and 'finance_v2' in value
    if not isinstance(value, dict) or set(value) != set(fields) | ({'finance_v2'} if extended else set()):
        raise ValueError('Invalid bill sync fields')
    optional = ('account_id', 'planned_payment_id', 'recurrence_rule', 'completed_at')
    for field in fields:
        if field in ('reminder_days', 'archived') or (field in optional and value[field] is None):
            continue
        if not isinstance(value[field], str):
            raise ValueError('Invalid bill sync text')
    if not re.fullmatch('0|[1-9][0-9]{0,18}', value['amount_minor']) or int(value['amount_minor']) > 2**63 - 1:
        raise ValueError('Invalid minor currency amount')
    if not value['name'].strip() or not value['currency']:
        raise ValueError('Missing bill name or currency')
    if kind == 'plan':
        parse_occurred_at(value['due_at'])
        if value['completed_at'] is not None:
            parse_occurred_at(value['completed_at'])
        if value['status'] not in ('pending', 'completed', 'cancelled') or value['recurrence_type'] not in ('none', 'daily', 'weekly', 'monthly', 'yearly', 'custom'):
            raise ValueError('Invalid planned payment')
        if not isinstance(value['reminder_days'], list) or any(type(day) is not int or day < 0 for day in value['reminder_days']):
            raise ValueError('Invalid planned payment reminders')
    else:
        parse_occurred_at(value['occurred_at'])
        if value['status'] not in ('posted', 'pending', 'reversed') or value['entry_type'] not in ('income', 'expense') or type(value['archived']) is not bool:
            raise ValueError('Invalid ledger state')
        if extended:
            _receive_extension(value)


def _apply_plan(db, identifier, value):
    if value is None:
        if db.execute('SELECT 1 FROM ledger_entries WHERE planned_payment_id=? LIMIT 1', (identifier,)).fetchone():
            from business.peer_sync import DependencyPending
            raise DependencyPending('Plan is still referenced by a ledger')
        db.execute("DELETE FROM financial_events WHERE id=? AND event_type='planned_payment'", (identifier,))
        return
    fields = dict(value, id=identifier, amount_minor=int(value['amount_minor']),
                  reminder_days=json.dumps(value['reminder_days']), now=_now_iso())
    if db.execute('SELECT 1 FROM financial_events WHERE id=?', (identifier,)).fetchone():
        updated = db.execute("""UPDATE financial_events SET amount_minor=:amount_minor, currency=:currency,
            category=:category, name=:name, note=:note, updated_at=:now, revision=revision+1
            WHERE id=:id AND event_type='planned_payment'""", fields)
        if not updated.rowcount:
            raise ValueError('Plan ID already belongs to a different record')
    else:
        db.execute("""INSERT INTO financial_events (id,event_type,amount_minor,currency,category,name,note,created_at,updated_at)
            VALUES (:id,'planned_payment',:amount_minor,:currency,:category,:name,:note,:now,:now)""", fields)
    db.execute("""INSERT INTO planned_payments
        (event_id,due_at,status,recurrence_type,recurrence_rule,reminder_days,completed_at)
        VALUES (:id,:due_at,:status,:recurrence_type,:recurrence_rule,:reminder_days,:completed_at)
        ON CONFLICT(event_id) DO UPDATE SET due_at=:due_at,status=:status,recurrence_type=:recurrence_type,
        recurrence_rule=:recurrence_rule,reminder_days=:reminder_days,completed_at=:completed_at""", fields)


def _apply_ledger(service, db, identifier, value, current):
    old = service.store.get_ledger(identifier)
    if value is None:
        if old:
            service.store.delete_ledger(identifier)
            service._refresh_periods(old['occurred_at'], old['currency'])
            db.execute("DELETE FROM owner.projection WHERE id=? AND kind='bill'", (identifier,))
        return
    plan = value['planned_payment_id']
    if plan is not None and not db.execute('SELECT 1 FROM planned_payments WHERE event_id=?', (plan,)).fetchone():
        from business.peer_sync import DependencyPending
        raise DependencyPending('Ledger requires its planned payment')
    payload = {field: value[field] for field in _COMMON + _LEDGER}
    if current and 'finance_v2' in current and 'finance_v2' not in value:
        from business.peer_sync import LocalChanged
        raise LocalChanged('旧版同步无法覆盖已扩展的流水，请先更新设备。')
    if current is None or any(current[field] != val for field, val in payload.items()) or current.get('finance_v2')!=value.get('finance_v2'):
        if 'finance_v2' in value:
            fields = _receive_extension(value)
            if fields['original_id']:
                from business.peer_sync import DependencyPending
                scheme,_,ref=fields['original_id'].partition(':')
                if scheme=='import':
                    source=db.execute('SELECT ledger_id FROM bill_import_sources WHERE external_key=?',(ref,)).fetchone()
                    if not source:
                        raise DependencyPending('等待关联原始交易。')
                    ref=source[0]
                if not db.execute('SELECT 1 FROM ledger_entries WHERE event_id=?',(ref,)).fetchone():
                    raise DependencyPending('等待关联原始交易。')
                fields['original_id']=ref
            payload.update(fields,requires_v2=True)
        else:
            # A legacy author cannot silently change the direction of a pre-existing v1 sidecar.
            normalize(payload,payload,None)
        payload.update(id=identifier, amount_minor=int(value['amount_minor']), updated_at=_now_iso())
        if old:
            service.store.update_ledger(dict(payload, revision=old['revision'] + 1))
        else:
            service.store.insert_ledger(dict(payload, created_at=payload['updated_at']))
        service._refresh_periods(payload['occurred_at'], payload['currency'],
                                 also=old and old['occurred_at'], also_currency=old and old['currency'])
    projection = db.execute('SELECT kind,archived FROM owner.projection WHERE id=?', (identifier,)).fetchone()
    if projection and projection['kind'] != 'bill':
        raise ValueError('Bill projection ID belongs to a different record')
    if value['archived'] != bool(projection and projection['archived']):
        stamp = _now_iso()
        updated = db.execute("""INSERT INTO owner.projection VALUES (?,'bill',1,?,?,?,'')
            ON CONFLICT(id) DO UPDATE SET archived=excluded.archived,revision=revision+1,updated_at=excluded.updated_at
            WHERE kind='bill'""", (identifier, int(value['archived']), stamp, stamp))
        if not updated.rowcount:
            raise ValueError('Bill projection ID belongs to a different record')


def apply(business, domain, key, value, expected=...):
    validate(domain, key, value)
    kind, identifier = key.split(':', 1)
    with _snapshot(business, write=True) as db:
        current = _scan(db, kind, identifier).get(key)
        if current == value:
            return
        if expected is not ... and current != expected:
            from business.peer_sync import LocalChanged
            raise LocalChanged('Bill changed before sync could apply')
        if kind == 'period':
            business.bills.store._materialize()
            updated = db.execute('UPDATE period_statements SET note=? WHERE ' + _PERIOD_KEY + '=?',
                                 (value['note'] if value else '', identifier))
            if value and not updated.rowcount:
                from business.peer_sync import DependencyPending
                raise DependencyPending('Period note requires its ledger data')
            return
        if kind == 'plan':
            _apply_plan(db, identifier, value)
            return
        if kind == 'import':
            source = db.execute('SELECT ledger_id FROM bill_import_sources WHERE external_key=?', (identifier,)).fetchone()
            local_id = source['ledger_id'] if source else str(uuid4())
            db.execute('''INSERT INTO bill_import_sources VALUES (?,?,?)
                ON CONFLICT(external_key) DO UPDATE SET digest=excluded.digest''', (identifier, value['digest'], local_id))
            _apply_ledger(business.bills, db, local_id, value['entry'], current and current['entry'])
        else:
            if db.execute('SELECT 1 FROM bill_import_sources WHERE ledger_id=?', (identifier,)).fetchone():
                raise ValueError('Imported ledger must be addressed by its source identity')
            _apply_ledger(business.bills, db, identifier, value, current)


def capture_setup(business, domain):
    if domain != 'bills':
        raise ValueError('Invalid bill sync domain')
    with business.bills.store.transaction() as db:
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='peer_bill_dirty' AND type='table'").fetchone():
            return
        db.execute('BEGIN IMMEDIATE')
        db.execute('CREATE INDEX IF NOT EXISTS peer_bill_source_by_id ON bill_import_sources(ledger_id)')
        db.execute('CREATE TABLE IF NOT EXISTS peer_outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT NOT NULL,value TEXT NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS peer_bill_dirty(kind TEXT,id TEXT,PRIMARY KEY(kind,id))')
        # Flush the final joined state at commit, not half an import between the ledger and source inserts.
        for table, kind, column in (
            ('financial_events', None, 'id'), ('ledger_entries', 'ledger', 'event_id'),
            ('planned_payments', 'plan', 'event_id'), ('bill_import_sources', 'import', 'external_key'),
            ('period_statements', 'period', None),
        ):
            for operation in ('INSERT', 'UPDATE', 'DELETE'):
                row = 'OLD' if operation == 'DELETE' else 'NEW'
                condition = ''
                if kind == 'period':
                    identifier = f"printf('%04d-%02d:%s',{row}.year,coalesce({row}.month,0),{row}.currency)"
                    condition = f"WHEN {row}.note!=''" if operation != 'UPDATE' else 'WHEN NEW.note!=OLD.note'
                else:
                    identifier = f'{row}.{column}'
                type_expr = f"'{kind}'" if kind else f"CASE {row}.event_type WHEN 'planned_payment' THEN 'plan' ELSE 'ledger' END"
                db.execute(f'''CREATE TRIGGER IF NOT EXISTS peer_capture_{table}_{operation}
                    AFTER {operation} ON {table} {condition} BEGIN
                    INSERT INTO peer_bill_dirty VALUES ({type_expr},{identifier}) ON CONFLICT DO NOTHING; END''')


def capture_snapshot(business, domain, after):
    from business.peer_sync import outbox_rows
    with _snapshot(business) as db:
        return _scan(db), set(), outbox_rows(db, after)


def flush_outbox(db, root):
    from business.peer_sync import REPLICA_APPLY, encode
    dirty = db.execute('SELECT kind,id FROM peer_bill_dirty').fetchall()
    if dirty and not REPLICA_APPLY.get():
        if not any(row[1] == 'owner' for row in db.execute('PRAGMA database_list')):
            db.execute('ATTACH DATABASE ? AS owner', (str(root / 'projection.sqlite3'),))
        keys = set()
        for kind, identifier in dirty:
            if kind == 'ledger':
                source = db.execute('SELECT external_key FROM bill_import_sources WHERE ledger_id=?', (identifier,)).fetchone()
                if source:
                    kind, identifier = 'import', source[0]
            keys.add((kind, identifier))
        for kind, identifier in sorted(keys):
            key = kind + ':' + identifier
            value = _scan(db, kind, identifier).get(key)
            db.execute('INSERT INTO peer_outbox(key,value) VALUES (?,?)', (key, encode(value)))
    if dirty:
        db.execute('DELETE FROM peer_bill_dirty')


def archive(business, identifier, revision, archived):
    with _snapshot(business, write=True) as db:
        updated = db.execute('''UPDATE owner.projection SET archived=?, revision=revision+1,updated_at=?
            WHERE id=? AND kind='bill' AND revision=?''', (int(archived), _now_iso(), identifier, revision))
        if not updated.rowcount:
            raise ValueError('记录已变化，请刷新后重试。')
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='peer_bill_dirty' AND type='table'").fetchone():
            db.execute("INSERT OR IGNORE INTO peer_bill_dirty VALUES ('ledger',?)", (identifier,))
