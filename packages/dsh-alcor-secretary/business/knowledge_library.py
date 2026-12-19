"""Profile-local metadata, editorial history and scoped, opt-in capture.

The FTS and semantic indexes are derived. Versions use Knowledge's existing
source/asset history; the metadata table never holds another editable original.
"""
from collections import Counter
from difflib import unified_diff
from hashlib import sha256
from uuid import uuid4
import json
import re
import unicodedata

from business.knowledge_index import index_source, tokens
from business.knowledge_graph import index_references, neighbors


TYPES = {
    'study_guide': ('学习/复习指南', r'复习指南|复习提纲|备考指南|study guide'),
    'mistakes': ('学习/错题整理', r'错题整理|错题集|错因分析|错题复盘'),
    'course_note': ('学习/课程笔记', r'课程笔记|课堂笔记|读书笔记|学习笔记|lecture notes'),
    'learning_progress': ('学习/学习进度', r'学习进度|复习进度|学习计划|阶段复盘'),
    'paper_analysis': ('研究/论文分析', r'论文分析|论文精读|文献分析|论文解读|paper analysis'),
    'research_summary': ('研究/研究总结', r'研究总结|研究报告|文献综述|调研报告|实验总结|research summary'),
    'project_design': ('项目/项目设计', r'项目设计|项目方案|产品设计|架构设计'),
    'technical_plan': ('项目/技术方案', r'技术方案|实施方案|系统设计|架构方案|technical design'),
}
SECRET = re.compile(r'-----BEGIN [^\n]*PRIVATE KEY|\b(?:sk|ghp|github_pat)[_-][\w-]{12,}|(?:密码|验证码|密钥|令牌|authorization|password|api[_-]?key|token)\s*[:=：]\s*\S+',re.I)
HEADING = re.compile(r'(?m)^ {0,3}(`{3,}|~{3,}).*$|^ {0,3}(?:(#{1,6})[ \t]+([^\n]{1,200})|((?:第[一二三四五六七八九十百\d]+[章节]|Chapter \d+)\s*[^\n]{0,170}))$',re.I)
SYNONYMS = (('机器学习','machine learning','ml'),('人工智能','artificial intelligence','ai'),
            ('深度学习','deep learning'),('神经网络','neural network'),('自然语言处理','nlp'),
            ('截止日期','截止时间','到期日','deadline'),('复习','备考','温习'),
            ('笔记','讲义','课堂记录'),('文献','论文','paper'),('算法','algorithm'),
            ('研究','科研','research'),('总结','摘要','概述','summary'),('编程','程序设计'))


def digest(value):
    return sha256(value.encode('utf-8')).hexdigest()


def alternatives(query):
    if not query:
        return []
    terms = [query]
    for group in SYNONYMS:
        for term in group:
            if re.search(r'[a-z]',term) and len(term)<=3:
                if query.casefold()!=term:
                    continue
            if term in query.casefold():
                terms.extend(query.casefold().replace(term,other) for other in group if other!=term)
                break
    return list(dict.fromkeys(terms))[:8]


def tag_list(value):
    if not isinstance(value,list) or len(value)>64 or any(
        not isinstance(t,str) or not t.strip() or len(t)>48 or '\x00' in t for t in value):
        raise ValueError('标签应为不超过 64 个短文本。')
    return list(dict.fromkeys(t.strip() for t in value))


def describe(title,pages):
    outline,extract = [],''
    for page,body in pages:
        if len(extract)<24000:
            extract += '\n'+body[:24000-len(extract)]
        if len(outline)<500:
            fence = None
            for match in HEADING.finditer(body):
                if match[1]:
                    if not fence: fence=match[1]
                    elif match[1].startswith(fence): fence=None
                elif not fence:
                    outline.append(dict(title=(match[3] or match[4]).strip(),page=page,start=match.start(),level=len(match[2] or '#')))
                    if len(outline)==500: break
    lines=[line.strip(' #\t*-') for line in extract.splitlines() if line.strip() and not line.startswith(('#','```'))]
    summary=' '.join(lines)[:220]
    words = Counter(word for word in tokens(title+' '+title+' '+extract,query=True) if len(word)>=2 and word not in {'以及','一个','可以','需要','the','is','of','and','to','for','in'})
    return dict(summary=summary,keywords=[word for word,_ in words.most_common(10)],outline=outline)


