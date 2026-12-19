"""Owner-local catalog, classification and reversible ledger edits."""
from collections import defaultdict
from datetime import datetime, timezone
from functools import wraps
from hashlib import sha256
import json
import re
from uuid import uuid4

from .category_rules import conditions, encode, label, matches, normalized, seed_categories, suggestion
from .finance import contributions, currency_digits, text


def classify(db,payload):
    if payload.get('category'):
        return payload
    return dict(payload,category=suggestion(db,payload)['category'])


def digest(value):
    return sha256(encode(value).encode()).hexdigest()


def write(method):
    """Persist the exact reply in the same transaction as the mutation."""
    @wraps(method)
    def run(self,*args,idempotency_key=None,**kwargs):
        with self.store.transaction() as db:
            if not db.in_transaction:
                db.execute('BEGIN IMMEDIATE')
            if idempotency_key is not None:
                key = label(idempotency_key)
                request = digest([method.__name__,args,kwargs])
                saved = db.execute('SELECT request_digest,result FROM bill_organization_receipts WHERE operation_id=?',(key,)).fetchone()
                if saved:
                    if saved[0]!=request:
                        raise ValueError('idempotency conflict')
                    return json.loads(saved[1])
            result = method(self,*args,**kwargs)
            if idempotency_key is not None:
                db.execute('INSERT INTO bill_organization_receipts VALUES (?,?,?)',(key,request,encode(result)))
            return result
    return run


def integer(value,minimum=0,maximum=2**31-1):
    if type(value) is not int or not minimum<=value<=maximum:
        raise ValueError('数值超出范围。')
    return value


def boolean(value):
    if type(value) is not bool:
        raise ValueError('请指定布尔值。')
    return value


def current(db,kind,uid,revision=None):
    table = {'category':'bill_categories','rule':'bill_category_rules'}[kind]
    row = db.execute(f'SELECT * FROM {table} WHERE id=? AND retired=0',(label(uid),)).fetchone()
    if not row:
        raise ValueError('记录已移除或不存在。')
    if revision is not None and row['revision']!=integer(revision,1):
        raise ValueError('revision conflict: 请刷新后重试。')
    return dict(row)


def category_item(row):
    return {k:bool(v) if k=='hidden' else v for k,v in dict(row).items() if k!='retired'}


def rule_item(row):
    row = dict(row)
    return dict(id=row['id'],revision=row['revision'],match=json.loads(row['conditions']),
                category=row['category'],priority=row['priority'],enabled=bool(row['enabled']))


def _record_change(db,kind,uid,revision,log):
    change_id = str(uuid4())
    db.execute("""INSERT INTO bill_catalog_changes (change_id,kind,id,created_at,document)
                  VALUES (?,?,?,?,?)""",(change_id,kind,uid,datetime.now(timezone.utc).isoformat(),
                                         encode(dict(log,revision=revision+1))))
    return change_id


def _check_updated(cursor):
    if cursor.rowcount!=1:
        raise ValueError('关联记录已更新，不能覆盖后续修改。')


_UNSET = object()


