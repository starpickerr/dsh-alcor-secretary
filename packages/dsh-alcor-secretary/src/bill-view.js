import { minorUnits, formatMinor } from '../../dsh-alcor-organizer/src/records.js'
import { localDate } from './presentation.js'

export function money(minor, currency) {
  const value = formatMinor(BigInt(minor), currency)
  const [whole, fraction] = value.split('.')
  const symbol = { CNY: '¥', USD: '$', EUR: '€', HKD: 'HK$', GBP: '£', JPY: 'JP¥' }[currency] ?? currency + ' '
  return (whole.startsWith('-') ? '-' : '') + symbol + whole.replace(/^-/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction === undefined ? '' : '.' + fraction)
}

export function periodRange(year, month) {
  const leap = Number(year) % 4 === 0 && (Number(year) % 100 !== 0 || Number(year) % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return { start: `${year}-${month || '01'}-01`, end: `${year}-${month || '12'}-${month ? days[Number(month) - 1] : 31}` }
}

export const periodTitle = report => `${report.year}年${report.month ? `${report.month}月` : ''}`
export function periodStatus(report, today = localDate()) {
  const { start, end } = periodRange(String(report.year), report.month ? String(report.month).padStart(2, '0') : '')
  return today < start ? '未开始' : today > end ? '已结束' : '进行中'
}
export const shareText = basisPoints => `${(basisPoints / 100).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`

export function donutArc(start, share) {
  if (share <= 0) return ''
  if (share >= 100) return 'M 80 22 A 58 58 0 1 1 80 138 A 58 58 0 1 1 80 22'
  const point = percent => {
    const angle = percent * Math.PI / 50
    return `${80 + 58 * Math.sin(angle)} ${80 - 58 * Math.cos(angle)}`
  }
  return `M ${point(start)} A 58 58 0 ${share > 50 ? 1 : 0} 1 ${point(start + share)}`
}

const localStamp = stamp => stamp?.replace(/(Z|[+-]\d{2}:\d{2})$/, '').slice(0,19)

export function billValues(record) {
  const now = new Date()
  const raw = record?.business ?? {}
  return { kind:raw.kind || record?.direction || 'expense', channel:raw.channel || '', account_id:raw.account_id || '', to_account_id:raw.to_account_id || '',
    project:raw.project || '', tags:(raw.tags || []).join('、'), fixed:!!raw.fixed, exclude_budget:!!raw.exclude_budget,
    original_id:raw.original_id || '', counterparty:raw.counterparty || '',
    splits:(raw.splits || []).map(row=>({...row,amount:formatMinor(BigInt(row.amount_minor),record.currency)})),
    name: record?.title ?? '', amount: record?.amount ?? '', currency: record?.currency ?? 'CNY',
    entry_type: record?.direction ?? 'expense', category: record?.business?.category ?? '', note: record?.details ?? '',
    status: record?.business?.status ?? 'posted',
    occurred_at: localStamp(record?.business?.occurred_at) ?? `${record?.date ?? localDate(now)}T${now.toTimeString().slice(0, 8)}` }
}

export function billPayload(value, record) {
  const raw = record?.business
  let occurred_at = raw?.occurred_at
  if (!occurred_at || value.occurred_at !== localStamp(occurred_at)) {
    const offset = -new Date(value.occurred_at).getTimezoneOffset()
    const zone = raw?.occurred_at.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0] ?? `${offset < 0 ? '-' : '+'}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`
    occurred_at = value.occurred_at + (value.occurred_at.length===16 ? ':00' : '') + zone
  }
  const payload = { name: value.name, currency: value.currency, entry_type: value.entry_type, category: value.category.trim(), note: value.note, status: value.status, occurred_at }
  if (!raw || value.amount !== record.amount || value.currency !== record.currency) {
    const minor = minorUnits(value.amount, value.currency)
    if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('金额超出当前编辑范围。')
    payload.amount_minor = Number(minor)
  }
  if (value.kind) {
    const kind = value.kind
    const linked = ['refund','loan_repayment','loan_collection','reimbursement','reversal'].includes(kind)
    const internal = ['transfer','withdrawal','topup','credit_repayment'].includes(kind)
    const entry_type = (['adjustment','reversal'].includes(kind) || internal&&!value.to_account_id) ? value.entry_type :
      ['income','refund','loan_collection','borrow','reimbursement'].includes(kind) ? 'income' : 'expense'
    Object.assign(payload, {kind,entry_type,channel:value.channel.trim(),counterparty:value.counterparty.trim(),
      account_id:value.account_id,to_account_id:internal ? value.to_account_id : '', original_id:linked ? value.original_id || null : null,
      tags:labels(value.tags), project:value.project.trim(),fixed:value.fixed,exclude_budget:value.exclude_budget})
    const splits = value.splits.map(row=>({amount_minor:amountMinor(row.amount,value.currency),category:row.category.trim(),project:row.project?.trim() || ''}))
    if (splits.length && (splits.length<2 || splits.some(row=>!row.category) ||
        splits.reduce((total,row)=>total+BigInt(row.amount_minor),0n)!==minorUnits(value.amount,value.currency))) {
      throw Error('请填写至少两项分类，拆分金额之和须与总金额相同。')
    }
    payload.splits=splits
    if (value.fx !== undefined) payload.fx=value.fx
  }
  return payload
}