def protect_folder(db,path,workspace):
    """Keep empty private paths out of unscoped replication, even after deleting the last document."""
    while path and workspace:
        db.execute('INSERT OR IGNORE INTO private_library_folders VALUES(?)',(path,))
        db.execute('INSERT OR IGNORE INTO library_folder_scope VALUES(?,?)',(path,workspace))
        path=path.rpartition('/')[0]


def initialize(library):
    db=library.db
    with db:
        db.execute("""CREATE TABLE IF NOT EXISTS library_metadata (
            source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
            workspace TEXT NOT NULL, topic TEXT, body_hash TEXT NOT NULL, data TEXT NOT NULL)""")
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS library_topics ON library_metadata(workspace,topic) WHERE topic IS NOT NULL")
        db.execute("CREATE INDEX IF NOT EXISTS library_duplicates ON library_metadata(body_hash)")
        db.execute("""CREATE TABLE IF NOT EXISTS library_capture_receipts (
            id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, source_id TEXT REFERENCES sources(id) ON DELETE SET NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS library_copies (
            original TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
            workspace TEXT NOT NULL, copy TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
            PRIMARY KEY(original,workspace))""")
        db.execute("CREATE TABLE IF NOT EXISTS private_library_folders(path TEXT PRIMARY KEY)")
        db.execute("CREATE TABLE IF NOT EXISTS library_folder_scope(path TEXT,workspace TEXT,PRIMARY KEY(path,workspace))")
        for path,workspace in db.execute("""SELECT DISTINCT s.collection,m.workspace FROM sources s
                JOIN library_metadata m ON s.id=m.source_id WHERE m.workspace<>'' AND s.collection<>''"""):
            protect_folder(db,path,workspace)
        db.create_function("current_library_scope",0,lambda:library.workspace)
        db.create_function("current_library_actor",0,lambda:library.actor)
        # Apply visibility before both lexical and dense ranking, never filter only after LIMIT.
        db.execute("""CREATE TEMP VIEW permitted_sources AS
            SELECT s.* FROM sources s LEFT JOIN library_metadata m ON s.id=m.source_id
            WHERE (current_library_actor()='owner' AND current_library_scope()='') OR m.workspace=current_library_scope()
               OR (coalesce(m.workspace,'')='' AND current_library_actor()='owner')""")
        for (uid,) in db.execute("SELECT id FROM sources WHERE id NOT IN (SELECT source_id FROM library_metadata)").fetchall():
            update(library,uid,{},kind='legacy')


        # Older builds resolved title-only references without a workspace join.
        # Do not silently redirect those links: unlink and allow a local resolution.
        db.execute("""UPDATE document_refs AS r SET target_id=NULL WHERE EXISTS(
          SELECT 1 FROM library_metadata a JOIN library_metadata b ON b.source_id=r.target_id
          WHERE a.source_id=r.source_id AND b.workspace<>'' AND a.workspace<>b.workspace)""")


def guard_tree(lib,path):
    if not lib.workspace:
        return
    # Folders are shared paths. A scoped rename or recursive delete must not
    # mutate a different workspace through an identical path or a descendant.
    if lib.db.execute("""SELECT 1 FROM library_folder_scope f WHERE f.workspace<>?
        AND (f.path=? OR substr(f.path,1,length(?)+1)=?||'/')
        AND EXISTS(SELECT 1 FROM library_folders WHERE path=f.path OR substr(path,1,length(f.path)+1)=f.path||'/')
        LIMIT 1""",(lib.workspace,path,path,path)).fetchone():
        raise ValueError('目录范围已变化，请刷新后重试。')


def metadata(db,uid):
    row=db.execute('SELECT data FROM library_metadata WHERE source_id=?',(uid,)).fetchone()
    return json.loads(row[0]) if row else {}


