"""Reversible reconciliation. The ledger is always the owner of financial effects."""
import hashlib
import json
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

from .import_files import parse_documents


def _encode(value):
    return json.dumps(value,sort_keys=True,ensure_ascii=False,separators=(',',':'),allow_nan=False)


def _page(limit, offset):
    if type(limit) is not int or not 1<=limit<=200 or type(offset) is not int or offset<0:
        raise ValueError('每页限 1 至 200 条，起点必须为非负整数。')
    return limit,offset


@contextmanager
def _change(service, preview=False):
    with service.store.transaction() as db:
        if not db.in_transaction:
            db.execute('BEGIN IMMEDIATE')
        db.execute('SAVEPOINT reconcile')
        try:
            yield db
            if preview:
                db.execute('ROLLBACK TO reconcile')
        except BaseException:
            db.execute('ROLLBACK TO reconcile')
            raise
        finally:
            db.execute('RELEASE reconcile')


def _once(db, operation, args, fn):
    if not operation:
        return fn()
    digest = hashlib.sha256(_encode(args).encode()).hexdigest()
    previous = db.execute('SELECT digest,result FROM bill_reconcile_operations WHERE id=?',(operation,)).fetchone()
    if previous:
        if previous[0]!=digest:
            raise ValueError('同一操作标识不能用于不同操作。')
        return json.loads(previous[1])
    result = fn()
    db.execute('INSERT INTO bill_reconcile_operations VALUES(?,?,?)',(operation,digest,_encode(result)))
    return result


def _lookup(db, key):
    if key:
        return db.execute('SELECT ledger_id,digest FROM bill_import_sources WHERE external_key=?',(key,)).fetchone()


