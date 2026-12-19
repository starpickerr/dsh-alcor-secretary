"""Read payment exports as data; no file paths, formulas or macros are executed."""
import base64
import binascii
import csv
import hashlib
import io
import json
import re
import zipfile
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo

MAX_FILE = 5 * 1024 * 1024
NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'


def _xml(archive, name):
    data = archive.read(name)
    if b'\x00' in data or b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper():
        raise ValueError('不支持含外部实体的 Excel 文件。')
    return ET.fromstring(data)


def _xlsx(data, mapping):
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        infos = archive.infolist()
        if len(infos) > 300 or sum(item.file_size for item in infos) > 30 * 1024 * 1024:
            raise ValueError('Excel 解压后过大。')
        if (len(set(archive.namelist())) != len(infos) or
                any(info.flag_bits & 1 or info.filename.lower().endswith(('.bin','.vba')) or info.filename.startswith('xl/externalLinks/') for info in infos)):
            raise ValueError('不支持含宏、外部链接、加密或重复条目的 Excel 文件。')
        mac_dates = False
        if 'xl/workbook.xml' in archive.namelist():
            properties = _xml(archive, 'xl/workbook.xml').find(NS + 'workbookPr')
            if properties is not None and properties.get('date1904') in ('1', 'true'):
                mac_dates = True
        strings = []
        if 'xl/sharedStrings.xml' in archive.namelist():
            strings = [''.join(node.itertext()) for node in _xml(archive, 'xl/sharedStrings.xml').findall(NS + 'si')]
        sheets = sorted(item.filename for item in infos if re.fullmatch(r'xl/worksheets/sheet\d+\.xml', item.filename))
        inspected = 0
        for sheet in sheets:
            rows = []
            for row in _xml(archive, sheet).iter(NS + 'row'):
                cells = {}
                inspected += 1
                if inspected > 11000:
                    raise ValueError('Excel 工作表行数超限。')
                for cell in row.findall(NS + 'c'):
                    ref = re.fullmatch(r'([A-Z]{1,3})[1-9][0-9]{0,6}', cell.get('r',''))
                    if not ref:
                        raise ValueError('Excel 单元格地址无效。')
                    index = 0
                    for char in ref[1]: index = index * 26 + ord(char) - 64
                    if index > 100: raise ValueError('Excel 列数过多。')
                    if cell.find(NS + 'f') is not None:
                        raise ValueError('账单不能包含公式，请使用支付平台原始导出文件。')
                    value = cell.findtext(NS + 'v', '')
                    kind = cell.get('t')
                    if index-1 in cells:
                        raise ValueError('Excel 重复单元格。')
                    if kind == 's':
                        if not value.isdecimal() or len(value)>8:
                            raise ValueError('Excel 共享字符串索引无效。')
                        value = strings[int(value)]
                    elif kind == 'inlineStr': value = ''.join(cell.find(NS + 'is').itertext())
                    elif kind in (None,'n') and re.fullmatch(r'\d{16,}(?:\.0*)?|\d+(?:\.\d+)?[Ee][+-]?\d+', value):
                        raise ValueError('Excel 中的长交易号为数字格式，可能丢失精度，请重新导出。')
                    if len(value)>8192:
                        raise ValueError('Excel 单元格内容过长。')
                    cells[index - 1] = value
                rows.append([cells.get(i, '') for i in range(max(cells, default=-1) + 1)])
                if len(rows) > 11000: raise ValueError('单个文件最多支持 10000 笔交易。')
            if _header(rows, mapping) is not None: return rows, mac_dates
    except (zipfile.BadZipFile, ET.ParseError, KeyError, IndexError, TypeError, AttributeError, RuntimeError, binascii.Error) as error:
        raise ValueError('Excel 文件损坏或格式不受支持。') from error
    raise ValueError('没有找到微信或支付宝账单表头。')


def _clean(value):
    return str(value).replace('\ufeff', '').strip().strip('\t').strip()