def update(library,uid,args,*,kind=None,restored=None):
    db=library.db
    source=db.execute('SELECT * FROM sources WHERE id=?',(uid,)).fetchone()
    old=db.execute('SELECT * FROM library_metadata WHERE source_id=?',(uid,)).fetchone()
    workspace=old['workspace'] if old else library.workspace
    protect_folder(db,source['collection'],workspace)
    data=json.loads(old['data']) if old else {}
    if restored is not None:
        data={k:restored[k] for k in ('tags','references') if k in restored}
    if 'tags' in args:
        data['tags']=tag_list(args['tags'])
    data.setdefault('tags',[])
    if 'source_ids' in args:
        ids=args['source_ids']
        if not isinstance(ids,list) or len(ids)>80 or any(not isinstance(i,str) or not i or len(i)>80 or i==uid for i in ids):
            raise ValueError('关联资料列表无效。')
        refs={}
        for link in ids:
            row=db.execute("""SELECT s.revision FROM permitted_sources s JOIN library_metadata m ON s.id=m.source_id
                WHERE s.id=? AND s.archived=0 AND m.workspace IN ('',?)""",(link,workspace)).fetchone()
            if not row:
                raise ValueError('原资料不存在或已归档。')
            refs[link]=row[0]
        data['references']=refs
    data.setdefault('references',{})
    body_hash=source['asset_hash'] or digest(source['note'] or source['url'])
    if not old or old['body_hash']!=body_hash or restored is not None or kind=='edit':
        data.update(describe(source['title'],db.execute('SELECT page,body FROM library_pages WHERE source_id=? ORDER BY page',(uid,))))
    provenance=dict(kind=kind or library.actor,at=source['updated'])
    if library.session and workspace==library.workspace:
        provenance['sessionId']=library.session
    if restored:
        provenance['restoredFrom']=restored['revision']
    if library.capture_kind:
        data['artifact']=library.capture_kind
    elif old and old['topic'] and kind in ('edit','restore_version','restore'):
        # A later move or tag change must not make a human revision writable again.
        data['manual_revision']=True
    data.update(provenance=provenance, workspace=bool(workspace))
    db.execute("""INSERT INTO library_metadata VALUES(?,?,?,?,?)
        ON CONFLICT(source_id) DO UPDATE SET body_hash=excluded.body_hash,data=excluded.data""",
        (uid,workspace,library.topic,body_hash,json.dumps(data,ensure_ascii=False)))
    db.execute("DELETE FROM document_refs WHERE source_id=? AND target_key LIKE 'origin:%'",(uid,))
    db.executemany("""INSERT INTO document_refs(source_id,target_key,target_id)
        SELECT ?,?,id FROM permitted_sources WHERE id=?""",[(uid,'origin:'+i,i) for i in data['references']])


def visible_links(lib,source,offset=0,limit=25):
    result=neighbors(lib.db,source,offset,limit)
    if lib.workspace:
        for direction in ('outgoing','incoming'):
            result[direction]=[row for row in result[direction] if lib.visible(row['id'])]
    return result


def version(lib,source,number):
    if type(number) is not int or number<1:
        raise ValueError('版本无效。')
    if number==source['revision']:
        return source
    row=lib.db.execute('SELECT metadata FROM history WHERE source_id=? AND revision=?',(source['id'],number)).fetchone()
    if not row:
        raise ValueError('此历史版本不存在。')
    prior=json.loads(row[0])
    prior.setdefault('asset_hash',source['asset_hash'])
    return prior


def versions(lib,source):
    keys=('revision','title','updated','archived','collection','tags','provenance')
    def item(row):
        return {**{k:row.get(k) for k in keys},'current':row['revision']==source['revision']}
    return dict(items=[item(source)]+[item(json.loads(row[0])) for row in lib.db.execute(
        'SELECT metadata FROM history WHERE source_id=? ORDER BY revision DESC',(source['id'],))])


def diff(lib,source,args):
    before=version(lib,source,args.get('from'))
    after=version(lib,source,args.get('to',source['revision']))
    def lines(row):
        fields=['标题：'+row['title'],'目录：'+row['collection'],'标签：'+'、'.join(row.get('tags',[])),'链接：'+row['url'],row['note']]
        if row.get('asset_hash'):
            page=args.get('page')
            if page is not None and (type(page) is not int or page<1):
                raise ValueError('页码无效。')
            fields.extend(r[0] for r in lib.db.execute(
                'SELECT body FROM asset_pages WHERE hash=? AND (? IS NULL OR page=?) ORDER BY page',(row['asset_hash'],page,page)))
        return ('\n'.join(fields)).splitlines()
    result=[];size=0
    for line in unified_diff(lines(before),lines(after),fromfile=str(before['revision']),tofile=str(after['revision']),lineterm=''):
        size+=len(line)+1
        result.append(line)
        if size>64000:break
    return {'from':before['revision'],'to':after['revision'],'text':'\n'.join(result)[:64000],'truncated':size>64000}