class OrganizationMixin:
    def list_categories(self,entry_type=None,include_hidden=True):
        if entry_type not in (None,'expense','income'):
            raise ValueError('请选择收入或支出。')
        with self.store._conn() as db:
            return [category_item(r) for r in db.execute("""
                SELECT c.* FROM bill_categories c LEFT JOIN bill_categories p ON p.id=c.parent_id
                WHERE c.retired=0 AND (? IS NULL OR c.entry_type=?)
                AND (? OR (c.hidden=0 AND coalesce(p.hidden,0)=0))
                ORDER BY c.entry_type,coalesce(p.sort_order,c.sort_order),coalesce(p.name,c.name),
                    c.parent_id IS NOT NULL,c.sort_order,c.name""",(entry_type,entry_type,boolean(include_hidden)))]

    def list_category_rules(self):
        with self.store._conn() as db:
            return [rule_item(x) for x in db.execute('SELECT * FROM bill_category_rules WHERE retired=0 ORDER BY priority DESC,id')]

    def suggest_category(self,payload):
        with self.store._conn() as db:
            return suggestion(db,payload)

    @write
    def save_category_rule(self,category=None,match=None,priority=None,enabled=None,id=None,expected_revision=None,*,idempotency_key=None):
        with self.store.transaction() as db:
            if id is not None:
                old = rule_item(current(db,'rule',id,integer(expected_revision,1)))
            else:
                old = dict(category=None,match=None,priority=0,enabled=True)
            category = label(old['category'] if category is None else category)
            criteria = conditions(old['match'] if match is None else match)
            priority = integer(old['priority'] if priority is None else priority)
            enabled = boolean(old['enabled'] if enabled is None else enabled)
            values = (category,encode(criteria),priority,enabled)
            if id is None:
                id = str(uuid4())
                db.execute('INSERT INTO bill_category_rules (category,conditions,priority,enabled,id) VALUES (?,?,?,?,?)',(*values,id))
            else:
                db.execute("""UPDATE bill_category_rules SET category=?,conditions=?,priority=?,enabled=?,
                              revision=revision+1 WHERE id=?""",(*values,id))
            return rule_item(current(db,'rule',id))

    @write
    def delete_category_rule(self,id,expected_revision,*,idempotency_key=None):
        with self.store.transaction() as db:
            current(db,'rule',id,integer(expected_revision,1))
            db.execute('UPDATE bill_category_rules SET retired=1,revision=revision+1 WHERE id=?',(id,))
            return dict(id=id,deleted=True,change_id=_record_change(db,'rule',id,expected_revision,{}))

    @write
    def save_category(self,name=None,entry_type=None,parent_id=_UNSET,sort_order=None,icon=None,color=None,
                      hidden=None,id=None,expected_revision=None,*,idempotency_key=None):
        with self.store.transaction() as db:
            old = (current(db,'category',id,integer(expected_revision,1)) if id is not None else
                   dict(name=None,entry_type=entry_type,parent_id=None,sort_order=100,icon='tag',color='#597CA8',hidden=0))
            kind = old['entry_type']
            if kind not in ('income','expense') or entry_type not in (None,kind):
                raise ValueError('已有分类不能更改收支方向。')
            name = label(old['name'] if name is None else name)
            if '/' in name or len(name)>80:
                raise ValueError('请填写不含斜线的分类名称（不超过 80 字）。')
            parent_id = old['parent_id'] if parent_id is _UNSET else parent_id
            path = name
            children = list(db.execute('SELECT * FROM bill_categories WHERE parent_id=? AND retired=0',(id,))) if id else []
            if parent_id is not None:
                parent = current(db,'category',parent_id)
                if parent_id==id or parent['parent_id'] or parent['entry_type']!=kind or children:
                    raise ValueError('仅支持同一收支方向下的两级分类。')
                path = parent['path']+'/'+name
            sort_order = integer(old['sort_order'] if sort_order is None else sort_order)
            hidden = bool(old['hidden']) if hidden is None else boolean(hidden)
            icon = old['icon'] if icon is None else label(icon)
            color = old['color'] if color is None else label(color)
            if len(icon)>40 or not re.fullmatch('#[a-fA-F0-9]{6}',color):
                raise ValueError('图标过长或颜色格式不正确。')
            changes = {}
            if id and path!=old['path']:
                changes = {child['path']:path+'/'+child['name'] for child in children}
                changes[old['path']] = path
            for new in changes.values() or [path]:
                if db.execute("""SELECT 1 FROM bill_categories WHERE retired=0 AND entry_type=?
                                 AND path=? COLLATE NOCASE AND id IS NOT ?""",(kind,new,id)).fetchone():
                    raise ValueError('该分类已存在。')
            values = (name,path,parent_id,sort_order,icon,color,hidden)
            if id is None:
                id = str(uuid4())
                db.execute("""INSERT INTO bill_categories (name,path,parent_id,sort_order,icon,color,hidden,id,entry_type)
                              VALUES (?,?,?,?,?,?,?,?,?)""",(*values,id,kind))
            else:
                db.execute("""UPDATE bill_categories SET name=?,path=?,parent_id=?,sort_order=?,icon=?,color=?,hidden=?,
                              revision=revision+1 WHERE id=?""",(*values,id))
                if changes:
                    db.executemany('UPDATE bill_categories SET path=?,revision=revision+1 WHERE id=?',
                                   [(changes[child['path']],child['id']) for child in children])
                    self._migrate_categories(db,kind,changes)
            return category_item(current(db,'category',id))

    @write
    def merge_category(self,id,target_id,expected_revision,*,idempotency_key=None):
        if not target_id:
            raise ValueError('请选择合并目标。')
        return self.delete_category(id,expected_revision,target_id)

    @write
    def delete_category(self,id,expected_revision,target_id=None,*,idempotency_key=None):
        with self.store.transaction() as db:
            old = current(db,'category',id,integer(expected_revision,1))
            if db.execute('SELECT 1 FROM bill_categories WHERE parent_id=? AND retired=0',(id,)).fetchone():
                raise ValueError('请先移出或合并子分类。')
            target = current(db,'category',target_id) if target_id is not None else None
            if target and (target['entry_type']!=old['entry_type'] or target['id']==old['id']):
                raise ValueError('请选择同一收支方向的其他分类。')
            log = dict(entries=[],rules=[],merchants=[],budgets=[])
            affected = self._migrate_categories(db,old['entry_type'],{old['path']:target['path'] if target else None},log)
            db.execute('UPDATE bill_categories SET retired=1,revision=revision+1 WHERE id=?',(id,))
            change = _record_change(db,'merge' if target else 'category',id,expected_revision,log)
            return dict(id=id,affected=affected,target_id=target_id,change_id=change)

    def _migrate_categories(self,db,kind,changes,log=None):
        def replace(path):
            result = changes.get(path,path)
            if result is None:
                raise ValueError('分类仍在使用，请指定接收分类。')
            return result
        ids = []
        for row in db.execute("""SELECT e.id,e.category,x.splits FROM financial_events e JOIN ledger_entries l ON l.event_id=e.id
                                 LEFT JOIN ledger_extensions x ON x.event_id=e.id WHERE l.entry_type=?""",(kind,)):
            if row['category'] in changes or any(p['category'] in changes for p in json.loads(row['splits'] or '[]')):
                ids.append(row['id'])
        for uid in ids:
            before = self.store.get_ledger(uid)
            patch = {}
            if before['category'] in changes:
                patch['category'] = replace(before['category'])
            if before['splits']:
                patch['splits'] = [dict(p,category=replace(p['category'])) for p in before['splits']]
            updated = self.update_ledger(uid,patch,expected_revision=before['revision'])
            if log is not None:
                log['entries'].append([uid,updated['revision'],updated['created_at'],{k:before[k] for k in patch}])
        for rule in self.list_category_rules():
            if rule['category'] in changes and rule['match'].get('entry_type',kind)==kind:
                db.execute('UPDATE bill_category_rules SET category=?, revision=revision+1 WHERE id=?',
                           (replace(rule['category']),rule['id']))
                if log is not None:
                    log['rules'].append([rule['id'],rule['revision']+1,rule['category']])
        for old in changes:
            if log is not None:
                log['merchants'].extend(list(row) for row in db.execute(
                    'SELECT merchant,entry_type,revision+1,category FROM bill_merchant_preferences WHERE entry_type=? AND category=?',
                    (kind,old)))
            if db.execute('SELECT 1 FROM bill_merchant_preferences WHERE entry_type=? AND category=?',(kind,old)).fetchone():
                db.execute('UPDATE bill_merchant_preferences SET category=?,revision=revision+1 WHERE entry_type=? AND category=?',
                           (replace(old),kind,old))
        if kind=='expense':
            from .planning import rename_budget_categories, _current
            if log is not None:
                for budget in _current(db,'budget'):
                    if budget['category'] in changes or set(budget['exclude_categories']).intersection(changes):
                        log['budgets'].append([budget['id'],budget['revision']+1,
                                               {k:budget[k] for k in ('category','exclude_categories')}])
            rename_budget_categories(db,changes)
        return len(ids)

    def list_organization_changes(self,limit=20):
        with self.store._conn() as db:
            return [dict(row,undone=bool(row['undone'])) for row in db.execute(
                'SELECT change_id,kind,id,created_at,undone FROM bill_catalog_changes ORDER BY rowid DESC LIMIT ?',
                (integer(limit,1,100),))]

    @write
    def undo_organization_change(self,change_id,*,idempotency_key=None):
        """Undo only the affected rows, never by reverse-matching the destination label."""
        with self.store.transaction() as db:
            row = db.execute('SELECT * FROM bill_catalog_changes WHERE change_id=? AND undone=0',
                             (label(change_id),)).fetchone()
            if not row:
                raise ValueError('该操作不存在或已撤销。')
            log = json.loads(row['document'])
            if row['kind']=='rule':
                _check_updated(db.execute("""UPDATE bill_category_rules SET retired=0,revision=revision+1
                                            WHERE id=? AND retired=1 AND revision=?""",(row['id'],log['revision'])))
            else:
                dead = db.execute('SELECT * FROM bill_categories WHERE id=?',(row['id'],)).fetchone()
                if not dead or db.execute("""SELECT 1 FROM bill_categories WHERE retired=0
                         AND entry_type=? AND path=? COLLATE NOCASE""",(dead['entry_type'],dead['path'])).fetchone():
                    raise ValueError('原分类名称已被占用。')
                if dead['parent_id']:
                    parent = current(db,'category',dead['parent_id'])
                    if parent['path']+'/'+dead['name']!=dead['path']:
                        raise ValueError('原分类父级已变化。')
                _check_updated(db.execute("""UPDATE bill_categories SET retired=0,revision=revision+1
                                            WHERE id=? AND retired=1 AND revision=?""",(row['id'],log['revision'])))
                for uid,revision,created,patch in log['entries']:
                    entry = self.store.get_ledger(uid)
                    if not entry or entry['created_at']!=created:
                        raise ValueError('流水已变更，无法撤销。')
                    self.update_ledger(uid,patch,expected_revision=revision)
                for uid,revision,category in log['rules']:
                    _check_updated(db.execute("""UPDATE bill_category_rules SET category=?,revision=revision+1
                                                WHERE id=? AND retired=0 AND revision=?""",(category,uid,revision)))
                for merchant,kind,revision,category in log['merchants']:
                    _check_updated(db.execute("""UPDATE bill_merchant_preferences SET category=?,revision=revision+1
                                                WHERE merchant=? AND entry_type=? AND revision=?""",
                                              (category,merchant,kind,revision)))
                for uid,revision,patch in log['budgets']:
                    self.save_budget(patch,id=uid,expected_revision=revision)
            db.execute('UPDATE bill_catalog_changes SET undone=1 WHERE change_id=?',(change_id,))
            return dict(change_id=change_id,restored=True)

    def _batch_selection(self,db,entries,match):
        if (entries is None)==(match is None):
            raise ValueError('请提供流水及版本，或明确匹配范围。')
        if match is not None:
            checked = conditions(match)
            # Stream only the columns used by matching; no full ledger or private notes in memory.
            selected = []
            for row in db.execute("""SELECT e.id,e.name,e.amount_minor,e.currency,e.revision,e.category,l.counterparty,
                                      l.entry_type,coalesce(x.kind,l.entry_type) kind,coalesce(x.channel,'') channel
                                      FROM financial_events e JOIN ledger_entries l ON e.id=l.event_id
                                      LEFT JOIN ledger_extensions x ON e.id=x.event_id ORDER BY e.id"""):
                if matches(checked,dict(row)):
                    selected.append(dict(id=row['id'],revision=row['revision'],category=row['category']))
                    if len(selected)>10000:
                        raise ValueError('匹配超过一万笔，请缩小范围后重试。')
            return selected
        if not isinstance(entries,list) or not 1<=len(entries)<=10000:
            raise ValueError('请选择 1 到 10000 笔流水。')
        selected = {}
        for entry in entries:
            if not isinstance(entry,dict) or set(entry)!={'id','revision'}:
                raise ValueError('每笔流水需提供 ID 和版本。')
            uid = label(entry['id'])
            if uid in selected:
                raise ValueError('选择中有重复流水。')
            selected[uid] = integer(entry['revision'],1)
        return [dict(id=uid,revision=rev) for uid,rev in selected.items()]

    def preview_ledger_batch(self,entries=None,match=None):
        with self.store._conn() as db:
            selected = self._batch_selection(db,entries,match)
            sample = selected[:10]
            if entries is not None:
                for item in sample:
                    row = self.store.get_ledger(item['id'])
                    item['category'] = row.get('category') if row else None
            return dict(count=len(selected),sample=sample,token=digest([match,selected]))

    @write
    def batch_update_ledger(self,patch,entries=None,match=None,token=None,remember=False,create_rule=False,*,idempotency_key=None):
        if not isinstance(patch,dict) or not patch or set(patch)-{'category','tags','add_tags','remove_tags','project','exclude_budget','fixed','splits'}:
            raise ValueError('不支持这些批量修改字段。')
        if 'category' in patch:
            text(patch['category'])
        if 'tags' in patch and ('add_tags' in patch or 'remove_tags' in patch):
            raise ValueError('请使用替换标签或增加/移除标签中的一种方式。')
        for field in ('add_tags','remove_tags','tags'):
            values = patch.get(field,[])
            if not isinstance(values,list) or len(values)>100:
                raise ValueError('标签需为数组且最多 100 项。')
            for value in values:
                label(value)
        remember,create_rule = boolean(remember),boolean(create_rule)
        if remember or create_rule:
            label(patch.get('category'))
        if create_rule and match is None:
            raise ValueError('创建规则需要明确匹配条件。')
        with self.store.transaction() as db:
            selected = self._batch_selection(db,entries,match)
            if match is not None and token!=digest([match,selected]):
                raise ValueError('匹配范围已变化，请重新预览。')
            if 'splits' in patch and len(selected)!=1:
                raise ValueError('请一次拆分一笔流水。')
            changes,conflicts,merchants = [],[],{}
            for target in selected:
                uid,revision = target['id'],target['revision']
                row = self.store.get_ledger(uid)
                if not row or row['revision']!=revision:
                    conflicts.append(dict(id=uid,reason='missing' if not row else 'revision'))
                    continue
                # A parent category alone has no effect on a split transaction.
                # Never overwrite the allocation or report a misleading success.
                if row['splits'] and 'category' in patch and 'splits' not in patch:
                    conflicts.append(dict(id=uid,reason='split'))
                    continue
                update = dict(patch)
                if 'add_tags' in update or 'remove_tags' in update:
                    removed = {label(v) for v in update.pop('remove_tags',[])}
                    update['tags'] = [label(v) for v in row['tags']+update.pop('add_tags',[]) if label(v) not in removed]
                if 'tags' in update:
                    update['tags'] = list(dict.fromkeys(label(v) for v in update['tags']))
                if remember:
                    merchant = normalized(row.get('counterparty'))
                    if not merchant:
                        raise ValueError('无商家信息，无法记住此分类。')
                    key = (merchant,row['entry_type'])
                    if key not in merchants:
                        previous = db.execute('SELECT * FROM bill_merchant_preferences WHERE merchant=? AND entry_type=?',key).fetchone()
                        merchants[key] = dict(previous) if previous else None
                        db.execute("""INSERT INTO bill_merchant_preferences (merchant,entry_type,category) VALUES (?,?,?)
                                      ON CONFLICT(merchant,entry_type) DO UPDATE SET category=excluded.category,revision=revision+1""",
                                   (*key,label(update['category'])))
                if not any(row[k]!=v for k,v in update.items()):
                    continue
                saved = self.update_ledger(uid,update,expected_revision=revision)
                changes.append(dict(id=uid,revision=saved['revision'],created_at=saved['created_at'],
                                    before={k:row[k] for k in update}))
            rule_id = self.save_category_rule(category=patch['category'],match=match)['id'] if create_rule else None
            batch_id = str(uuid4())
            state = dict(changes=changes,merchants=[[k,v] for k,v in merchants.items()],rule_id=rule_id)
            if changes or merchants or rule_id:
                db.execute('INSERT INTO bill_organization_batches (batch_id,created_at,updated,changes) VALUES (?,?,?,?)',
                           (batch_id,datetime.now(timezone.utc).isoformat(),len(changes),encode(state)))
            else:
                batch_id = None
            return dict(batch_id=batch_id,updated=len(changes),conflicts=conflicts,rule_id=rule_id)

    def list_ledger_batches(self,limit=20):
        with self.store._conn() as db:
            return [dict(row,undone=bool(row['undone'])) for row in db.execute(
                'SELECT batch_id,created_at,updated,undone FROM bill_organization_batches ORDER BY rowid DESC LIMIT ?',
                (integer(limit,1,100),))]

    @write
    def undo_ledger_batch(self,batch_id,*,idempotency_key=None):
        with self.store.transaction() as db:
            batch = db.execute('SELECT * FROM bill_organization_batches WHERE batch_id=?',(label(batch_id),)).fetchone()
            if not batch or batch['undone']:
                raise ValueError('批次不存在或已经撤销。')
            state = json.loads(batch['changes'])
            restored,conflicts = 0,[]
            for change in state['changes']:
                row = self.store.get_ledger(change['id'])
                if not row or row['revision']!=change['revision'] or row['created_at']!=change['created_at']:
                    conflicts.append(dict(id=change['id'],reason='changed'))
                    continue
                self.update_ledger(change['id'],change['before'],expected_revision=change['revision'])
                restored += 1
            if state['rule_id']:
                result = db.execute('UPDATE bill_category_rules SET retired=1,revision=revision+1 WHERE id=? AND revision=1 AND retired=0',
                                    (state['rule_id'],))
                if not result.rowcount:
                    conflicts.append(dict(id=state['rule_id'],reason='rule_changed'))
            for key,old in state['merchants']:
                if old:
                    result = db.execute("""UPDATE bill_merchant_preferences SET category=?,revision=revision+1
                                           WHERE merchant=? AND entry_type=? AND revision=?""",
                                        (old['category'],*key,old['revision']+1))
                else:
                    result = db.execute('DELETE FROM bill_merchant_preferences WHERE merchant=? AND entry_type=? AND revision=1',key)
                if not result.rowcount:
                    conflicts.append(dict(id=batch_id,reason='preference_changed'))
            db.execute('UPDATE bill_organization_batches SET undone=1 WHERE batch_id=?',(batch_id,))
            return dict(batch_id=batch_id,restored=restored,conflicts=conflicts)

    def organization_summary(self,start=None,end=None,currency=None,basis='consumption'):
        if (start is None)!=(end is None):
            raise ValueError('请同时指定统计起止日期。')
        if currency is not None:
            currency_digits(currency)
        if basis not in ('cash','consumption'):
            raise ValueError('请选择消费或现金流口径。')
        rows = self.list_ledger_between(start,end) if start is not None else self.store.list_ledgers()
        groups = {name:defaultdict(lambda:{'income_minor':0,'expense_minor':0}) for name in ('tag','project')}
        for row in rows:
            if currency and row['currency']!=currency:
                continue
            for part in contributions(row,basis):
                field = part['entry_type']+'_minor'
                for tag in set(row['tags']):
                    groups['tag'][tag,row['currency']][field] += part['amount_minor']
                if part['project']:
                    groups['project'][part['project'],row['currency']][field] += part['amount_minor']
        result = {}
        for name,group in groups.items():
            result[name+'s'] = [{name:key,'currency':code,**{k:str(v) for k,v in item.items()}}
                                for (key,code),item in sorted(group.items())]
        return result