# Canonical names for payment exports and user-selected column mappings.
FIELDS = {
    'occurred_at': ('交易时间','交易创建时间','交易日期','付款时间','交易日期时间','记账日期','支付时间'),
    'entry_type': ('收/支','收支','收支类型','收付方向','收入/支出','收支方向'),
    'amount': ('金额','金额(元)','交易金额','交易金额(元)','交易金额(人民币)','实付金额(元)'),
    'transaction_id': ('交易单号','交易订单号','交易号','订单号','流水号'),
    'original_id': ('原交易单号','原交易订单号','原交易号','原订单号','原流水号'),
    'refund_id': ('退款订单号','退款单号','退款交易号','退款流水号'),
    'refund_amount': ('成功退款(元)','已退款金额','退款金额(元)','退款金额'),
    'refund_time': ('退款时间','退款成功时间','退款到账时间'),
    'refund_status': ('退款状态','退款进度'),
    'status': ('当前状态','交易状态','状态'),
    'name': ('商品说明','商品','商品名称','交易商品','摘要','用途'),
    'counterparty': ('交易对方','商户名称','商家','对方户名','收款方'),
    'category': ('交易分类','分类'),
    'kind': ('交易类型','业务类型'),
    'channel': ('支付方式','收/付款方式','付款方式','收付款方式'),
    'currency': ('币种','货币','交易币种'),
    'note': ('备注','附言'),
}
KINDS = {'充值':'topup','零钱充值':'topup','账户充值':'topup','提现':'withdrawal','零钱提现':'withdrawal',
         '信用卡还款':'credit_repayment','内部转账':'transfer','账户间转账':'transfer','转账到银行卡':'transfer'}
SUCCESS = {'交易成功','支付成功','已收钱','对方已收钱','已转账','转账成功','已存入零钱','已到账',
           '收款成功','已支付','已完成','已收款','交易完成','已入账','posted','成功'}
REFUND_SUCCESS = re.compile(
    r'(?:退款成功|退款已到账|已退款|已全额退款|已部分退款|部分退款成功|全额退款成功|已退还|退还成功)'
    r'(?:[（(]?[￥¥]?[0-9,.]+元?[)）]?)?')
STATUS = {'待入账':'pending','处理中':'pending','pending':'pending','已冲销':'reversed','已冲正':'reversed','reversed':'reversed'}
DIRECTIONS = {'收入':'income','入账':'income','贷':'income','收':'income','income':'income','credit':'income',
              '支出':'expense','出账':'expense','借':'expense','支':'expense','expense':'expense','debit':'expense'}
ID = re.compile(r'[a-zA-Z0-9_.:-]{1,128}')


def _heading(text):
    return re.sub(r'\s+', '', _clean(text).replace('（','(').replace('）',')').replace('／','/'))


def _header(rows, mapping):
    for i, row in enumerate(rows[:150]):
        names = [_heading(v) for v in row]
        columns = {}
        for key, aliases in FIELDS.items():
            aliases = [_heading(mapping[key])] if key in mapping else aliases
            for alias in aliases:
                if alias in names:
                    columns[key] = names.index(alias)
                    break
        if not {'occurred_at','amount'} <= columns.keys() or not mapping.keys() <= columns.keys():
            continue
        if any(names.count(names[index])>1 for index in columns.values()) or len(set(columns.values()))!=len(columns):
            raise ValueError('账单表头或映射存在重复列。')
        return i, names, columns
    return None


def _csv(data):
    if data.startswith((b'\xff\xfe',b'\xfe\xff')):
        encodings = ('utf-16',)
    else:
        encodings = ('utf-8-sig','gb18030')
    for encoding in encodings:
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            pass
    else:
        raise ValueError('CSV 编码不受支持，请使用 UTF-8、UTF-16 或 GB18030。')
    if '\x00' in text:
        raise ValueError('CSV 含二进制数据。')
    candidates = ',;\t'
    sample = text[:32768].splitlines()[:150]
    sep = max(candidates,key=lambda c:max((line.count(c) for line in sample),default=0))
    rows = []
    try:
        for row in csv.reader(io.StringIO(text,newline=''),delimiter=sep,strict=True):
            if len(row)>100 or len(rows)>=11000:
                raise ValueError('CSV 列数或行数超限。')
            rows.append(row)
    except csv.Error:
        raise ValueError('CSV 格式错误或字段过长。') from None
    return rows