def checkpoint(lib,source):
    lib.db.execute('INSERT INTO history VALUES(?,?,?)',(source['id'],source['revision'],json.dumps(source,ensure_ascii=False)))


def restore_version(lib,source,args):
    db=lib.db
    with db:
        db.execute('BEGIN IMMEDIATE')
        if type(args.get('revision')) is not int or args['revision']!=lib.header(source['id'])['revision'] or args['revision']!=source['revision']:
            raise ValueError('资料已变化，请刷新后重试。')
        old=version(lib,source,args.get('version'))
        if source['revision']==old['revision']:return source
        checkpoint(lib,source)
        keys=('title','note','kind','url','filename','asset_hash','page_count','index_notice','collection')
        if old.get('collection'):
            db.execute('INSERT OR IGNORE INTO library_folders VALUES(?)',(old['collection'],))
        db.execute('UPDATE sources SET '+','.join(k+'=?' for k in keys)+
            ",revision=revision+1,updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",
            [old.get(k,source[k]) for k in keys]+[source['id']])
        index_references(db,source['id'],source['title'])
        update(lib,source['id'],{},kind='restore_version',restored=old)
        index_source(db,source['id'])
    lib.semantic.wake.set()
    return lib.header(source['id'])


def batch(lib,args):
    action=args.get('action')
    items=args.get('items')
    if (action not in ('archive','restore','move','set_tags','add_tags') or not isinstance(items,list)
            or not 1<=len(items)<=500 or any(not isinstance(r,dict) or not isinstance(r.get('id'),str)
            or type(r.get('revision')) is not int for r in items) or len({r['id'] for r in items})!=len(items)):
        raise ValueError('请选择 1 至 500 份不同的资料并提供当前版本。')
    db=lib.db
    with db:
        db.execute('BEGIN IMMEDIATE')
        if action=='move':
            collection=args.get('collection')
            if not isinstance(collection,str) or len(collection)>100:raise ValueError('请选择文件夹。')
            lib.require_folder(collection)
        for item in items:
            source=lib.header(item['id'])
            if source['revision']!=item['revision'] or bool(source['archived'])!=(action=='restore'):
                raise ValueError('资料已变化，整批操作未执行。')
            checkpoint(lib,source)
            db.execute("""UPDATE sources SET archived=?,collection=?,revision=revision+1,
                updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?""",
                (action=='archive',collection if action=='move' else source['collection'],source['id']))
            changes={}
            if action in ('set_tags','add_tags'):
                tags=tag_list(args.get('tags'))
                changes['tags']=tags if action=='set_tags' else list(dict.fromkeys(source.get('tags',[])+tags))
            update(lib,source['id'],changes,kind=action)
    return dict(updated=len(items),items=[lib.header(item['id']) for item in items])


def compact_review(text):
    # Short reviews may have no heading, blank lines or Markdown bullets.
    # Require both diagnosis and correction, not merely a multi-line reply.
    return (re.search(r'(?m)^[ \t]*(?:误区|常见误区|错误|错因|易错点)[：:]\s*\S',text)
            and re.search(r'(?m)^[ \t]*(?:修正|修正方法|纠正|改正|正确做法|正确解法)[：:]\s*\S',text))


def manual_candidate(lib,kind,title,topic):
    # Only authored notes with an explicit artifact heading qualify. A lecture,
    # PDF, exam scope or exercise is evidence, never an editable output target.
    def canonical(text):
        return re.sub(r'[^\w]+','',unicodedata.normalize('NFKC',text).casefold())
    key=canonical(title)
    wanted=canonical(topic) if topic else ''
    pattern=TYPES[kind][1]
    matches=[]
    for row in lib.db.execute("""SELECT s.id,s.title,s.revision FROM permitted_sources s
            JOIN library_metadata m ON m.source_id=s.id WHERE m.workspace=? AND m.topic IS NULL
            AND s.kind='note' AND s.archived=0""",(lib.workspace,)):
        # A namespace may be separated by an explicit delimiter. Never match
        # by arbitrary suffix ('高级算法' is not the course '算法').
        plain=re.sub(r'^(?:【[^】]{1,32}】|\[[^\]]{1,32}\])\s*','',row['title'])
        names={canonical(plain),canonical(re.split(r'\s*[·｜|：:—]\s*|\s+-\s+',plain)[-1])}
        def exact(name):
            label=re.search(pattern,name,re.I)
            if not label or label.end()!=len(name):
                return False
            subject=re.sub(r'(?:期末|期中|课程|考试)$','',name[:label.start()])
            return name==key or bool(wanted and subject and subject==wanted)
        if any(exact(name) for name in names):
            matches.append(dict(row))
            if len(matches)>1:
                return dict(saved=False,reason='ambiguous')
    if matches:
        return dict(saved=False,reason='confirmation_required',page=1,**matches[0])


