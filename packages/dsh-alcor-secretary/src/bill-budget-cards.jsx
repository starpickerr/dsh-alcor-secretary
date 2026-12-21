import React, { useState } from 'react'
import { Button, IconEllipsisOutlineRegular, IconLayersOutlineRegular, Menu, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives'
import { budgetMeter, money, shareText } from './bill-view.js'
import { budgetScope } from './bill-budget-view.js'
import { budgetStatus, monthlyTotal, summaryBudgets } from './bill-dashboard.js'
import { localDate } from './presentation.js'

export function useBudgetPin(currency, remembered) {
  const key = 'alcor.budget.pin.v1.' + currency
  const [, refresh] = useState(0)
  const preferences = remembered.budgetPins ??= {}
  if (!(key in preferences)) {
    try { preferences[key] = window.localStorage.getItem(key) || '' }
    catch { preferences[key] = '' }
  }
  return { pinId: preferences[key], pin(id) {
    preferences[key] = id
    try {
      if (id) window.localStorage.setItem(key, id)
      else window.localStorage.removeItem(key)
    } catch { /* Keep the selection for this session. */ }
    refresh(n => n + 1)
  } }
}

function Pin({ active }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill={active ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
    <path d="m15 3 6 6-2 2-1-.5-4.5 5 .5 3L5.5 10l3 .5 5-4.5-.5-1zM9.5 14.5 3 21"/>
  </svg>
}

function BudgetActions({ row, manage, preferences }) {
  const [open, setOpen] = useState(false)
  const pinned = preferences.pinId === row.id
  const action = (title, run) => <MenuItemButton onSelect={() => { setOpen(false); run() }}>{title}</MenuItemButton>
  return <Menu open={open} onClose={() => setOpen(false)} portal autoFocus align="end"
    anchor={<Button variant="ghost" aria-label={row.name + '更多预算操作'} aria-expanded={open}
      aria-haspopup="menu" onClick={() => setOpen(!open)}><IconEllipsisOutlineRegular size={18}/></Button>}>
    {!row.archived && action(pinned ? '取消置顶' : '置顶到总览', () => preferences.pin(pinned ? '' : row.id))}
    {!row.archived && action('调整额度', () => manage('edit', row))}
    {!row.archived && action('提醒设置', () => manage('reminders', row))}
    {action('预算历史', () => manage('history', row))}
    {action(row.archived ? '恢复预算' : '归档预算', () => manage(row.archived ? 'restore' : 'archive', row))}
  </Menu>
}

function BudgetProgress({ row }) {
  const meter = budgetMeter(row)
  return <span className="bill-allocation">
    <span className="budget-track" aria-hidden="true"><i style={{ width: meter.value / 100 + '%' }}/></span>
    <span>已用 {money(row.used_minor, row.currency)} / {money(row.available_minor, row.currency)}
      <b>{shareText(row.ratio_bp)}</b></span>
  </span>
}

function Balance({ row }) {
  const over = budgetStatus(row) === 'over'
  return <span className="bill-balance">{over ? '已超支' : '剩余'}
    <strong>{money(over ? row.over_minor : row.remaining_minor, row.currency)}</strong></span>
}

function Advisory({ row, open }) {
  if (!row) return null
  const over = budgetStatus(row) === 'over'
  return <div className="bill-advisory" data-budget-status={budgetStatus(row)}>
    <span>{row.name}已用 {shareText(row.ratio_bp)}，{over ? '已超支 ' : '剩余 '}
      {money(over ? row.over_minor : row.remaining_minor, row.currency)}</span>
    <button type="button" className="finance-link" onClick={() => open(row)}>查看详情</button>
  </div>
}

function BudgetCard({ row, open, preferences, manage, children, alert }) {
  const pinned = preferences.pinId === row.id
  return <article className="alcor-bill-card bill-limit" id={'finance-budget-' + row.id} data-budget-status={budgetStatus(row)}>
    <header className="bill-card-bar">
      {children || <h2>月度总预算{pinned && <small><Pin active/> 已置顶</small>}</h2>}
      {manage ? <div className="alcor-actions">
        <button className="finance-link" onClick={() => manage('edit', row)}>调整额度</button>
        <BudgetActions {...{ row, preferences, manage }}/>
      </div> : <button className="finance-link" onClick={() => open(row)}>预算详情</button>}
    </header>
    <button className="bill-budget-summary" onClick={() => open(row)} aria-label={row.name + '预算详情，' + budgetMeter(row).label}>
      <Balance row={row}/>
      <BudgetProgress row={row}/>
      {row.as_of === localDate() && <span className="finance-caption">剩余 {row.days_left} 天 · 日均可用 {money(row.daily_minor, row.currency)}</span>}
    </button>
    <Advisory row={alert} open={open}/>
  </article>
}

export function OverviewBudget({ rows, currency, preferences, open, create }) {
  const [temporary, preview] = useState('')
  const { options, shown, alert } = summaryBudgets(rows, currency, preferences.pinId, temporary)
  if (!shown) return <article className="alcor-bill-card bill-limit">
    <header className="bill-card-bar">
      <h2>月度总预算</h2>
      <button type="button" className="finance-link" onClick={create}>设置月度预算</button>
    </header>
    {options.length ? <select aria-label="选择置顶预算" value="" onChange={event => preferences.pin(event.target.value)}>
      <option value="" disabled>选择已有预算置顶</option>
      {options.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select> : <span className="finance-caption">本月尚未设置预算</span>}
    <Advisory row={alert} open={open}/>
  </article>
  const pinned = shown.id === preferences.pinId
  const action = pinned ? '取消置顶' : '置顶到总览'
  return <BudgetCard row={shown} {...{ open, preferences, alert }}>
    <div className="alcor-actions">
      <select className="bill-heading-select" aria-label="总览预算" value={shown.id} onChange={event => preview(event.target.value)}>
        {options.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select>
      <Button variant="ghost" size="sm" aria-label={action} title={action} aria-pressed={pinned}
        onClick={() => { preferences.pin(pinned ? '' : shown.id); preview('') }}><Pin active={pinned}/></Button>
    </div>
  </BudgetCard>
}

export function BudgetList({ rows, preferences, open, manage, archived }) {
  const total = !archived && rows.find(monthlyTotal)
  const categories = rows.filter(row => row !== total && row.category && !archived)
  const others = rows.filter(row => row !== total && !categories.includes(row))
  function group(title, items) {
    if (!items.length) return null
    return <section className="alcor-bill-card bill-limit-group">
      <h2>{title}</h2>
      {items.map(row => <div className="bill-limit-row" key={row.id} id={'finance-budget-' + row.id} data-budget-status={budgetStatus(row)}>
        <button onClick={() => open(row)} aria-label={row.name + '预算详情，' + budgetScope(row) + '，' + budgetMeter(row).label}>
          <span className="bill-limit-icon"><IconLayersOutlineRegular size={17}/></span>
          <span><strong>{row.category || row.name}</strong>
            {row.category && row.name !== row.category && <small>{row.name}</small>}
            {!row.category && <small>{budgetScope(row)}</small>}
            {row.id === preferences.pinId && !row.archived && <small><Pin active/> 已置顶</small>}
          </span>
          <BudgetProgress row={row}/><Balance row={row}/>
        </button>
        <BudgetActions {...{ row, preferences, manage }}/>
      </div>)}
    </section>
  }
  return <>
    {total && <BudgetCard row={total} {...{ open, preferences, manage }}/>}
    {group('分类预算', categories)}
    {group(archived ? '已归档' : '其他预算', others)}
  </>
}