def _money(value, currency):
    from .finance import currency_digits
    value = value.strip().removeprefix('￥').removeprefix('¥').strip()
    if not re.fullmatch(r'[+-]?(?:\d{1,19}|\d{1,3}(?:,\d{3}){1,6})(?:\.\d{1,12})?',value,re.ASCII):
        raise ValueError('金额格式无效。')
    digits = currency_digits(currency)
    whole,_,fraction = value.replace(',','').lstrip('+-').partition('.')
    if fraction[digits:].strip('0'):
        raise ValueError('金额精度超过币种允许的小数位数。')
    minor = int(whole+fraction[:digits].ljust(digits,'0'))
    if minor>9223372036854775807:
        raise ValueError('金额超出范围。')
    return -minor if value.startswith('-') else minor


def _time(when, excel=False, mac_dates=False, zone='Asia/Shanghai'):
    try:
        when = when.replace('/','-').replace('年','-').replace('月','-').replace('日','').strip()
        if excel and re.fullmatch(r'\d{5}(?:\.\d{1,14})?',when):
            serial = Decimal(when)
            if not 20000<serial<100000:
                raise ValueError()
            origin = datetime(1904,1,1) if mac_dates else datetime(1899,12,30)
            stamp = origin+timedelta(seconds=int((serial*86400).to_integral_value(rounding=ROUND_HALF_UP)))
        else:
            when = re.sub(r'^(\d{4})\.(\d{1,2})\.(\d{1,2})',r'\1-\2-\3',when)
            when = re.sub(r'^(\d{4})-(\d{1,2})-(\d{1,2})([ T]\d{1,2}:)?',
                          lambda m:f"{m[1]}-{int(m[2]):02d}-{int(m[3]):02d}"+(f" {int(m[4][1:-1]):02d}:" if m[4] else ''),when)
            stamp = datetime.fromisoformat(when.replace('Z','+00:00'))
        if stamp.tzinfo is None:
            zone_info = ZoneInfo(zone)
            stamp = stamp.replace(tzinfo=zone_info)
            if stamp.utcoffset()!=stamp.replace(fold=1).utcoffset():
                raise ValueError('Ambiguous wall time')
        return stamp.isoformat()
    except (ValueError,InvalidOperation,KeyError,OverflowError):
        raise ValueError('交易时间或时区无效。') from None


