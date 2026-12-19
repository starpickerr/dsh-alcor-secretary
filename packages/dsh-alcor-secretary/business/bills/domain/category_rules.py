"""Private, local classification. Matching is literal, never SQL or user regex."""
import json
import re
import unicodedata
from uuid import uuid4

from .finance import KINDS, currency_digits, direction, text

# First-run suggestions only. All subsequent catalog changes are user-owned.
_DEFAULTS = {
    'expense': {
        '餐饮': '食堂 外卖 聚餐 饮品 水果', '交通': '公交 地铁 打车 高铁 机票',
        '购物': '数码 服饰 日用品', '居住': '房租 水电 宿舍', '学习': '教材 课程 考试 文具',
        '科研': '服务器 API 软件 实验材料', '娱乐': '游戏 电影 旅行', '订阅': 'AI服务 音乐 视频 云存储',
        '医疗': '就诊 药品', '人情': '礼物 红包', '其他': '',
    },
    'income': {'工作': '工资 奖金 兼职', '补助': '奖学金 津贴', '投资': '利息 分红', '其他收入': ''},
}
_PLATFORM = {
    'expense': {'餐饮美食':'餐饮', '交通出行':'交通', '服饰装扮':'购物/服饰', '医疗健康':'医疗',
                '日用百货':'购物/日用品', '家居家装':'居住', '数码电器':'购物/数码', '文化休闲':'娱乐'},
    'income': {'工资':'工作/工资', '奖金':'工作/奖金','奖学金':'补助/奖学金','利息':'投资/利息'},
}


def encode(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)


def label(value):
    value = text(value)
    if not value or re.search(r'[\x00-\x1f]',value):
        raise ValueError('名称或匹配条件不能为空或包含控制字符。')
    return value


def normalized(value):
    return unicodedata.normalize('NFKC',value or '').strip().casefold()


def seed_categories(db):
    if db.execute('SELECT 1 FROM bill_catalog_versions WHERE version=1').fetchone():
        return
    if not db.execute('INSERT OR IGNORE INTO bill_catalog_versions VALUES (1)').rowcount:
        return
    paths = {}

    def add(kind, path, order):
        if (kind,path) in paths:
            return paths[kind,path]
        parts = path.split('/')
        if len(parts)==2 and all(parts):
            parent = add(kind,parts[0],order)
            name = parts[1]
        else:
            parent,name = None,path
        db.execute("""INSERT OR IGNORE INTO bill_categories
                      (id,entry_type,parent_id,name,path,sort_order,icon,color)
                      VALUES (?,?,?,?,?,?,?,?)""",
                   (str(uuid4()),kind,parent,name,path,order,'tag','#597CA8'))
        paths[kind,path] = db.execute(
            'SELECT id FROM bill_categories WHERE retired=0 AND entry_type=? AND path=? COLLATE NOCASE',
            (kind,path)).fetchone()[0]
        return paths[kind,path]

    for kind, roots in _DEFAULTS.items():
        for rank, (name, children) in enumerate(roots.items()):
            add(kind,name,rank)
            for i, child in enumerate(children.split()):
                add(kind,name+'/'+child,i)
    # Index legacy labels, but do not rewrite any ledger, import or peer revision.
    for kind, path in db.execute("""SELECT DISTINCT l.entry_type,e.category FROM financial_events e
                                   JOIN ledger_entries l ON l.event_id=e.id WHERE e.category<>''"""):
        add(kind,path,1000)


def conditions(match):
    supported = {'merchant','keyword','channel','kind','entry_type','min_minor','max_minor','currency'}
    if not isinstance(match,dict) or not match or set(match)-supported:
        raise ValueError('请选择有效的匹配条件。')
    result = {}
    for key,value in match.items():
        if key in ('min_minor','max_minor'):
            if type(value) is not int or not 0<=value<=2**63-1 or 'currency' not in match:
                raise ValueError('金额条件需要币种及非负最小货币单位整数。')
            result[key] = value
        else:
            result[key] = label(value)
    if 'currency' in result:
        currency_digits(result['currency'])
    if result.get('min_minor',0)>result.get('max_minor',2**63-1):
        raise ValueError('金额下限不得高于上限。')
    if result.get('entry_type','expense') not in ('income','expense') or result.get('kind','expense') not in KINDS:
        raise ValueError('收支方向或交易类型无效。')
    return result


def matches(rule, row):
    for key,value in rule.items():
        if key in ('merchant','keyword'):
            field = 'counterparty' if key=='merchant' else 'name'
            if normalized(value) not in normalized(row.get(field)):
                return False
        elif key in ('min_minor','max_minor'):
            amount = row.get('amount_minor')
            if type(amount) is not int or (amount<value if key=='min_minor' else amount>value):
                return False
        elif row.get(key)!=value:
            return False
    return True


def suggestion(db,payload):
    def result(category,source,conflict=False):
        return dict(category=category,source=source,conflict=conflict)
    if not isinstance(payload,dict):
        raise ValueError('请输入交易信息。')
    if payload.get('category'):
        return result(label(payload['category']),'user')
    kind,entry_type = direction(payload,None)
    if entry_type not in ('income','expense'):
        raise ValueError('请明确收支方向。')
    row = dict(payload,kind=kind,entry_type=entry_type,currency=payload.get('currency') or 'CNY')
    priority, chosen = None,None
    for category,criteria,rank in db.execute("""SELECT category,conditions,priority FROM bill_category_rules
                                             WHERE retired=0 AND enabled=1 ORDER BY priority DESC,id"""):
        if chosen and rank!=priority:
            break
        if matches(json.loads(criteria),row):
            if chosen and chosen!=category:
                return result('','review',True)
            priority,chosen = rank,category
    if chosen:
        return result(chosen,'rule')
    merchant = normalized(row.get('counterparty'))
    if merchant:
        pref = db.execute('SELECT category FROM bill_merchant_preferences WHERE merchant=? AND entry_type=?',
                          (merchant,entry_type)).fetchone()
        if pref:
            return result(pref[0],'history')
    platform = text(row.get('platform_category') or '')
    for source,candidate in [('platform',_PLATFORM[entry_type].get(platform,platform)),('ai',row.get('ai_category'))]:
        if candidate and db.execute("""SELECT 1 FROM bill_categories c LEFT JOIN bill_categories p ON p.id=c.parent_id
                                      WHERE c.path=? AND c.entry_type=? AND c.retired=0 AND c.hidden=0
                                      AND coalesce(p.hidden,0)=0""",(label(candidate),entry_type)).fetchone():
            return result(candidate,source)
    return result('','review')
