import test from 'node:test'
import assert from 'node:assert/strict'
import { billPayload, billValues } from '../../packages/dsh-alcor-secretary/src/bill-view.js'
import { currencyOptions, parseBill, splitStatus, removeSplit, convertedAmount, entryPayload, quoteKey } from '../../packages/dsh-alcor-secretary/src/bill-entry.js'
import { exchangeRate } from '../../packages/dsh-alcor-organizer/src/exchange-rate.js'

const now = new Date(2026, 0, 1, 11, 30, 42)
const value = { ...billValues(), amount: '16.5', currency: 'CNY', kind: 'expense' }

test('a local sentence fills editable fields without a write or an AI session', () => {
  const fields = parseBill('今天 12:30 在食堂吃午餐，花了 16.5 元', now)
  assert.deepEqual(fields, { name: '食堂午餐', amount: '16.5', category: '餐饮', currency: 'CNY',
    kind: 'expense', occurred_at: '2026-01-01T12:30:00' })
  assert.equal(parseBill('昨天工资到账 3,500 元', now).kind, 'income')
  assert.equal(parseBill('昨天工资到账 3,500 元', now).occurred_at, '2025-12-31T11:30:42')
  assert.equal(parseBill('打车 20', now).category, '交通')
  assert.equal(parseBill('昨日咖啡 600 日元', now).currency, 'JPY')
  assert.equal(parseBill('今天 12:30', now), null)
  assert.equal(parseBill('12 元加 13 元', now), null)
  assert.equal(parseBill('支出 -22元', now), null)
  assert.equal(entryPayload(value).name, '支出')
  assert.equal(entryPayload({ ...value, category: '餐饮' }).name, '餐饮')
  assert.equal(entryPayload({ ...value, name: '我的选择' }).name, '我的选择')
})

test('quick entry uses the currencies offered by the editor, including codes next to amounts', () => {
  for (const [code, label] of Object.entries(currencyOptions)) {
    for (const entry of [code + '600', '600' + code.toLowerCase(), '600 ' + label.slice(4)]) {
      const bill = parseBill('打车' + entry, now)
      assert.equal(bill?.currency, code, entry)
      assert.equal(bill.name, '打车', entry)
    }
  }
  assert.equal(parseBill('咖啡12.50USD', now).currency, 'USD')
  assert.equal(parseBill('午餐 5 SGD', now).currency, 'SGD')
  assert.equal(parseBill('晚餐 15 加元', now).currency, 'CAD')
  assert.equal(parseBill('咖啡 25 港币', now).currency, 'HKD')
  assert.equal(parseBill('元气森林 5USD', now).name, '元气森林')
  assert.equal(parseBill('USDollar Shop 30元', now).name, 'USDollarShop')
  assert.equal(parseBill('打车JPY12.50', now), null)
  assert.equal(parseBill('支出 -USD12', now), null)
  assert.equal(parseBill('咖啡 USD 12 欧元', now), null)
})

test('splits balance in integer minor units, and removing one returns to one regular entry', () => {
  const splits = [{ amount: '680', category: '餐饮' }, { amount: '320', category: '日用品' }]
  const split = { ...value, currency: 'JPY', amount: '1000', splits }
  assert.deepEqual(splitStatus(split).widths, [68,32])
  assert.equal(splitStatus(split).valid, true)
  assert.equal(splitStatus({ ...split, amount: '900' }).remainder, -100n)
  assert.equal(splitStatus({ ...split, amount: '1001' }).valid, false)
  assert.equal(splitStatus({ ...split, splits: [{ amount: '680.2' },splits[1]] }).valid, false)
  assert.equal(entryPayload(split).amount_minor, 1000)
  const single = removeSplit(split, 0)
  assert.equal(single.category, '日用品')
  assert.equal(single.amount, '1000')
  assert.deepEqual(billPayload(single).splits, [])
})

test('unchanged historical tags, projects, accounts and locked quote survive an amount edit', () => {
  const fx = { source: '保留原始报价', currency: 'CNY', rate: '0.047', at: '2026-01-01T00:00:00Z' }
  const record = { title: '巴士', amount: '500', currency: 'JPY', direction: 'expense',
    business: { currency: 'JPY', tags: ['甲、乙'], project: '原项目', account_id: 'a', fx, occurred_at: '2026-01-01T12:30:00+08:00' } }
  const draft = { ...billValues(record), amount: '1000', channel: '微信支付', fx }
  const payload = entryPayload(draft, record)
  assert.deepEqual(payload.tags, ['甲、乙'])
  assert.equal(payload.account_id, 'a')
  assert.equal(payload.project, '原项目')
  assert.equal(payload.fx, fx)
  assert.equal(quoteKey(draft), quoteKey(billValues(record)))
  assert.notEqual(quoteKey(draft), quoteKey({ ...draft, occurred_at:'2026-01-02T12:30' }))
  assert.equal(convertedAmount(draft, fx), '47.00')
  assert.equal(convertedAmount({ amount:'0.10', currency:'USD' }, { currency:'CNY', rate:'1.05' }), '0.11')
})

test('only currency and dates reach a fixed endpoint, with no future or mismatched fallback', async () => {
  const date = '2026-01-01', currency = 'JPY'
  const quote = { base: currency, quote: 'CNY', date:'2025-12-31', rate:0.047 }
  let calls = 0
  const fetcher = async (url, options) => {
    calls++
    assert.equal(String(url), 'https://api.frankfurter.dev/v2/rates?base=JPY&quotes=CNY&from=2025-12-18&to=2026-01-01')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    return Response.json([quote, { ...quote, date:'2026-01-02' }, { ...quote, base: 'USD', date }])
  }
  assert.deepEqual(await exchangeRate({ currency,date }, fetcher),
    { currency:'CNY', rate:'0.047', at:'2025-12-31T00:00:00Z', source:'Frankfurter' })
  await assert.rejects(exchangeRate({ currency,date,note:'秘密' }, fetcher))
  await assert.rejects(exchangeRate({ currency,date:'2026-02-31' }, fetcher))
  await assert.rejects(exchangeRate({ currency:'CNY',date }, fetcher))
  assert.equal(calls,1)
  for (const rates of [[], [{ ...quote,rate:-1 }], [{...quote, date:'2025-10-01'}], [{...quote, quote:'EUR'}]]) {
    await assert.rejects(exchangeRate({ currency,date }, async () => Response.json(rates)))
  }
})