def _hash(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def _identity(provider, account, transaction):
    # Preserve pre-migration keys for unscoped WeChat / Alipay files.
    if not account:
        return _hash(provider+':'+transaction)
    return _hash(json.dumps([provider,account,transaction],ensure_ascii=False))


def _payment(row, provider, account, filename, fingerprint, number, mac_dates, zone, mapped):
    def get(key):
        return row.get(key,'')
    generic = provider in ('bank','generic')
    direction = DIRECTIONS.get(get('entry_type').lower())
    raw_kind = get('kind')
    kind = KINDS.get(raw_kind) or KINDS.get(get('category'))
    status = get('status')
    currency = {'元':'CNY','人民币':'CNY','RMB':'CNY'}.get(get('currency'),get('currency').upper() or 'CNY')
    if not re.fullmatch('[A-Z]{3}',currency):
        raise ValueError('币种格式无效。')
    if not generic and not mapped and currency!='CNY':
        raise ValueError('外币订单需明确字段映射，未换算。')
    amount = _money(get('amount'),currency)
    if not amount:
        raise ValueError('零金额记录未入账。')
    if not direction and generic and not get('entry_type'):
        direction = 'expense' if amount<0 else 'income'
    if not direction and kind:
        direction = 'income' if kind=='withdrawal' else 'expense'
    txn = get('transaction_id')
    original = get('original_id')
    refund_id = get('refund_id')
    # A requested refund can have its own order number, time and amount before
    # it succeeds. Do not synthesize posted entries from those columns alone.
    refund_status = bool(REFUND_SUCCESS.fullmatch(status))
    separate_status = get('refund_status')
    if (separate_status and (refund_id or get('refund_amount') and _money(get('refund_amount'),currency)
                            or refund_status or raw_kind in ('refund','退款'))
            and not REFUND_SUCCESS.fullmatch(separate_status)
            and separate_status not in {'成功','已到账','已完成','posted'}):
        raise ValueError('退款状态尚未确认到账，请核对原交易。')
    if ('退款' in status or '退还' in status) and not refund_status:
        raise ValueError('退款未确认成功，需核对实际到账状态。')
    is_refund = (direction=='income' and (refund_status or '退款' in raw_kind or original and refund_id)) or raw_kind=='refund'
    if refund_status and original and not direction and not get('refund_amount'):
        is_refund=True
    if is_refund:
        if refund_id and txn!=refund_id and not original:
            original = txn
        txn = refund_id or txn
        kind = 'refund'
        direction = 'income'
    if not direction:
        raise ValueError('不计收支或方向不明，需核对。')
    if amount<0:
        if direction!='expense':
            raise ValueError('金额正负与收支方向不一致。')
    if not ID.fullmatch(txn) and (txn or not generic):
        raise ValueError('交易单号缺失或格式无效。')
    if original and (not ID.fullmatch(original) or txn==original):
        raise ValueError('原交易单号无效。')
    if (refund_status or get('refund_amount') and _money(get('refund_amount'),currency)) and direction=='expense':
        if not refund_status and status not in SUCCESS:
            raise ValueError('交易状态不明确，不能依据退款列自动入账。')
        if not (get('refund_time') and get('refund_amount') and refund_id):
            raise ValueError('退款汇总缺少唯一退款单号、金额或实际到账时间，需核对。')
        if not ID.fullmatch(refund_id) or refund_id==txn:
            raise ValueError('退款单号无效。')
        charge = {**row,'status':'交易成功','refund_amount':'','refund_id':'','refund_time':''}
        refund = {**row,'status':'退款成功','entry_type':'收入','kind':'退款','transaction_id':refund_id,
                  'original_id':txn,'occurred_at':get('refund_time'),'amount':get('refund_amount'),'refund_amount':'','refund_id':''}
        return [part for source in (charge,refund) for part in _payment(source,provider,account,filename,fingerprint,number,mac_dates,zone,mapped)]
    state = STATUS.get(status)
    if status in SUCCESS or generic and not status or is_refund and refund_status:
        state = 'posted'
    if not state:
        raise ValueError('非成功交易，未入账。')
    stamp = _time(get('occurred_at'),filename.lower().endswith('.xlsx'),mac_dates,zone)
    merchant = get('counterparty')
    name = get('name') or raw_kind or merchant or '交易'
    category = get('category') or raw_kind
    label = {'wechat':'微信','alipay':'支付宝','bank':'银行卡','generic':'导入'}[provider]
    note = ' · '.join(v for v in [label+'订单 '+txn if txn else '',get('channel'),get('note')] if v)
    legacy = dict(name=name,amount_minor=abs(amount),currency=currency,entry_type=direction,occurred_at=stamp,
                  status=state,category=category,counterparty=merchant,txn_type=provider,note=note)
    payload = dict(legacy,kind=kind or direction,channel=provider,platform_category=category)
    payload.pop('category')
    key = _identity(provider,account,txn) if txn else _hash(json.dumps(['row',provider,account,fingerprint,number]))
    digest = _hash(json.dumps(legacy,sort_keys=True,ensure_ascii=False))
    return [dict(key=key,digest=digest,payload=payload,file=filename,row=number,source=provider,
                 legacy_key=_identity(provider,'',txn) if account and txn else None,
                 original_key=_identity(provider,account,original) if original and is_refund else None)]


def _document(file,data,meta):
    from .receipts import SIG,recognize,suggest
    name,digest = meta['name'],meta['digest']
    ext = '.'+name.rsplit('.',1)[-1].lower()
    mapping=file.get('mapping',{})
    if not isinstance(mapping,dict) or set(mapping)-FIELDS.keys() or any(not isinstance(v,str) or not v.strip() or len(v)>128 for v in mapping.values()):
        raise ValueError('请按规范提供字段映射。')
    if ext in SIG:
        meta['provider']='receipt'
        payload = suggest(recognize(data,ext))
        if 'amount_text' in payload and 'currency' in payload:
            try: payload['amount_minor'] = _money(payload['amount_text'],payload['currency'])
            except ValueError: pass
        if payload.get('occurred_at'):
            try: payload['occurred_at'] = _time(payload['occurred_at'])
            except ValueError: payload.pop('occurred_at')
        return [dict(file=name,row=1,source='receipt',key=_hash('receipt:'+digest),digest=digest,
                     payload=payload,reason='本机提取的凭证，请核对后入账。',kind='receipt')]
    rows,mac_dates = _xlsx(data,mapping) if ext=='.xlsx' else (_csv(data),False)
    found = _header(rows,mapping)
    if not found:
        raise ValueError('没有找到账单表头，请检查字段映射。')
    start,names,columns=found
    if len(rows)-start-1>10000:
        raise ValueError('单个文件最多支持 10000 笔交易。')
    provider = file.get('provider') or ('wechat' if '交易单号' in names else 'alipay' if any(x in names for x in ('交易订单号','交易号')) else 'generic' if mapping else None)
    if not isinstance(provider,str) or provider not in ('wechat','alipay','bank','generic'):
        raise ValueError('请指定数据来源或提供通用字段映射。')
    meta['provider']=provider
    account = file.get('source_account','')
    if not isinstance(account,str) or len(account)>128:
        raise ValueError('账单来源账号无效。')
    if not account:
        for line in rows[:start]:
            match = re.match(r'^(?:支付宝账户|支付宝账号|微信号|账户号)[:：]\s*\[?([^\]\s*]+)\]?$',_clean(''.join(line)))
            if match:
                account = match[1]
                break
    zone=file.get('timezone','Asia/Shanghai')
    if not isinstance(zone,str) or not re.fullmatch(r'[A-Za-z0-9_+/-]{1,64}',zone):
        raise ValueError('账单时区无效。')
    result=[]
    for number,values in enumerate(rows[start+1:],start+2):
        if not any(_clean(v) for v in values):
            continue
        if re.match(r'^[-=]{3,}',_clean(values[0])):
            break
        row={k:_clean(values[i]) for k,i in columns.items() if i<len(values)}
        try:
            if any(len(v)>2048 for v in row.values()):
                raise ValueError('账单字段过长。')
            result.extend(_payment(row,provider,account,name,digest,number,mac_dates,zone,bool(mapping)))
        except ValueError as exc:
            txn = row.get('transaction_id','')
            key = _identity(provider,account,txn) if ID.fullmatch(txn) else _hash(f'invalid:{digest}:{number}')
            result.append(dict(file=name,row=number,source=provider,key=key,digest=_hash(json.dumps(row,sort_keys=True)),
                               reason=str(exc),payload={},kind='invalid'))
    return result


def parse_documents(files,partial=False):
    if not isinstance(files,list) or not 1<=len(files)<=5:
        raise ValueError('每次请选择 1 至 5 个账单文件。')
    docs,records=[],[]
    total=0
    for file in files:
        if not isinstance(file,dict) or set(file)-{'name','content','provider','source_account','mapping','timezone'}:
            raise ValueError('账单文件参数无效。')
        name,content=file.get('name'),file.get('content')
        if (not isinstance(name,str) or not 1<=len(name)<=200 or not name.lower().endswith(('.csv','.xlsx','.png','.jpg','.jpeg','.pdf'))
                or re.search(r'[/\\\x00-\x1f]',name)):
            raise ValueError('仅支持 CSV、XLSX、PDF 或图片账单。')
        if not isinstance(content,str) or len(content)>(MAX_FILE+2)//3*4:
            raise ValueError('每个账单文件不能超过 5 MB。')
        try:
            data=base64.b64decode(content,validate=True)
        except (ValueError,binascii.Error):
            raise ValueError('文件编码无效。') from None
        total+=len(data)
        if len(data)>MAX_FILE or total>20*1024*1024:
            raise ValueError('账单文件大小超限。')
        meta=dict(name=name,digest=hashlib.sha256(data).hexdigest(),provider='unknown')
        docs.append(meta)
        try:
            rows=_document(file,data,meta)
            meta['raw_count']=len({r['row'] for r in rows})
            records.extend(rows)
        except ValueError as exc:
            if not partial:
                raise
            meta['raw_count']=0
            records.append(dict(file=name,row=0,source=meta['provider'],reason=str(exc),kind='invalid',payload={}))
    return docs,records


def parse_files(files):
    _,rows=parse_documents(files)
    return [r for r in rows if not r.get('reason')],[r for r in rows if r.get('reason')]


def import_files(service, files, dry_run=False, partial=False, idempotency_key=None):
    from .reconciliation import import_batch
    if type(dry_run) is not bool or type(partial) is not bool:
        raise ValueError('dry_run 和 partial 必须为布尔值。')
    return import_batch(service,files,dry_run,partial,idempotency_key)
