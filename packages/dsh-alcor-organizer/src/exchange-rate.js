import { z } from 'zod'
import { currencies, date } from './records.js'

const request = z.object({
  currency: z.string().refine(code => Object.hasOwn(currencies, code) && code !== 'CNY'),
  date,
}).strict()

// No account, transaction identifier, amount, or free text crosses this boundary.
export async function exchangeRate(input, fetcher = fetch, signal) {
  const { currency, date: to } = request.parse(input)
  const from = new Date(Date.parse(to) - 14 * 86400000).toISOString().slice(0, 10)
  const url = new URL('https://api.frankfurter.dev/v2/rates')
  url.search = new URLSearchParams({ base: currency, quotes: 'CNY', from, to })
  const timeout = AbortSignal.timeout(5000)
  const response = await fetcher(url, {
    redirect: 'error', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  })
  const unavailable = new Error('暂无可用汇率，可稍后重试。')
  if (!response.ok || !response.body) throw unavailable
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.byteLength
    if (length > 32768) throw unavailable
    chunks.push(chunk)
  }
  const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'), (key, value, context) =>
    key === 'rate' && typeof value === 'number' ? context?.source ?? String(value) : value)
  if (!Array.isArray(rows) || rows.length > 40) throw unavailable
  const valid = rows.filter(row => row?.base === currency && row.quote === 'CNY' &&
    date.safeParse(row.date).success && row.date >= from && row.date <= to &&
    typeof row.rate === 'string' && /^\d{1,14}(?:\.\d{1,18})?$/.test(row.rate) && Number(row.rate) > 0)
  const match = valid.sort((a, b) => b.date.localeCompare(a.date))[0]
  if (!match) throw unavailable
  return { currency: 'CNY', rate: match.rate, source: 'Frankfurter', at: match.date + 'T00:00:00Z' }
}