def artifact_title(text,kind,topic):
    """Prefer a real document heading, never promote a chat sentence or chapter."""
    def usable(value):
        return (0<len(value)<=100 and not re.search(r'[。！？!?；;，,]|\.$',value)
                and not re.match(r'^(?:第[一二三四五六七八九十百\d]+[章节目]|[一二三四五六七八九十百\d]+[.、．)）]|[（(][一二三四五六七八九十百\d]+[）)])',value)
                and not re.match(r'^(?:好的|当然|下面|以下|这里|我(?:已|会|将|们)|已经|已(?:读|阅|完成|整理|核对|查|检索|生成)|正在|进度|考试范围$|目录$|概述$|引言$)',value))
    fence=None
    plain=''
    for line in text.splitlines()[:32]:
        line=line.strip()
        marker=re.match(r'^(`{3,}|~{3,})',line)
        if marker:
            if not fence:fence=marker[0]
            elif marker[0].startswith(fence):fence=None
            continue
        if fence or not line:continue
        if line.startswith('##'):break
        if line.startswith('# '):
            heading=line.strip('# *\t')
            if usable(heading):return heading
        elif not plain and kind in TYPES:
            candidate=line.strip('* \t')
            if usable(candidate) and re.search('(?:'+TYPES[kind][1]+')$',candidate,re.I):
                plain=candidate
    if plain or kind not in TYPES:return plain
    label=TYPES[kind][0].rsplit('/',1)[-1]
    subject=topic.strip() if isinstance(topic,str) and usable(topic.strip()) else ''
    return subject if subject.endswith(label) else subject[:100-len(label)]+label


