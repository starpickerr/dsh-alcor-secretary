import { currencies, formatMinor, minorUnits } from '../../dsh-alcor-organizer/src/records.js'
import { billKinds, billPayload } from './bill-view.js'
import { localDate } from './presentation.js'

const currencyNames = new Intl.DisplayNames('zh-CN', { type:'currency' })
export const unit = code => code === 'CNY' ? '元' : currencyNames.of(code)
export const currencyOptions = Object.fromEntries(Object.keys(currencies).map(code =>
  [code, code + ' ' + currencyNames.of(code)]))
const units = new Map(Object.keys(currencies).map(code => [currencyNames.of(code).normalize('NFKC'), code]))
for (const [name, code] of Object.entries({港币:'HKD', 加元:'CAD', 澳元:'AUD', 美金:'USD', 日圆:'JPY'})) units.set(name, code)
const currencyPatterns = [...units.keys()].sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
// A digit can touch an ISO code, but letters in a merchant name cannot.
const currencyMarker = new RegExp('(?<![a-z])(?:' + Object.keys(currencies).join('|') + ')(?![a-z])|' + currencyPatterns.join('|') + '|[$€¥]|(?<=\\d)\\s*[元块]', 'gi')
const symbols = { '$':'USD', '€':'EUR', '¥':'CNY', 元:'CNY', 块:'CNY' }
const groups = [
  [/餐|食堂|咖啡|外卖|奶茶|吃饭|早餐|午饭|晚饭/, '餐饮'],
  [/打车|出租车|地铁|公交|车票|高铁|机票|加油|停车/, '交通'],
  [/工资|薪水|奖金/, '工资'], [/话费|宽带/, '通讯'], [/房租|租金|水电/, '居住'],
  [/电影|游戏|演出/, '娱乐'], [/书籍|教材|学费/, '学习'], [/医院|药费/, '医疗'],
]

export function parseBill(input, now = new Date()) {
  let text = input.trim().normalize('NFKC').replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1')
  const day = new Date(now)
  if (/昨天|昨日/.test(text)) day.setDate(day.getDate() - 1)
  else if (/前天/.test(text)) day.setDate(day.getDate() - 2)
  const clock = text.match(/(\d{1,2}):(\d{2})/)
  if (clock) {
    let hour = Number(clock[1])
    if (/下午|晚上/.test(text) && hour < 12) hour += 12
    if (hour >= 24 || Number(clock[2]) >= 60) return null
    day.setHours(hour, Number(clock[2]), 0, 0)
    text = text.replace(clock[0], '')
  }
  const numbers = text.match(/\d+(?:\.\d+)?/g)
  if (numbers?.length !== 1) return null
  const amount = numbers[0]
  const codes = new Set()
  text = text.replace(currencyMarker, match => {
    const token = match.trim()
    codes.add(units.get(token) || symbols[token] || token.toUpperCase())
    return ''
  })
  if (codes.size > 1 || /[-−]\s*\d/.test(text)) return null
  const [currency = 'CNY'] = codes
  try { minorUnits(amount, currency) } catch { return null }
  const category = groups.find(([pattern]) => pattern.test(text))?.[1] || ''
  const kind = /收到|收入|入账|到账|工资|薪水|奖金/.test(text) ? 'income' : 'expense'
  const name = text.replace(amount, '')
    .replace(/今天|今日|昨天|昨日|前天|上午|中午|下午|晚上|花了?|支付了?|支出|收入|收到|入账|到账|[\s,。!]+/g, '')
    .replace(/^在/, '').replace(/吃(?=午餐|早餐|晚餐|早饭|午饭|晚饭)/, '')
  return { name: name || category || billKinds[kind], kind, category, amount, currency,
    occurred_at: localDate(day) + 'T' + day.toTimeString().slice(0, 8) }
}

export function entryPayload(value, record) {
  const name = value.name.trim() || value.category.trim() || billKinds[value.kind]
  const payload = billPayload({ ...value, name }, record)
  const raw = record?.business
  if (raw?.tags && value.tags === raw.tags.join('、')) payload.tags = raw.tags
  return payload
}

export function removeSplit(value, index) {
  const rest = value.splits.filter((_, i) => i !== index)
  return rest.length === 1 ? { ...value, category: rest[0].category, splits: [] } : { ...value, splits: rest }
}

function minor(value, currency) {
  try { return minorUnits(value.trim(), currency) } catch { return 0n }
}

export function splitStatus({ amount, currency, splits }) {
  const total = minor(amount, currency)
  const parts = splits.map(row => minor(row.amount, currency))
  const allocated = parts.reduce((n, part) => n + part, 0n)
  const remainder = total - allocated
  const widths = parts.map(n => total ? Number(n * 10000n / total) / 100 : 0)
  const complete = splits.every((row, i) => row.category?.trim() && parts[i] > 0n)
  return { widths, allocated, remainder, complete, valid: complete && remainder === 0n }
}

export const quoteKey = value => value.currency + ':' + value.occurred_at

export function convertedAmount({ amount, currency }, fx) {
  if (!fx) return ''
  const source = minor(amount, currency)
  if (!source) return ''
  const [whole, fraction = ''] = fx.rate.split('.')
  const numerator = source * BigInt(whole + fraction) * 10n ** BigInt(currencies[fx.currency])
  const denominator = 10n ** BigInt(fraction.length + currencies[currency])
  return formatMinor((2n * numerator + denominator) / (2n * denominator), fx.currency)
}
