"""Alcor-only task trees. Never persist an EventKit parent snapshot or write a child to Apple."""
from collections import defaultdict
from datetime import datetime, timezone
import json
from uuid import uuid4

from business.apple_provider import digest, STALE
from business.tasks.domain.service import TodoService


class AppleSubtasks:
    def __init__(self, sources):
        self.sources = sources
        self.db = sources.db

    def hierarchy(self, group):
        key = 'eventkit:hierarchy:'+self.sources.mode('tasks')+':'+group
        row = self.db.execute('SELECT document FROM settings WHERE key=?',(key,)).fetchone()
        return key, json.loads(row[0]) if row else {}

    def identity(self, root_id):
        return digest(self.sources.handles[root_id][2]['reminder_id'])

    def join(self, roots):
        groups = defaultdict(dict)
        for root in roots:
            groups[root['category_id']][self.identity(root['id'])] = root
            root['can_add_subtask'] = True
        rows = [row for root in roots for row in self.project(root,self.load(root['id']))]
        for group, items in groups.items():
            _, edges = self.hierarchy(group)
            for child,(parent,order) in edges.items():
                if child not in items or parent not in items:
                    continue
                row, owner = items[child],items[parent]
                row.update(parent_id=owner['id'],sort_order=order)
                owner['subtask_count'] += 1
                owner['progress_total'] += 1
                owner['progress_completed'] += int(row['status']=='completed')
                owner['progress_percent'] = round(100*owner['progress_completed']/owner['progress_total'])
        return rows

    def key(self, root_id):
        _, group, where = self.sources.handles[root_id]
        return 'eventkit:children:' + digest([self.sources.mode('tasks'), group, where['reminder_id']])

    def load(self, root_id):
        row = self.db.execute('SELECT document FROM settings WHERE key=?', (self.key(root_id),)).fetchone()
        return json.loads(row[0]) if row else {}

    def save(self, root_id, tree, operation):
        if not isinstance(operation, str) or not operation:
            raise ValueError('子事务操作需要唯一标识。')
        key = self.key(root_id)
        with self.db:
            if not self.db.execute('INSERT OR IGNORE INTO settings VALUES (?,?)',
                                   ('eventkit:op:'+digest(operation), json.dumps(digest(key)))).rowcount:
                raise ValueError('此操作已提交过，请刷新核对结果。')
            if tree:
                self.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', (key, json.dumps(tree)))
            else:
                self.db.execute('DELETE FROM settings WHERE key=?', (key,))

    def handle(self, root_id, item):
        return 'ek:' + digest(['subtask', root_id, item])

    def project(self, root, tree):
        children = defaultdict(list)
        ids = {None:root['id']}
        for key, item in tree.items():
            children[item['parent']].append(item)
            ids[key] = self.handle(root['id'], item)
        rows = [root]
        for key, item in tree.items():
            uid = ids[key]
            self.sources.handles[uid] = ('subtask', root['id'], key)
            if len(self.sources.handles)>50000:
                self.sources.handles.popitem(last=False)
            rows.append(dict(item, id=uid, parent_id=ids[item['parent']], source_type='alcor_subtask',
                             category_id=root['category_id'], list_name=root.get('list_name',''),
                             can_add_subtask=True, apple=dict(root['apple']), tags=json.loads(item['tags'])))
        for key, row in zip([None, *tree], rows):
            total = len(children[key])
            done = sum(c['status']=='completed' for c in children[key])
            row.update(subtask_count=total, progress_completed=done, progress_total=total,
                       progress_percent=round(100*done/total) if total else 0)
        return rows

    def is_child(self, uid):
        return self.sources.handles.get(uid, (None,))[0]=='subtask'

    def resolve(self, uid, write=True):
        child = self.is_child(uid)
        _, root_id, key = self.sources.handles[uid] if child else (None, uid, None)
        row, group, _ = self.sources.current('tasks', root_id, write)
        tree = self.load(root_id)
        if child and (key not in tree or self.handle(root_id,tree[key])!=uid):
            raise ValueError(STALE)
        access = self.sources.selected('tasks')[self.sources.handles[root_id][1]]['access']
        root = self.sources.remember('tasks', row, access=='write' and group['writable'])
        return root, tree, key

    def invoke(self, method, args, operation, reminders):
        adding = method=='add_subtask'
        uid = args['parent_id' if adding else 'todo_id']
        root, tree, key = self.resolve(uid, method!='get_todo')
        if method=='get_todo':
            return next(row for row in self.project(root,tree) if row['id']==uid)
        if reminders and any(reminders.values()):
            raise ValueError('子事务暂不支持消息通道提醒。')
        now = datetime.now(timezone.utc).isoformat()
        if adding or method=='update_todo':
            patch = args['payload']
            if (not isinstance(patch,dict) or patch.get('category_id',root['category_id'])!=root['category_id']
                    or patch.get('alarms') or patch.get('url') or patch.get('remind_at') or patch.get('parent_id')):
                raise ValueError('子事务不支持移动、链接或独立提醒。')
            if adding and root['repeat_frequency']!='none':
                raise ValueError('重复事务不支持子事务。')
            fields = TodoService._validate_todo(patch, None if adding else tree[key])
            if fields['repeat_frequency']!='none':
                raise ValueError('子事务不支持重复。')
            if adding:
                fields.update(id=str(uuid4()), parent=key, status='todo', created_at=now)
                key = fields['id']
            tree[key] = fields
        elif method in ('complete_todo','change_todo_status'):
            status = args.get('status') if method=='change_todo_status' else (
                'completed' if args.get('completed',True) is True else 'todo' if args.get('completed') is False else None)
            if status not in ('todo','completed'):
                raise ValueError('请指定完成状态。')
            tree[key].update(status=status,completed_at=now if status=='completed' else None)
        else:
            raise ValueError('此操作不适用于子事务。')
        tree[key]['updated_at'] = now
        self.save(root['id'],tree,operation)
        saved = self.handle(root['id'],tree[key])
        return next(row for row in self.project(root,tree) if row['id']==saved)

    def delete(self, uid, operation, snapshot):
        root, tree, key = self.resolve(uid)
        if any(c['parent']==key for c in tree.values()):
            raise ValueError('请先处理下级子事务。')
        proof = digest(['local_subtask',operation,uid,tree[key]])
        if snapshot is None:
            return dict(id=uid, operation_id=operation, snapshot=proof, scope='this', local_subtask=True,
                        targets=[dict(id=uid,title=tree[key]['title'])])
        if proof!=snapshot:
            raise ValueError(STALE)
        del tree[key]
        self.save(root['id'], tree, operation)
        self.sources.handles.pop(uid,None)
        return dict(deleted=True,status='deleted')