def capture(lib,args,key):
    """Persist finished artifacts only, never raw conversations or ambiguous matches."""
    if not key or not isinstance(key,str) or len(key)>256:
        raise ValueError('归档需要稳定的请求标识。')
    text=args.get('text','')
    if not isinstance(text,str) or not 60<=len(text.strip())<=64000 or SECRET.search(text):
        return dict(saved=False,reason='not_artifact')
    kind=args.get('kind')
    title=(args.get('title') or artifact_title(text,kind,args.get('topic')))[:100]
    kind=kind or next((k for k,(_,pattern) in TYPES.items() if re.search(pattern,title,re.I)),None)
    compact=kind=='mistakes' and compact_review(text)
    if compact and not args.get('title') and not args.get('topic') and title==TYPES[kind][0].rsplit('/',1)[-1]:
        first=next(line for line in text.splitlines() if line.strip())
        title='错题复盘 · '+re.split(r'[:：]',first,1)[-1].strip()[:40]
    if kind not in TYPES or not title or SECRET.search(title) or not (compact or re.search(r'\n\s*(?:#|[-*]|\d+[.、])|\n\s*\n',text)):
        return dict(saved=False,reason='not_artifact')
    collection,_=TYPES[kind]
    topic=args.get('topic') or re.sub(r'[ ·：:－—-]*(?:更新版|修订版|第\d+版|v\d+(?:\.\d+)*)$','',title,flags=re.I)
    if not isinstance(topic,str) or not topic.strip():
        raise ValueError('归档主题无效。')
    lib.topic=digest(kind+':'+unicodedata.normalize('NFKC',topic).casefold().strip())
    db=lib.db
    receipt=digest(lib.workspace+':'+key)
    fingerprint=digest(json.dumps(args,sort_keys=True,ensure_ascii=False))
    def result(row,changed=False):
        return dict(saved=True,id=row['id'],title=row['title'],revision=row['revision'],collection=row['collection'],
                    updated=changed,page=1)
    prior=db.execute('SELECT fingerprint,source_id FROM library_capture_receipts WHERE id=?',(receipt,)).fetchone()
    if prior:
        if prior[0]!=fingerprint or not prior[1]:
            raise ValueError('该归档请求已处理或资料已删除。')
        return result(lib.header(prior[1]))
    existing=db.execute("""SELECT source_id FROM library_metadata WHERE workspace=? AND topic=?""",
                        (lib.workspace,lib.topic)).fetchone()
    if not existing:
        conflict=manual_candidate(lib,kind,title,args.get('topic'))
        if conflict:
            return conflict
    if args.get('updateExisting') is True:
        if not args.get('topic'):
            candidates=db.execute('''SELECT source_id,topic FROM library_metadata m
                JOIN permitted_sources s ON s.id=m.source_id WHERE workspace=? AND s.archived=0
                AND topic IS NOT NULL AND json_extract(data,'$.artifact')=? LIMIT 2''',(lib.workspace,kind)).fetchall()
            if len(candidates)!=1:
                return dict(saved=False,reason='ambiguous' if candidates else 'not_found')
            existing=candidates[0]
            lib.topic=existing[1]
        elif not existing:
            return dict(saved=False,reason='not_found')
    fields=dict(title=title,text=text)
    for k in ('source_ids','tags','url'):
        if k in args:
            fields[k]=args[k]
    lib.capture_kind=kind
    if existing:
        row=lib.header(existing[0])
        if args.get('updateExisting') and not args.get('title'):
            fields['title']=row['title']
        if 'source_ids' in fields:
            ids=fields['source_ids']
            if not isinstance(ids,list) or any(not isinstance(i,str) for i in ids):
                raise ValueError('关联资料列表无效。')
            fields['source_ids']=list(dict.fromkeys(i for i in ids if i!=row['id']))
            if not fields['source_ids']:
                fields.pop('source_ids')
        if row['archived']:
            return dict(saved=False,reason='archived')
        if row['note']==text and all(k not in args or row.get(k)==args[k] for k in ('tags','url')) and ('source_ids' not in fields or set(fields['source_ids'])==set(row.get('references',{}))):
            return result(row)
        if row.get('manual_revision') or (row['provenance']['kind'] not in TYPES and row['provenance']['kind'] not in ('move','move_folder','add_tags','set_tags')):
            return dict(saved=False,reason='confirmation_required',id=row['id'],title=row['title'],revision=row['revision'],page=1)
        fields.update(id=row['id'],revision=row['revision'])
        row=lib._invoke('edit',fields,None)
    else:
        same=db.execute('SELECT source_id FROM library_metadata WHERE workspace=? AND body_hash=? LIMIT 1',
                        (lib.workspace,digest(text))).fetchone()
        if same:
            row=lib.header(same[0])
            return dict(saved=False,reason='archived') if row['archived'] else result(row)
        fields.update(collection=collection)
        row=lib.save(fields,'capture:'+receipt,False)
    with db:
        db.execute('INSERT INTO library_capture_receipts VALUES(?,?,?)',(receipt,fingerprint,row['id']))
    return result(row,bool(existing))


