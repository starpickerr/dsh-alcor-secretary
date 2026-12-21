import { currencyOptions, parseBill } from '../../dsh-alcor-secretary/src/bill-entry.js'
import { amountMinor } from '../../dsh-alcor-secretary/src/bill-view.js'

// Match labelled amounts, never invoice numbers or dates. The user still reviews the entry.
export function invoiceAmount(text) {
  const match = text.normalize('NFKC').match(/(?:价税合计|金额|票款|含税|合计|\b(?:grand total|total|amount due|amount)\b)\s*:?\s*(?:\(小写\)\s*)?((?:[a-z]{3}|HK\$|JP¥|[$¥€£])?\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:[a-z]{3}\b|美元|日元|欧元|人民币|港币|元))?)|((?:HK\$|JP¥|[$¥€£])\s*\d[\d,]*(?:\.\d+)?)/i)
  if (!match) return {}
  let token = (match[1] || match[2]).trim().replace(/HK\$/i,'HKD').replace(/JP¥/i,'JPY').replace('£','GBP')
  const code = token.match(/[a-z]{3}/i)?.[0].toUpperCase()
  if (code && !Object.hasOwn(currencyOptions,code)) return {}
  const fields = parseBill(token)
  return fields ? {amount:fields.amount,currency:fields.currency} : {}
}

export function invoiceQuery({currency,amount,name},offset=0) {
  const query={offset,limit:25,sort:'date_desc'}
  if (currency) query.currency=currency
  if (amount && currency) {
    const minor=amountMinor(amount,currency)
    return {...query,min_minor:minor,max_minor:minor}
  }
  return name ? {...query,q:name} : query
}
