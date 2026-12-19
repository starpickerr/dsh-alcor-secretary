import React, { useEffect, useState } from 'react'
import { Button, IconCheckOutlineRegular, IconInfoOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import { formatMinor } from '../../dsh-alcor-organizer/src/records.js'
import { financeCall } from './bill-view.js'
import { parseBill, convertedAmount, quoteKey, unit, removeSplit } from './bill-entry.js'

export function Sentence({ apply }) {
  const [text, setText] = useState('')
  const [parsed, mark] = useState(null)
  function recognize(input) {
    if (!input.trim() || parsed !== null) return
    const fields = parseBill(input)
    mark(!!fields)
    if (fields) apply(fields)
  }
  useEffect(() => {
    const timer = setTimeout(() => recognize(text), 550)
    return () => clearTimeout(timer)
  }, [text, parsed])
  return <div className="bill-sentence">
    <Input value={text} aria-label="一句话记账" placeholder="例如，今天 12:30 在食堂吃午餐，花了 16.5 元"
      maxLength={200} onChange={e => { setText(e.target.value); mark(null) }}
      onBlur={() => recognize(text)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          recognize(text)
        }
      }}/>
    {parsed && <span role="status" aria-label="已识别" title="已识别，请核对后保存"><IconCheckOutlineRegular size={18}/></span>}
    {parsed === false && <small role="status">未识别出唯一金额，请修改描述或直接填写下方表单。</small>}
  </div>
}

export function useQuote(api, value, original) {
  const key = quoteKey(value)
  const locked = original?.fx && quoteKey(original) === key ? original.fx : null
  const [result, setResult] = useState(null)
  const [attempt, retry] = useState(0)
  // Opening an older unquoted record must not make a network request on its own.
  const untouched = original && quoteKey(original) === key && attempt === 0
  const needed = !untouched && !locked && value.currency !== 'CNY' && !!value.occurred_at
  useEffect(() => {
    if (!needed) return
    let active = true
    const timer = setTimeout(async () => {
      const query = { currency:value.currency, date:value.occurred_at.slice(0, 10) }
      try {
        const fx = await financeCall(api, 'exchange_rate', query)
        if (active) setResult({ key, attempt, fx })
      } catch {
        if (active) setResult({ key, attempt, fx:null })
      }
    }, 260)
    return () => { active = false; clearTimeout(timer) }
  }, [api, needed, key, attempt])
  const ready = result?.key === key && result.attempt === attempt
  return { fx: locked || (needed && ready ? result.fx : null), pending: needed && !ready, retry: () => retry(n => n + 1) }
}

function group(value) {
  const [whole, decimal] = value.split('.')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimal === undefined ? '' : '.' + decimal)
}

export function Amount({ value, set, quote }) {
  const [focus, edit] = useState(false)
  const [show, disclose] = useState(false)
  const { fx, pending, retry } = quote
  const converted = convertedAmount(value, fx)
  return <div className="bill-value">
    <label>
      <input aria-label="金额" data-modal-autofocus required inputMode="decimal" placeholder="0"
        value={focus ? value.amount : group(value.amount)} maxLength={25}
        onFocus={() => edit(true)} onBlur={() => edit(false)}
        style={{ width: Math.min(17, Math.max(2, group(value.amount).length + .45)) + 'ch' }}
        onChange={e => set('amount', e.target.value.replace(/[,，]/g, '').trim())}/>
      <span>{unit(value.currency)}</span>
    </label>
    {value.currency !== 'CNY' && <div className="bill-converted" role="status">
      {pending ? '正在获取汇率…' : fx ? <>
        {converted ? '≈ ' + group(converted) + ' ' + unit(fx.currency) : '已匹配汇率'}
        <button type="button" aria-label="折算依据" aria-expanded={show} onClick={() => disclose(!show)}
          onBlur={() => disclose(false)}><IconInfoOutlineRegular size={15}/></button>
        <span role="tooltip" hidden={!show || undefined}>
          1 {value.currency} = {fx.rate} {fx.currency} · {fx.at.slice(0, 10)} · {fx.source}
        </span>
      </> : <>待折算，仍可按原币保存 <button className="finance-link" type="button" onClick={retry}>重试</button></>}
    </div>}
  </div>
}

export function SplitFields({ value, change, status }) {
  const { splits, amount, category, currency } = value
  const rows = splits.length ? splits : [{ amount, category }]
  const { allocated, remainder, widths, complete } = status
  const display = minor => group(formatMinor(minor, currency)) + ' ' + unit(currency)
  function field(index, key, text) {
    if (!splits.length) change(old => ({ ...old, [key]: text }))
    else change(old => ({ ...old, splits: old.splits.map((r, i) => i === index ? { ...r, [key]:text } : r) }))
  }
  return <section className="bill-splits" aria-label="拆分账单">
    <h3>拆分账单</h3>
    {rows.map((row, index) => <div className="bill-split-row" key={index}>
      <Input aria-label={'拆分分类 ' + (index + 1)} list="bill-category" required={!!splits.length} placeholder="选择分类"
        value={row.category} onChange={e => field(index, 'category', e.target.value)}/>
      <Input aria-label={'拆分金额 ' + (index + 1)} inputMode="decimal" required={!!splits.length} placeholder="0" value={row.amount}
        onChange={e => field(index, 'amount', e.target.value.replace(/[,，]/g, ''))}/>
      <Button type="button" variant="ghost" size="sm" aria-label={'移除第 ' + (index + 1) + ' 项'}
        disabled={!splits.length} onClick={() => change(old => removeSplit(old, index))}>−</Button>
    </div>)}
    <div className="bill-split-meter" aria-hidden="true">
      {widths.map((width, i) => <i key={i} style={{ width: width + '%', opacity: 1 - i % 4 * .18 }}/>)}
    </div>
    <div className="bill-card-bar">
      <button className="finance-link" type="button"
        onClick={() => change({ ...value, splits:[...rows, { amount:'',category:'' }] })}>＋ 添加一项</button>
      <span role="status" data-mismatch={!!splits.length && remainder !== 0n}>
        已分配 {display(allocated)} · {remainder < 0n ? '超出 ' : '剩余 '}{display(remainder < 0n ? -remainder : remainder)}
      </span>
    </div>
    {!!splits.length && !complete && <small>请填写每项分类和有效金额。</small>}
  </section>
}