def info(lib,source):
    uid=source['id']
    data={k:source.get(k) for k in ('tags','outline','summary','keywords','provenance','references')}
    data['links']=visible_links(lib,uid)
    related=[];warnings=[]
    for target,revision in source.get('references',{}).items():
        current=lib.db.execute('SELECT revision,title,archived FROM permitted_sources WHERE id=?',(target,)).fetchone()
        if current and current[0]!=revision:
            warnings.append(dict(kind='source_updated',message='原资料已更新，请检查引用。',id=target,title=current[1]))
        elif not current:
            warnings.append(dict(kind='outdated',message='原资料已不可用，请核对。'))
    body_hash=source['asset_hash'] or digest(source['note'] or source['url'])
    candidates=lib.db.execute("""SELECT s.id,s.title,s.revision,m.data,m.body_hash FROM permitted_sources s
        JOIN library_metadata m ON s.id=m.source_id WHERE s.archived=0 AND s.id<>?
        ORDER BY m.body_hash=? DESC,s.title=? DESC,s.updated DESC LIMIT 500""",(uid,body_hash,source['title']))
    keys=set(data.get('keywords') or [])|set(data.get('tags') or [])
    for other in candidates:
        meta=json.loads(other['data'])
        overlap=keys&(set(meta.get('keywords',[]))|set(meta.get('tags',[])))
        duplicate=other['body_hash']==body_hash and bool(source['note'].strip() or source['url'] or source['asset_hash'])
        similar=other['title']==source['title'] or len(overlap)>=5
        if not (duplicate or similar or overlap or other['id'] in source.get('references',{})):
            continue
        target=dict(id=other['id'],title=other['title'],revision=other['revision'])
        if duplicate or similar:
            text='内容相同' if duplicate else '标题或关键词相似，请核对版本'
            warnings.append(dict(target,kind='duplicate' if duplicate else 'similar',message=text))
            left,right=source.get('summary',''),meta.get('summary','')
            if not duplicate and other['title']==source['title'] and left and right and (
                set(re.findall(r'\d+(?:\.\d+)?',left))!=set(re.findall(r'\d+(?:\.\d+)?',right))
                or bool(re.search(r'不允许|禁止|不可',left))!=bool(re.search(r'不允许|禁止|不可',right))):
                warnings.append(dict(target,kind='conflict',message='同名资料的数字或约束可能有冲突，请对照原文。'))
        reason='内容相同' if duplicate else '共同关键词：'+'、'.join(sorted(overlap)[:3]) if overlap else '关联资料'
        related.append((int(duplicate)*100+int(similar)*10+len(overlap),dict(target,reason=reason)))
    data['related']=[row for _,row in sorted(related,key=lambda pair:-pair[0])[:8]]
    data['warnings']=warnings[:40]
    return data


def search_metadata(lib,args):
    from business.knowledge import string,integer
    query=string(args.get('query',''),240,'搜索词')
    terms=alternatives(query)
    scope=args.get('scope','all')
    offset=integer(args.get('offset',0),0,2**31-1)
    limit=integer(args.get('limit',25),1,50)
    archived=args.get('archived',False)
    if type(archived) is not bool:raise ValueError('归档筛选无效。')
    collection=args.get('collection')
    tag=args.get('tag')
    if scope not in ('all','title','summary','passage','chapter','fulltext','folder'):
        raise ValueError('搜索范围无效。')
    params=[archived];clauses=['s.archived=?']
    if collection is not None:
        clauses.append('s.collection=?');params.append(string(collection,100,'资料集'))
    if tag:
        clauses.append("EXISTS(SELECT 1 FROM json_each(m.data,'$.tags') WHERE value=?)")
        params.append(string(tag,48,'标签',True))
    if query and scope in ('all','fulltext','passage'):
        args={k:v for k,v in args.items() if k not in ('scope','tag','offset','limit')}
        matches=[]
        for start in range(0,200,50):
            page=lib.search(dict(args,offset=start,limit=50))
            matches.extend(row for row in page['items'] if (not tag or tag in row['tags']) and (scope=='all' or row['section']=='page'))
            if page['next_offset'] is None:break
    else:
        matches=[]
        for row in lib.db.execute("""SELECT s.id,s.title,s.kind,s.revision,s.updated,s.collection,s.archived,m.data
                FROM permitted_sources s JOIN library_metadata m ON s.id=m.source_id WHERE """+
                ' AND '.join(clauses)+' ORDER BY s.updated DESC,s.id',params):
            data=json.loads(row['data'])
            fields={'summary':data['summary'],'title':row['title'],'folder':row['collection']}
            chapters=data['outline'] if scope=='chapter' else [dict(title=fields.get(scope,''),page=1,start=0)]
            for entry in chapters:
                if terms and not any(term.casefold() in entry['title'].casefold() for term in terms): continue
                hit=dict(row);del hit['data']
                matches.append(dict(hit,**{k:data[k] for k in ('summary','keywords','tags','workspace','provenance')},
                    chapter=entry['title'] if scope=='chapter' else '',start=entry['start'],stop=entry['start']+len(entry['title']),
                    page=entry['page'],snippet=entry['title'] or data['summary']))
                if args.get('grouped'):break
            if len(matches)>offset+limit: break
    return dict(items=matches[offset:offset+limit],next_offset=offset+limit if len(matches)>offset+limit else None)


