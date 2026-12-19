"""Offline receipt suggestions. User-supplied images are never put in the knowledge base."""
from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

NATIVE = Path(__file__).resolve().parents[3]/'native'
SIG = {'.png':b'\x89PNG\r\n\x1a\n','.jpg':b'\xff\xd8\xff','.jpeg':b'\xff\xd8\xff','.pdf':b'%PDF-'}


def recognize(data, extension):
    if not data.startswith(SIG[extension]):
        raise ValueError('凭证内容与扩展名不一致。')
    if extension=='.png':
        width,height = (int.from_bytes(data[i:i+4],'big') for i in (16,20))
        if not width or not height or width*height>32_000_000:
            raise ValueError('凭证尺寸过大或格式无效。')
    kind = 'pdf' if extension=='.pdf' else 'image'
    with TemporaryDirectory(prefix='alcor-receipt-') as directory:
        path = Path(directory)/('image'+extension)
        path.write_bytes(data)
        if sys.platform != 'darwin':
            raise ValueError('本机暂不支持离线凭证识别。')
        command = ['/usr/bin/osascript','-l','JavaScript',str(NATIVE/'knowledge-text.js'),str(path),kind]
        try:
            output = subprocess.run(command,timeout=20,check=True,stdout=subprocess.PIPE,
                                    stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            parsed = json.loads(output.stdout)
            pages = parsed if isinstance(parsed,list) else parsed['pages']
            text = '\n'.join(pages)[:65536]
        except (subprocess.SubprocessError,OSError,ValueError,TypeError,KeyError):
            raise ValueError('凭证识别失败，请检查图片清晰度或手动填写。') from None
    return text


def suggest(text):
    """Never select the largest number; multiple possible totals are ambiguous."""
    lines = re.sub(r'(?<=[\u3400-\u9fff]) +(?=[\u3400-\u9fff])','',text)
    # PDF text extraction may collapse adjacent table rows; split only known labels.
    lines = re.sub(r'[ \t]+(?=(?:MERCHANT|ITEM|TIME|TOTAL|商家|商品|总计|交易时间)[:：])','\n',lines,flags=re.I)
    lines = re.sub(r'(20[0-9]{2}-[0-9]{2}-[0-9]{2})([0-9]{2}:[0-9]{2}:[0-9]{2})',r'\1 \2',lines)
    result = {}
    def unique(pattern):
        values = {m.strip() for m in re.findall(pattern,lines,re.MULTILINE|re.I) if m.strip()}
        return values.pop() if len(values)==1 else ''
    number = r'(\d[\d,]*(?:\.\d{1,4})?)'
    amount = unique(r'^\s*(?:实付(?:金额)?|支付金额|价税合计(?:（小写）)?|合计|总计|TOTAL)\s*[:：]?\s*[¥￥]?\s*'+number+r'\s*元?\s*$')
    if not amount:
        amount = unique(r'^\s*[￥¥]\s*'+number+r'\s*$')
    # An unlabeled symbol may mean CNY or JPY; always require human confirmation.
    if amount:
        result['amount_text'] = amount
        if '人民币' in text or 'CNY' in text or re.search(r'\d\s*元',text):
            result['currency'] = 'CNY'
    for key,pattern in [
        ('occurred_at',r'(?:支付时间|交易时间|开票日期|日期|TIME)\s*[:：]?\s*(20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?)'),
        ('counterparty',r'^\s*(?:商家(?:全称)?|商户(?:名称)?|收款方|销售方|MERCHANT)\s*[:：]\s*([^\r\n]{1,140})'),
        ('name',r'^\s*(?:商品(?:说明|名称)?|交易内容|项目名称|ITEM)\s*[:：]\s*([^\r\n]{1,140})')]:
        value = unique(pattern)
        if value:
            result[key] = value
    return result