def _save_row(db,batch,row,kind,state,entry=None,*,reason='',candidates=(),owns=False,before=None):
    db.execute("""INSERT INTO bill_import_rows(review_id,batch_id,file,row,kind,state,reason,external_key,original_key,
               entry_id,revision,candidates,payload,before_change,digest,source,owns_entry)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
               (str(uuid4()),batch,row['file'],row['row'],kind,state,reason,row.get('key'),row.get('original_key'),
                entry['id'] if entry else None,entry['revision'] if entry else None,_encode(candidates),_encode(row['payload']),
                _encode(before) if before is not None else None,row.get('digest'),row['source'],int(owns)))


def _nearby(db, payload):
    """Suggestions only. A same-amount or same-time match is not an identity."""
    if payload['kind'] not in ('expense','income') or payload['status']!='posted':
        return []
    rows = db.execute("""SELECT e.id,l.counterparty,e.name,coalesce(x.channel,l.txn_type),i.external_key
        FROM ledger_entries l INDEXED BY bill_import_near_time
        JOIN financial_events e ON e.id=l.event_id
        LEFT JOIN ledger_extensions x ON x.event_id=l.event_id
        LEFT JOIN bill_import_sources i ON e.id=i.ledger_id
        WHERE l.status='posted' AND unixepoch(l.occurred_at) BETWEEN unixepoch(?)-600 AND unixepoch(?)+600
        AND l.entry_type=? AND e.amount_minor=? AND e.currency=?
        AND coalesce(x.kind,l.entry_type)=l.entry_type
        AND ((?<>'' AND l.counterparty=?) OR (e.name=? AND e.name<>'交易')) LIMIT 30""",
        (payload['occurred_at'],payload['occurred_at'],payload['entry_type'],payload['amount_minor'],payload['currency'],
         payload['counterparty'],payload['counterparty'],payload['name']))
    return [uid for uid,merchant,name,channel,external in rows
            if not external or channel!=payload['channel'] or channel in ('generic','bank')][:5]


def _update(service, existing, patch):
    return service.update_ledger(existing['id'],patch,expected_revision=existing['revision'])


def _attach_waiting(service, db, key, original):
    linked=0
    if original['kind']!='expense' or original['status']!='posted':
        return linked
    rows = db.execute("""SELECT review_id,entry_id,revision FROM bill_import_rows
        WHERE state='pending' AND kind='refund' AND original_key=? AND entry_id IS NOT NULL""",(key,)).fetchall()
    for review, uid, revision in rows:
        old = service.get_ledger(uid)
        if not old or old['revision']!=revision or old['original_id'] or old['status']!='posted':
            continue
        try:
            updated = _update(service,old,{'original_id':original['id']})
        except ValueError:
            continue  # Keep the incoming cash flow; do not over-credit consumption.
        db.execute("""UPDATE bill_import_rows SET state='linked',revision=?,target_id=?,reason=''
                      WHERE review_id=?""",(updated['revision'],original['id'],review))
        linked+=1
    return linked


def _existing(service, db, batch, row, previous, partial):
    uid,digest = previous
    current = service.get_ledger(uid)
    # Original-order links were never part of the v1 content digest. Retain
    # those hashes for peer compatibility, but do not silently re-parent refunds.
    if current and (row['payload']['kind']=='refund' or current['kind']=='refund'):
        prior = db.execute("""SELECT original_key FROM bill_import_rows WHERE entry_id=? AND external_key=?
                            AND owns_entry>0 ORDER BY rowid LIMIT 1""",(uid,row['key'])).fetchone()
        if not prior and current.get('original_id'):
            # A device receiving the transaction from a peer has no local import history.
            prior = db.execute('SELECT external_key FROM bill_import_sources WHERE ledger_id=?',
                               (current['original_id'],)).fetchone()
        if prior and prior[0]!=row.get('original_key'):
            if not partial:
                raise ValueError('退款原交易单号发生变化，需核对。')
            _save_row(db,batch,row,'conflict','pending',current,reason='退款原交易单号已变化，原关联未改动。')
            return 'skipped',0
    if digest==row['digest'] or not current:
        _save_row(db,batch,row,'duplicate','duplicate',current)
        return 'duplicates',0
    # Only a status change on an otherwise identical platform record may update an
    # untouched import. Never replace a user's edits with a later export.
    saved = db.execute("""SELECT payload,revision,review_id FROM bill_import_rows
                         WHERE entry_id=? AND digest=? AND state IN ('imported','updated','linked')
                         ORDER BY rowid DESC LIMIT 1""",(uid,digest)).fetchone()
    new = row['payload']
    if saved and saved['revision']==current['revision']:
        old = json.loads(saved['payload'])
        transition = (old['status'],new['status'])
        if transition in (('pending','posted'),('pending','reversed'),('posted','reversed')) and dict(old,status=new['status'])==new:
            updated = _update(service,current,{'status':new['status']})
            db.execute('UPDATE bill_import_sources SET digest=? WHERE external_key=?',(row['digest'],row['key']))
            _save_row(db,batch,row,'status','updated',updated,before=dict(status=current['status'],digest=digest,review_id=saved['review_id']))
            return 'updated',_attach_waiting(service,db,row['key'],updated)
    if not partial:
        raise ValueError('同一交易单号的内容已变化，已停止导入，请核对原记录。')
    _save_row(db,batch,row,'conflict','pending',current,reason='同一订单内容发生变化，请核对原流水。')
    return 'skipped',0


def _import_one(service,db,batch,row,partial):
    key=row.get('key')
    previous = _lookup(db,key)
    if row.get('reason'):
        if row['kind']=='receipt' and (previous or db.execute(
                "SELECT 1 FROM bill_import_rows WHERE external_key=? AND kind='receipt' AND state='pending'",(key,)).fetchone()):
            _save_row(db,batch,row,'duplicate','duplicate')
            return 'duplicates',0
        _save_row(db,batch,row,row['kind'],'pending' if key else 'failed',reason=row['reason'])
        return 'skipped',0
    legacy=_lookup(db,row.get('legacy_key'))
    if not previous and legacy:
        # A pre-upgrade identity did not contain account scope. Do not invent one,
        # and do not let re-exporting with an account header resurrect a deletion.
        if legacy['digest']==row['digest']:
            _save_row(db,batch,row,'duplicate','duplicate')
            return 'duplicates',0
        _save_row(db,batch,row,'conflict','pending',reason='旧单号缺少账号范围，需核对。')
        return 'skipped',0
    if previous:
        return _existing(service,db,batch,row,previous,partial)
    payload=row['payload']
    candidates=_nearby(db,payload)
    refund = payload['kind']=='refund'
    target=_lookup(db,row.get('original_key'))
    if refund and target:
        payload['original_id']=target[0]
    entry=service._build_ledger(payload,existing=None)
    try:
        saved=service.store.insert_ledger(entry)
    except ValueError:
        if not refund or not target:
            raise
        # Validation runs before any ledger write. An unverified refund still has
        # its own posting date and must not silently reduce the parent amount.
        payload.pop('original_id')
        saved=service.store.insert_ledger(service._build_ledger(payload,existing=None))
    db.execute('INSERT INTO bill_import_sources VALUES (?,?,?)',(key,row['digest'],saved['id']))
    linked=int(refund and bool(saved.get('original_id')))
    if refund and not linked:
        _save_row(db,batch,row,'refund','pending',saved,reason='退款已记现金流；原交易未确认或累计金额超限。',
                  candidates=[target[0]] if target else [],owns=True)
    elif candidates:
        _save_row(db,batch,row,'duplicate','pending',saved,candidates=candidates,
                  reason='相近时间、金额及商家或商品匹配，未自动合并。',owns=True)
    else:
        _save_row(db,batch,row,'refund' if refund else 'entry','linked' if linked else 'imported',saved,owns=True)
    linked+=_attach_waiting(service,db,key,saved)
    return 'imported',linked


def _apply(service,db,docs,rows,preview,partial):
    batch=str(uuid4())
    created=datetime.now(timezone.utc).isoformat(timespec='seconds')
    raw=sum(meta['raw_count'] for meta in docs)
    db.execute('INSERT INTO bill_import_batches VALUES(?,?,?,?,0,0,0,0,?)',(batch,created,_encode(docs),raw,'committed'))
    totals={}
    count=dict(imported=0,duplicates=0,skipped=0,refunds=0,updated=0)
    # Process parents first so previews and commits agree for reordered exports.
    for row in sorted(rows,key=lambda r:r['payload'].get('kind')=='refund'):
        if partial:
            db.execute('SAVEPOINT bill_line')
        try:
            outcome,linked=_import_one(service,db,batch,row,partial)
        except ValueError:
            if not partial:
                raise
            db.execute('ROLLBACK TO bill_line')
            _save_row(db,batch,row,'invalid','pending',reason='流水校验失败，请核对字段。')
            outcome,linked='skipped',0
        finally:
            if partial:
                db.execute('RELEASE bill_line')
        count[outcome]+=1
        count['refunds']+=linked
        if outcome=='imported':
            item=row['payload']
            if item['status']=='posted':
                total=totals.setdefault(item['currency'],dict(income=0,expense=0))
                total[item['entry_type']]+=item['amount_minor']
    db.execute('UPDATE bill_import_batches SET imported=?,duplicates=?,skipped=?,refunds=? WHERE batch_id=?',
               (count['imported'],count['duplicates'],count['skipped'],count['refunds'],batch))
    errors,pending=db.execute("""SELECT count(*),count(CASE WHEN state='pending' THEN 1 END)
                                FROM bill_import_rows WHERE batch_id=? AND state IN ('failed','pending')""",(batch,)).fetchone()
    issues=[dict(r) for r in db.execute("""SELECT file,row,reason FROM bill_import_rows
              WHERE batch_id=? AND state IN ('failed','pending') ORDER BY rowid LIMIT 50""",(batch,))]
    totals={cur:{k:str(v) for k,v in data.items()} for cur,data in totals.items()}
    cur=next(iter(totals),'CNY') if len(totals)<=1 else None
    count['ready']=count['imported']
    if preview:
        count['imported']=0
    return dict(**count,batch_id=None if preview else batch,dry_run=preview,raw_count=raw,pending=pending,
                issues=issues,more_issues=errors-len(issues),totals_by_currency=totals,currency=cur,
                totals_minor=totals.get(cur,dict(income='0',expense='0')) if cur else None)


def import_batch(service,files,preview,partial,idempotency_key):
    docs,rows=parse_documents(files,partial)
    with _change(service,preview) as db:
        return _once(db,idempotency_key,['import_files',files,preview,partial],
                     lambda:_apply(service,db,docs,rows,preview,partial))


def _batch(row):
    result=dict(row)
    result['files']=json.loads(result['files'])
    return result


def _review(row):
    result=dict(row)
    for key in ('digest','external_key','original_key','before_change'):
        result.pop(key,None)
    for key in ('candidates','payload'):
        result[key]=json.loads(result[key])
    # Full order identifiers stay in the explicit ledger detail, not lists/tools.
    result['payload'].pop('note',None)
    return result


_BATCH = """SELECT b.*,(SELECT count(*) FROM bill_import_rows r
            WHERE r.batch_id=b.batch_id AND r.state='pending') pending FROM bill_import_batches b"""


class ImportMixin:
    def import_history(self,limit=20,offset=0):
        with self.store.transaction() as db:
            total=db.execute('SELECT count(*) FROM bill_import_batches').fetchone()[0]
            rows=db.execute(_BATCH+' ORDER BY b.rowid DESC LIMIT ? OFFSET ?',_page(limit,offset))
            return dict(total=total,items=[_batch(r) for r in rows])

    def import_detail(self,batch_id,limit=50,offset=0):
        with self.store.transaction() as db:
            batch=db.execute(_BATCH+' WHERE b.batch_id=?',(batch_id,)).fetchone()
            if not batch:
                raise ValueError('找不到导入批次。')
            total=db.execute('SELECT count(*) FROM bill_import_rows WHERE batch_id=?',(batch_id,)).fetchone()[0]
            rows=db.execute('SELECT * FROM bill_import_rows WHERE batch_id=? ORDER BY file,row LIMIT ? OFFSET ?',
                            (batch_id,*_page(limit,offset)))
            return dict(**_batch(batch),total=total,items=[_review(r) for r in rows])

    def list_import_reviews(self,limit=50,offset=0,state='pending',entry_id=None):
        if state not in ('pending','all'):
            raise ValueError('核对状态无效。')
        condition="kind IN ('receipt','invalid','conflict','refund','duplicate') AND state NOT IN ('duplicate','failed','undone')"
        params=[]
        if state=='pending':
            condition+=" AND state='pending'"
        if entry_id:
            condition+=' AND entry_id=?'
            params.append(entry_id)
        with self.store.transaction() as db:
            total=db.execute('SELECT count(*) FROM bill_import_rows WHERE '+condition,params).fetchone()[0]
            rows=db.execute('SELECT * FROM bill_import_rows WHERE '+condition+' ORDER BY rowid DESC LIMIT ? OFFSET ?',
                            (*params,*_page(limit,offset)))
            return dict(total=total,items=[_review(r) for r in rows])

    def undo_import(self,batch_id,dry_run=False,idempotency_key=None):
        if type(dry_run) is not bool:
            raise ValueError('dry_run 必须为布尔值。')
        with _change(self,dry_run) as db:
            return _once(db,idempotency_key,['undo_import',batch_id,dry_run],lambda:_undo(self,db,batch_id,dry_run))

    def review_import(self,review_id,action,target_id=None,payload=None,idempotency_key=None):
        with _change(self) as db:
            return _once(db,idempotency_key,['review_import',review_id,action,target_id,payload],
                         lambda:_resolve(self,db,review_id,action,target_id,payload))


def _resolve(service,db,review_id,action,target_id,payload):
    row=db.execute('SELECT * FROM bill_import_rows WHERE review_id=?',(review_id,)).fetchone()
    if not row or row['state'] in ('undone','duplicate','failed'):
        raise ValueError('该核对记录不可用。')
    kind,prior=row['kind'],row['state']
    current=service.get_ledger(row['entry_id']) if row['entry_id'] else None
    if row['entry_id'] and (not current or current['revision']!=row['revision']):
        raise ValueError('账单已变化，请刷新并核对。')
    if action=='ignore' and prior=='pending':
        state='ignored'
    elif action=='keep' and kind=='duplicate' and prior=='pending':
        state='kept'
    elif action=='merge' and kind=='duplicate' and prior in ('pending','kept') and current:
        target=service.get_ledger(target_id)
        if (not target or target_id not in json.loads(row['candidates']) or target_id==current['id']
                or any(target[k]!=current[k] for k in ('amount_minor','currency','kind','entry_type','status'))
                or current['status']!='posted' or target_id not in _nearby(db,json.loads(row['payload']))):
            raise ValueError('合并目标不在候选范围或已发生变化。')
        current=_update(service,current,{'status':'reversed'})
        state='merged'
    elif action in ('unlink','restore') and prior=='merged':
        current=_update(service,current,{'status':'posted'})
        target_id=None
        state='kept'
    elif action=='link' and kind=='refund' and prior in ('pending','unlinked','ignored') and current:
        if not target_id or current.get('original_id'):
            raise ValueError('请选择未关联退款的原交易。')
        current=_update(service,current,{'original_id':target_id})
        state='linked'
    elif action=='unlink' and kind=='refund' and prior=='linked' and current:
        current=_update(service,current,{'original_id':None})
        state='unlinked'
        target_id=None
    elif action=='restore' and prior in ('ignored','kept','unlinked'):
        state='pending'
    elif action=='correct' and prior=='pending' and kind in ('receipt','invalid'):
        if not isinstance(payload,dict) or set(payload)-{
                'name','occurred_at','entry_type','amount_minor','currency','counterparty','kind','category',
                'original_id','channel','account_id','note','tags','project','exclude_budget','fixed'}:
            raise ValueError('请明确提交核对后的账单字段。')
        if not {'name','occurred_at','entry_type','amount_minor','currency'}<=payload.keys():
            raise ValueError('请核对名称、时间、收支方向、金额和币种。')
        if _lookup(db,row['external_key']):
            raise ValueError('该来源交易已经处理，不可重复入账。')
        current=service.create_ledger(payload)
        db.execute('INSERT INTO bill_import_sources VALUES (?,?,?)',
                   (row['external_key'],row['digest'],current['id']))
        state='corrected'
        _attach_waiting(service,db,row['external_key'],current)
    else:
        raise ValueError('该核对操作与记录状态不匹配。')
    uid=current['id'] if current else None
    revision=current['revision'] if current else None
    db.execute("""UPDATE bill_import_rows SET state=?,target_id=?,entry_id=?,revision=?,
                  owns_entry=CASE WHEN owns_entry=1 THEN 2 ELSE owns_entry END
                  WHERE review_id=?""",(state,target_id,uid,revision,review_id))
    return dict(state=state,entry_id=uid)


def _undo(service,db,batch_id,preview):
    batch=db.execute('SELECT status FROM bill_import_batches WHERE batch_id=?',(batch_id,)).fetchone()
    if not batch:
        raise ValueError('找不到该导入批次。')
    ids={}
    protected=0
    restored_versions={}
    # Refund records must be unwound before their parent. No destructive delete,
    # and no change to revisions outside the batch (including subsequent reviews).
    rows=db.execute("""SELECT * FROM bill_import_rows WHERE batch_id=? AND state<>'undone'
                       ORDER BY rowid DESC""",(batch_id,)).fetchall()
    for row in rows:
        if row['state']=='corrected' or row['owns_entry']==2:
            protected+=1
            continue
        if not row['owns_entry'] and row['state']!='updated':
            if row['state']=='pending':
                db.execute("UPDATE bill_import_rows SET state='undone' WHERE review_id=?",(row['review_id'],))
            continue
        entry=service.get_ledger(row['entry_id'])
        expected=restored_versions.get(row['review_id'],row['revision'])
        if not entry or expected!=entry['revision']:
            protected+=1
            continue
        previous=json.loads(row['before_change']) if row['before_change'] else None
        try:
            saved=_update(service,entry,{'status':previous['status'] if previous else 'reversed'})
        except ValueError:
            protected+=1
            continue
        if previous:
            db.execute("UPDATE bill_import_sources SET digest=? WHERE external_key=?",
                       (previous['digest'],row['external_key']))
            # Rewind the receipt's version fence along with its status. Only the
            # exact predecessor may adopt our new revision, never a manual edit.
            predecessor=previous.get('review_id')
            if not predecessor:
                # Earlier receipts only stored the digest. Never infer precedence
                # from file order or time when ownership is ambiguous.
                matches=db.execute('''SELECT review_id FROM bill_import_rows
                    WHERE entry_id=? AND external_key=? AND digest=? AND revision=?
                    AND state IN ('imported','updated','linked') LIMIT 2''',
                    (entry['id'],row['external_key'],previous['digest'],row['revision']-1)).fetchall()
                if len(matches)==1:
                    predecessor=matches[0][0]
            if predecessor:
                cursor=db.execute('''UPDATE bill_import_rows SET revision=? WHERE review_id=? AND entry_id=?
                                     AND digest=? AND state IN ('imported','updated','linked')''',
                                  (saved['revision'],predecessor,entry['id'],previous['digest']))
                if cursor.rowcount:
                    restored_versions[predecessor]=saved['revision']
        db.execute("UPDATE bill_import_rows SET state='undone',revision=? WHERE review_id=?",
                   (saved['revision'],row['review_id']))
        ids[entry['id']]=None
    db.execute("UPDATE bill_import_batches SET status=? WHERE batch_id=?",
               ('partial_undo' if protected else 'undone',batch_id))
    return dict(batch_id=batch_id,dry_run=preview,undone=len(ids),protected=protected,ids=list(ids))
