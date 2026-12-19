"""Offline-only checks for retiring read-only organizer replicas on Mac."""
import json
from urllib.parse import quote

from business import peer_organizer, peer_sync
from business.apple_provider import digest
from business.apple_reconcile import exists, reader


def review_replicas(root, db, domain, mapped, report):
    # Reconstruct the *old* portable view, before any accepted Apple status correction.
    # A queue entry must be exactly that view, never an unapplied edit or tombstone.
    issues = report['issues']
    if exists(db,'peer_dirty') and db.execute('SELECT 1 FROM peer_dirty').fetchone():
        issues['peerDirty'] += 1
    if exists(db,'peer_source_mirrors') and db.execute('SELECT 1 FROM peer_source_mirrors').fetchone():
        issues['foreignMirror'] += 1
    facts = dict(db.execute('SELECT key,digest FROM peer_facts')) if exists(db,'peer_facts') else {}
    queued = set()
    if exists(db,'peer_outbox'):
        for key,value in db.execute('SELECT key,value FROM peer_outbox'):
            if key in queued or key not in facts or peer_sync.encode(mapped.get(key))!=value:
                issues['peerOutbox'] += 1
            queued.add(key)
    for key,summary in facts.items():
        if key not in mapped or peer_sync.event_id(mapped[key])!=summary:
            issues['peerSources'] += 1
    report.update(replicaFacts=len(facts),replicaQueue=len(queued))
    path = root/'peer-sync.sqlite3'
    if not path.exists() and not path.is_symlink():
        return
    # A source key is source:<origin>:<escaped local ID>. Matching only
    # its suffix could retire a foreign device's head as our local fact.
    device = root/'peer-devices.sqlite3'
    origin = None
    if device.exists() or device.is_symlink():
        with reader(device) as devices:
            row = devices.execute("SELECT v FROM settings WHERE k='self'").fetchone()
            if row:
                origin = json.loads(row[0])
    # Leave the signed ledger and other domains byte-identical. Native Mac workers
    # and the transport both refuse tasks/calendar. Reject divergent remote heads.
    with reader(path) as sync:
        baseline = {k:(json.loads(v),json.loads(p)) for k,v,p in sync.execute(
            'SELECT key,value,parents FROM baseline WHERE domain=?',(domain,))}
        seen = set()
        for uid,key,doc,ready,head in sync.execute('SELECT id,key,document,ready,head FROM changes WHERE domain=?',(domain,)):
            event = json.loads(doc)
            peer_sync.check_event(peer_organizer,domain,event)
            if not ready or key!=event['key'] or uid!=event['id'] or not key.startswith('source:'):
                issues['peerChange'] += 1
                continue
            if not head:
                continue
            if event['origin']!=origin:
                issues['peerIdentity'] += 1
                continue
            short = 'source:'+key.split(':',2)[-1]
            if (short in seen or short not in facts or baseline.pop(key,None)!=(event['value'],[uid])
                    or short not in queued and event['value']!=mapped.get(short)):
                issues['peerHead'] += 1
            seen.add(short)
        if baseline:
            issues['peerBaseline'] += len(baseline)


def portable(local, category, task):
    return 'source:'+quote(local['id'],safe=''),peer_organizer._source(local,category,task)


def reminder_extensions(db, local, row, mode, settings, report):
    key = 'eventkit:extensions:'+mode+':'+digest([row['source_id'],row['list_id'],row['reminder_id']])
    data = {}
    if local['reminder_delivery']:
        config = json.loads(local['reminder_delivery'])
        if (not isinstance(config,dict) or set(config)!={'primary','needs_reselect'}
                or type(config['needs_reselect']) is not bool
                or config['primary'] is not None and not isinstance(config['primary'],dict)):
            raise ValueError('提醒投递配置需单独核对。')
        data['delivery'] = dict(enabled=False,config=config)
        report['pausedDeliveries'] += 1
    history = []
    for native,day,document in db.execute('SELECT native_id,occurrence_on,document FROM apple_completion_history WHERE local_id=?',(local['id'],)):
        old = json.loads(document)
        if (not old.get('completed') or not old.get('completed_at') or old.get('reminder_id')!=native
                or old.get('due_on')!=day or old.get('list_id')!=row['list_id']):
            raise ValueError('历史完成记录与提醒不匹配。')
        history.append(dict(ref=digest([native,day]),**{k:old.get(k) for k in ('due_on','due_time','timezone','completed_at')}))
    if history:
        data['history'] = history
        report['history'] += len(history)
    if data:
        settings[key] = json.dumps(data)
