"""Compare actual current Python owner endpoints on isolated synthetic books. One fresh process per size."""
import base64, datetime as dt, json, os, resource, sys, tempfile, time
from pathlib import Path

def data(start, end):
    head = '交易时间,交易分类,交易对方,商品说明,收/支,金额,交易状态,交易订单号,备注'
    rows = [head]
    for i in range(start, end):
        when = dt.datetime(2026,1,1) + dt.timedelta(minutes=(i*1759)%(365*24*60))
        rows.append(f"{when},分类{i%7},商家{i%91},商品{i%100},{'收入' if i%11==0 else '支出'},{(i*137)%2000+1}.{i%100:02},交易成功,synthetic-{i},备注{i%19}")
    payload = ('\n'.join(rows)+'\n').encode('utf-8-sig')
    return {'name':f'synthetic-{start}.csv','content':base64.b64encode(payload).decode()}

def benchmark(directory, count, modern):
    os.environ.update(DSH_HOME=str(directory),ALCOR_DEV='1')
    from business.worker import Business
    from business.bills.domain.reports import ledger_report, statement_reports
    fixture = [data(i,min(i+10000,count)) for i in range(0,count,10000)]
    business = Business(directory/'business',apple_native=True)
    service = business.bills
    measured = {'n':count,'mode':'after' if modern else 'before'}
    def measure(label,fn):
        start=time.perf_counter()
        result=fn()
        size=len(json.dumps(result,ensure_ascii=False,separators=(',',':')).encode())
        measured[label+'_ms']=round((time.perf_counter()-start)*1000,2)
        measured[label+'_bytes']=size
        print(label, measured[label+'_ms'],file=sys.stderr,flush=True)
        return result
    receipts=measure('import',lambda:[service.import_files([f]) for f in fixture])
    assert sum(r['imported'] for r in receipts)==count
    def month(n,q=''):
        start=f'2026-{n:02}-01';end=f'2026-{n:02}-30'
        if modern:return business.invoke('bills','query_ledger',dict(start=start,end=end,currency='CNY',limit=50,q=q))
        if q:return [r for r in service.list_ledger_between(start,end) if q in r['name'] or q in r['counterparty'] or q in r['note']]
        return statement_reports(service,'monthly',2026),ledger_report(service,start,end)
    measure('open',lambda:month(11) if modern else (business.records(),month(11)))
    measure('switch',lambda:month(9))
    measure('search',lambda:month(9,'商品13'))
    for period in ('monthly','yearly'):
        def report():
            if not modern:
                return statement_reports(service,period,2026)
            options={'year':2026,'currency':'CNY'}
            if period=='monthly':
                options['month']=9
            return business.invoke('bills','finance_report',options)
        measure(period,report)
        if modern:measure(period+'_warm',report)
    measured['peak_mib']=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/(1024*1024 if sys.platform=='darwin' else 1024),1)
    print(json.dumps(measured),flush=True)

if __name__=='__main__':
    sys.path.insert(0,str(Path(sys.argv[1]).resolve()))
    with tempfile.TemporaryDirectory(prefix='alcor-qa-ledger-') as temp:
        benchmark(Path(temp),int(sys.argv[2]),sys.argv[3]=='after')