def resolve_references(lib,args):
    """A single scoped read. No original bytes, body, provenance or URLs leave SQLite."""
    items=args.get('items')
    if set(args)!={'items'} or not isinstance(items,list) or len(items)>25:
        raise ValueError('每次最多核对 25 条引用。')
    for ref in items:
        if (not isinstance(ref,dict) or set(ref)!={'id','revision','page'}
                or not isinstance(ref['id'],str) or not 0<len(ref['id'])<=80
                or any(type(ref[k]) is not int or not 1<=ref[k]<=2**53-1 for k in ('revision','page'))):
            raise ValueError('请提供准确的资料编号、版本和页码。')
    rows=lib.db.execute("""
        WITH requested AS (
            SELECT key AS pos,json_extract(value,'$.id') AS id,
                   json_extract(value,'$.revision') AS rev,json_extract(value,'$.page') AS page
              FROM json_each(?)
        ), visible AS (
            SELECT r.pos,s.id,r.rev AS revision,r.page,
                CASE WHEN s.revision=r.rev THEN s.title ELSE json_extract(h.metadata,'$.title') END AS title,
                CASE WHEN s.revision=r.rev THEN s.kind ELSE json_extract(h.metadata,'$.kind') END AS kind,
                CASE WHEN s.revision=r.rev THEN s.page_count ELSE json_extract(h.metadata,'$.page_count') END AS pages,
                CASE WHEN s.revision=r.rev OR json_type(h.metadata,'$.asset_hash') IS NULL THEN s.asset_hash
                     ELSE json_extract(h.metadata,'$.asset_hash') END AS asset
            FROM requested r JOIN permitted_sources s ON s.id=r.id AND s.archived=0
            LEFT JOIN history h ON h.source_id=s.id AND h.revision=r.rev AND s.revision<>r.rev
            WHERE s.revision=r.rev OR (s.revision>r.rev AND h.revision IS NOT NULL
                AND coalesce(json_extract(h.metadata,'$.archived'),0)=0)
        )
        SELECT id,revision,page,title,kind FROM visible v
        WHERE v.page<=v.pages AND ((v.asset IS NULL AND v.page=1 AND v.kind IN ('web','note'))
            OR EXISTS(SELECT 1 FROM asset_pages p WHERE p.hash=v.asset AND p.page=v.page))
        ORDER BY pos
        """,(json.dumps(items),))
    return {'items':[dict(row) for row in rows]}

def copy_to_workspace(lib,args):
    """An explicit owner copy shares immutable blobs, never editable identity or permissions."""
    if set(args)!={'id','revision'} or type(args['revision']) is not int:
        raise ValueError('请指定旧资料和准确版本。')
    db=lib.db
    with db:
        db.execute('BEGIN IMMEDIATE')
        old=lib.header(args['id'])
        if old.get('workspace') is not False or old['archived'] or old['revision']!=args['revision']:
            raise ValueError('仅可复制未归档且版本一致的旧资料。')
        prior=db.execute("""SELECT copy FROM library_copies WHERE original=? AND workspace=?""",
                         (old['id'],lib.workspace)).fetchone()
        if not prior:
            prior=db.execute("""SELECT s.id FROM sources s JOIN library_metadata m ON m.source_id=s.id
                WHERE m.workspace=? AND s.kind=? AND s.title=? AND s.note=? AND s.url=?
                AND s.filename=? AND s.asset_hash IS ? ORDER BY s.archived,s.updated DESC LIMIT 1""",
                (lib.workspace,old['kind'],old['title'],old['note'],old['url'],old['filename'],old['asset_hash'])).fetchone()
        uid=prior[0] if prior else str(uuid4())
        if not prior:
            db.execute("""INSERT INTO sources(id,title,kind,note,url,filename,asset_hash,page_count,index_notice,collection)
                SELECT ?,title,kind,note,url,filename,asset_hash,page_count,index_notice,collection FROM sources WHERE id=?""",
                (uid,old['id']))
            update(lib,uid,dict(tags=old.get('tags',[])),kind='owner_copy')
            index_source(db,uid)
            index_references(db,uid)
        target=lib.header(uid)
        if not target.get('workspace') or target['archived']:
            raise ValueError('工作区已有归档副本，请先恢复。')
        db.execute('INSERT OR IGNORE INTO library_copies VALUES(?,?,?)',(old['id'],lib.workspace,uid))
    if not prior:
        lib.semantic.wake.set()
    return dict(id=uid,title=target['title'],revision=target['revision'],kind=target['kind'],
                collection=target['collection'],copied=not prior,existing=bool(prior))
