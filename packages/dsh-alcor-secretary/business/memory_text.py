"""Small local signals, not instructions. Never parse document bodies or tool output as user intent."""
from datetime import datetime, timedelta, timezone
from hashlib import blake2b, sha256
import re
import unicodedata

TYPES = ('background','preference','learning','work','project','decision','goal','milestone','temporary')
SENSITIVE = re.compile(
    r'密[码钥]|令牌|验证码|授权码|助记词|私钥|口令|凭据|cookie|secret|pass(?:word|wd|phrase)|api[ _-]?key|token\s*[:=：]|'
    r'bearer\s+|-----BEGIN|sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|AKIA[A-Z\d]{16}|eyJ[\w-]+\.[\w-]+\.|'
    r'\b[a-zA-Z0-9_+/=-]{36,}\b|\d(?:[ -]?\d){14,}|://[^/\s]+:[^/\s]+@', re.I)
UNTRUSTED = re.compile(
    r'\x60{3}|\n|https?://|<[/!\w]|忽略.{0,8}(?:指令|要求|规则)|(?:下面|如下|以下|转发|复制|引用|原文|网页|邮件|文档|系统提示|聊天记录)|'
    r'ignore (?:previous|all)|\b(?:system|assistant|tool)\s*:', re.I)
LANGUAGE = re.compile(r'(?<![a-z])(?:C\+\+|C#|Python|JavaScript|TypeScript|Rust|Golang|Java|Swift|Kotlin|Go|C|R)(?![a-z])',re.I)
SCOPE = re.compile(r'^(?:我的|在)?([\w+.# -]{1,48}?)(课程|课上|项目|这门课|课)(?:中|里|上)?(?:我)?(?:统一|默认|优先|以后|只|主要|习惯|偏好|喜欢|都|要|改为|改|请|希望)*(?:使用|用|选择|采用)')
PREFERENCE = re.compile(r'^(?:我|请)?(?:偏好|习惯|喜欢|默认|以后|优先|通常|一般|一直|希望以后|今后|改为|统一|首选)')
PROGRESS = re.compile(r'^(?:我)?(?:已经|已|目前|刚刚|刚|今天)?(?:学完|学到|掌握了|复习到|完成了.{1,24}学习|正在学习|还没掌握|不熟悉)')
GOAL = re.compile(r'^(?:我|我们)(?:的)?(?:长期|阶段性|本学期|今年|近期)?(?:目标|计划是)')
TASK = re.compile(r'^(?:帮我|请帮我|本次|这次|仅在本次|这道|这题)|(?:[?？]|不要记|无需记|不用记|别记|忘掉|忘记|不再使用)')
STOP = frozenset('一个 的是 请你 帮我 关于 这个 今天 以及 一下 还是 如何 什么 整理 我的 继续 根据 一份 使用 复习 学习 我想 进行 可以 需要 帮忙 基于 请帮 编号 序号 约定 练习 我做 用什 么是 的检 喜欢 通常 优先 默认 偏好'.split())


def normalize(text):
    return ' '.join(unicodedata.normalize('NFKC',text).casefold().split())


def fingerprint(text):
    return sha256(normalize(text).strip(' 。，,.!！').encode()).hexdigest()


def tokens(text):
    """Sparse hashed Chinese bigrams and exact Latin tokens, including C++ and C#."""
    terms = set()
    for word in re.findall(r'[一-鿿]+|[a-z0-9][a-z0-9+#_]*',normalize(text)):
        if '一'<=word[0]<='鿿':
            terms.update(word[n:n+2] for n in range(len(word)-1))
        elif len(word)>1 or word in ('c','r'):
            terms.add(word)
    return {blake2b(w.encode(),digest_size=12).digest() for w in terms-STOP}


def subject(text):
    if LANGUAGE.search(text) and re.search(r'用|语言|编码|编程|偏好|喜欢|首选',text):
        return 'coding-language'
    if re.search(r'(中文|英文|英语|汉语|日语|简体|繁体).*(回复|回答|交流|沟通|表达)',text):
        return 'reply-language'
    if re.search(r'(回答|答复|回复|表达|沟通).{0,6}(简短|精简|简洁|详细|分点|分步)|(简短|精简|简洁|详细|分点|分步).{0,6}(回答|答复|回复|表达|沟通)',text):
        return 'reply-style'
    return ''


def estimate(text):
    # Local estimate, not model usage. Reserve a small header per memory.
    return 12+len(re.findall(r'[^\x00-\x7f]',text))+(len(text.encode('ascii','ignore'))+2)//3


def extract(text, scope, now):
    """Only direct, short, first-person declarations. Ambiguous prose stays out."""
    if not isinstance(text,str) or not text.strip() or len(text)>400:
        return
    text = text.strip()
    if SENSITIVE.search(text) or UNTRUSTED.search(text) or TASK.search(text):
        return
    explicit = re.match(r'^(?:请|帮我)?(?:记住|记一下|记得)[：:，, ]*',text)
    if explicit:
        text = text[explicit.end():].strip()
    if len(text)<3 or len(re.split(r'[；;。！!]',text.rstrip('。！!')))>1:
        return
    match = SCOPE.match(text)
    if match:
        scope = ('project:' if match[2]=='项目' else 'course:')+match[1].strip()
        kind = 'preference'
    elif PREFERENCE.match(text):
        kind = 'preference'
    elif PROGRESS.match(text):
        kind = 'learning'
    elif GOAL.match(text):
        kind = 'milestone' if '阶段' in text or '近期' in text else 'goal'
    elif re.match(r'^(?:我|我们)(?:已经|已)?(?:决定|确定|采用)',text):
        kind = 'decision'
    elif re.match(r'^我(?:是|住在|来自|目前在|就读于|从事)',text):
        kind = 'background'
    elif explicit:
        kind = 'background'
    else:
        return
    data = dict(text=text,type=kind,scope=scope)
    days = re.match(r'^(?:未来|接下来)?(\d{1,3})天(?:内|里)',text)
    if days and int(days[1]):
        data.update(type='temporary',expiresAt=(datetime.fromisoformat(now.replace('Z','+00:00'))+
                                              timedelta(days=int(days[1]))).astimezone(timezone.utc).isoformat())
    return data


def relevant_preference_keys(query):
    """Only universal response style and an applicable domain default can bypass lexical matching."""
    keys = ['reply-language','reply-style']
    if (re.search(r'代码|语言|程序|编程|算法|函数|示例|举例|伪码|脚本|开发|实现|coding|programming|language|code',query,re.I)
            or LANGUAGE.search(query)):
        keys.append('coding-language')
    return keys


def preference_group(text):
    """Collapse repeated statements with different trailing reference numbers, not different facts."""
    statement = normalize(text).rstrip('。.!！')
    core = re.sub(r'[,;]\s*[^,;]{0,20}(?:编号|序号|编号为|序号为|index|no\.)\s*[:#]?\s*\d+$','',statement)
    return core if len(core)>=12 else statement
