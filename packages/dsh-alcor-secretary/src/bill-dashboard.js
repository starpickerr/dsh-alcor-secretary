import { money, periodRange, stepMonth } from './bill-view.js'
import { localDate } from './presentation.js'
import { basisNames } from './bill-budget-view.js'

export function asOf(period, today = localDate()) {
  return period === today.slice(0, 7) ? today : periodRange(...period.split('-')).end
}

export function billDay(period, day, today = localDate()) {
  const preferred = day || (period === today.slice(0, 7) ? today.slice(8) : '01')
  const date = period + '-' + preferred
  const { end } = periodRange(...period.split('-'))
  return date > end ? end : date
}

export function priorPeriod(period, annual) {
  const [year, month] = stepMonth(period, annual ? -12 : -1).split('-').map(Number)
  return annual ? { year } : { year, month }
}

export function monthlyTotal(row) {
  return row.period === 'monthly' && !row.category && !row.project &&
    !row.exclude_categories?.length && !row.exclude_projects?.length
}

export function budgetStatus(row) {
  if (BigInt(row.over_minor || 0) > 0n) return 'over'
  const thresholds = row.thresholds ?? [80, 100]
  return thresholds.some(n => row.ratio_bp >= n * 100) ? 'warning' : 'normal'
}

export function summaryBudgets(rows, currency, pinId, temporaryId) {
  const options = rows.filter(row => !row.archived && row.currency === currency &&
    (!row.start || !row.as_of || row.start <= row.as_of))
  const explicit = options.find(row => row.id === pinId)
  const pinned = explicit || options.find(monthlyTotal)
  const shown = pinned && (options.find(row => row.id === temporaryId) || pinned)
  const alert = options.filter(row => row !== shown && budgetStatus(row) !== 'normal')
    .sort((a, b) => b.ratio_bp - a.ratio_bp)[0]
  return { options, explicit, pinned, shown, alert }
}

export function cumulativeTrend(current, comparison, metric) {
  const length = Math.max(current.length, comparison.length, 2)
  let low = 0n, high = 0n
  function series(rows) {
    let value = 0n
    return rows.flatMap((row, index) => {
      if (row.future) return []
      value += BigInt(row[metric + '_minor'])
      if (value > high) high = value
      if (value < low) low = value
      return [{ x: 80 + index * 610 / (length - 1), value, date: row.date }]
    })
  }
  const first = series(current), second = series(comparison)
  if (low === high) high = 1n
  const y = value => 170 - Number((value - low) * 14500n / (high - low)) / 100
  for (const point of [...first, ...second]) point.y = y(point.value)
  const ticks = [...new Set([high, (high + low) / 2n, 0n, low])]
    .map(value => ({ value, y: y(value) })).sort((a, b) => a.y - b.y)
    .filter((tick, i, rows) => !i || tick.y - rows[i - 1].y > 15)
  return { current: first, comparison: second, ticks, length }
}

const abs = n => n < 0n ? -n : n
const categories = (report, metric) => metric === 'income' ? report.income_categories : report.categories

export function breakdown(report, metric) {
  const total = BigInt(report.totals[metric + '_minor'])
  if (total <= 0n) return []
  const rows = categories(report, metric).filter(row => BigInt(row.amount_minor) > 0n)
    .sort((a, b) => Number(BigInt(b.amount_minor) - BigInt(a.amount_minor)))
  let accumulated = 0n, previous = 0n
  return rows.map(row => {
    accumulated += BigInt(row.amount_minor)
    const next = (accumulated * 10000n + total / 2n) / total
    const share_basis_points = Number(next - previous)
    previous = next
    return { ...row, share_basis_points }
  })
}

export function trendExplanation(report, metric, annual) {
  const names = basisNames(report.basis)
  const label = names[metric]
  const previous = annual ? '上年同期' : '上月同期'
  const difference = BigInt(report.totals[metric + '_minor']) - BigInt(report.previous[metric + '_minor'])
  const up = difference > 0n
  if (!difference) return { difference, text: label + '与' + previous + '持平。' }
  const change = up ? '增加' : '减少'
  const amount = delta => money(abs(delta), report.currency)
  const base = { difference, text: label + '比' + previous + change + '了 ' + amount(difference) + '。' }
  if (metric === 'net') return base
  const main = categories(report, metric).map(row => ({
    category: row.category, delta: BigInt(row.amount_minor) - BigInt(row.previous_minor)
  })).filter(row => row.delta * difference > 0n)
    .sort((a, b) => Number(abs(b.delta) - abs(a.delta)))[0]
  if (!main) return base
  const percent = (abs(main.delta) * 100n + abs(difference) / 2n) / abs(difference)
  const movement = metric === 'expense' && report.basis !== 'cash' ? (up ? '多花' : '少花') : label + change
  const share = percent > 100n || !percent ? '' : '，占' + label + (up ? '增幅' : '降幅') + '的 ' + percent + '%'
  return { difference, category: main.category,
    text: main.category + '比' + previous + movement + '了 ' + amount(main.delta) + share + '。' }
}