export const billKinds = {
  expense:'支出', income:'收入', refund:'退款', transfer:'内部转账', topup:'充值', withdrawal:'提现',
  credit_repayment:'信用卡还款', lend:'借出', borrow:'借入', loan_repayment:'还款', loan_collection:'收回借款',
  advance:'垫付', reimbursement:'报销到账', adjustment:'调整', reversal:'冲正',
}
export const billChannels = ['微信支付','支付宝','银行卡','现金','其他']
export const labels = text => [...new Set(text.split(/[,，、]/).map(s=>s.trim()).filter(Boolean))]

export function stepMonth(current, offset) {
  const date=new Date(current+'-01T00:00:00Z')
  date.setUTCMonth(date.getUTCMonth()+offset)
  return date.toISOString().slice(0,7)
}

export function amountMinor(value,currency) {
  const n=minorUnits(String(value),currency)
  if (n>BigInt(Number.MAX_SAFE_INTEGER)) throw Error('金额超出当前编辑范围。')
  return Number(n)
}

export function ledgerParams(filters,currency) {
  const {min,max,...rest}=filters
  const args={currency}
  for (const [k,v] of Object.entries(rest)) {
    const cleaned=typeof v==='string'?v.trim():v
    if(cleaned!=='' && cleaned!=null) args[k]=cleaned
  }
  if (min) args.min_minor=amountMinor(min,currency)
  if (max) args.max_minor=amountMinor(max,currency)
  if (args.min_minor>args.max_minor) throw Error('最低金额不能高于最高金额。')
  if (args.start>args.end) throw Error('结束日期不能早于开始日期。')
  return args
}

export function billRecord(raw) {
  return {id:raw.id,kind:'bill',title:raw.name,details:raw.note || '',date:raw.occurred_at.slice(0,10),
    currency:raw.currency,amount:formatMinor(BigInt(raw.amount_minor),raw.currency),direction:raw.entry_type,
    status:({posted:'paid',pending:'planned',reversed:'reversed'})[raw.status],
    archived:!!raw.archived,revision:raw.projection_revision ?? raw.revision,business:raw}
}

export async function financeCall(api,method,args={},write=false) {
  const result=await api.business({domain:'bills',method,arguments:args,...(write?{requestId:typeof write==='string'?write:crypto.randomUUID()}:{})})
  if (!result.ok) throw Error(result.error?.message || '请求未完成，请刷新核对。')
  return result.value
}

export function exportRows(rows,header=true) {
  const quote=value=>'"'+String(value??'').replace(/^[\s\uFEFF]*[=+@-]/,v=>"'"+v).replaceAll('"','""')+'"'
  const data=rows.map(r=>[r.occurred_at,r.name,r.counterparty,billKinds[r.kind],r.entry_type,r.currency,
    formatMinor(BigInt(r.amount_minor),r.currency),r.category,r.project,(r.tags||[]).join('、'),r.channel,r.account_id,r.status,r.note,r.id,r.original_id])
  if(header)data.unshift(['发生时间','名称','商家','类型','方向','币种','金额','分类','项目','标签','渠道','账户','状态','备注','流水 ID','原交易 ID'])
  return (header?'\ufeff':'')+data.map(row=>row.map(quote).join(',')).join('\r\n')
}

export function budgetMeter({currency,ratio_bp,remaining_minor,over_minor}) {
  // A one-cent overrun can round to 100%; the amount, not the label, decides.
  const over=BigInt(over_minor)>0n
  const amount=money(over?over_minor:remaining_minor,currency)
  return {over,value:Math.max(0,Math.min(10000,ratio_bp)),label:shareText(ratio_bp)+' · '+(over?'超支 ':'剩余 ')+amount}
}

export function selectedAmount(rows,chosen,currency) {
  let left=Object.keys(chosen).length, sum=0n
  if(!left)return null
  for(const row of rows) {
    if(!Object.hasOwn(chosen,row.id)) continue
    const value=row.amount_minor
    if(row.currency!==currency || row.revision!==chosen[row.id] ||
      !(Number.isSafeInteger(value) || (typeof value==='string' && /^\d+$/.test(value))))return null
    sum+=BigInt(value)
    left--
  }
  return left===0 ? money(sum,currency) : null
}
