import React,{ useId, useState } from 'react'
import { basisNames } from './bill-budget-view.js'
import { money, donutArc, shareText } from './bill-view.js'

const palette = ['#f87171', '#fb923c', '#fbbf24', '#a78bfa', '#38bdf8', '#2dd4bf', '#f472b6', '#a3e635']
const incomePalette = ['#34d399', '#2dd4bf', '#a3e635', '#38bdf8', '#86efac', '#22d3ee', '#4ade80', '#bef264']

export function Totals({ total, cards = false, basis }) {
  const names=basisNames(basis)
  return <dl className={`alcor-bill-totals${cards ? ' alcor-bill-totals-cards' : ''}`}>
    {['expense', 'income', 'net'].map(key => <div key={key}><dt>{names[key]}</dt><dd data-direction={key}>{money(total[key + '_minor'], total.currency)}</dd></div>)}
  </dl>
}

export function Composition({ rows, total, direction, currency, onSelect, basis }) {
  const [hovered, setHovered] = useState(null)
  const [focused, setFocused] = useState(null)
  const tooltipId = useId()
  const active = rows.find(row => row.category === (hovered ?? focused))
  const label = basisNames(basis)[direction]
  const colors = direction === 'income' ? incomePalette : palette
  let offset = 0
  return <section className="alcor-bill-composition" aria-label={label+'构成'}>
    <div className="finance-chart-header">
      <div><h3>{label}构成</h3><strong data-direction={direction}>{money(total, currency)}</strong></div>
      {active && <div className="alcor-bill-chart-tooltip" id={tooltipId} role="tooltip"><strong>{active.category}</strong><span><span data-direction={direction}>{label} {money(active.amount_minor, currency)}</span><span>占比 {shareText(active.share_basis_points)}</span></span></div>}
    </div>
    {rows.length ? <>
      <div className="alcor-bill-chart">
      <svg className="alcor-bill-donut" viewBox="0 0 160 160" role="img" aria-label={`${label}分类占比，合计${money(total, currency)}`}>
        <circle className="alcor-bill-ring-track" cx="80" cy="80" r="58" fill="none" strokeWidth="22" />
        <text x="80" y="80" textAnchor="middle" fontSize="23" fontWeight="600" fill="currentColor">{rows.length}</text>
        <text x="80" y="99" textAnchor="middle" fontSize="11" fill="currentColor">个分类</text>
        {rows.map((row, index) => {
          const share = Number(BigInt(row.amount_minor) * 1000000n / BigInt(total)) / 10000
          const start = offset; offset += share
          return <path key={row.category} className="alcor-bill-segment" data-category={row.category} data-active={active?.category === row.category || undefined} d={donutArc(start, share)} fill="none" stroke={colors[index % colors.length]} strokeWidth="22" onClick={()=>onSelect(row.category)} onPointerEnter={() => setHovered(row.category)} onPointerLeave={() => setHovered(null)} />
        })}
      </svg>

      </div>
      <ul className="alcor-bill-legend">{rows.map((row, index) => <li key={row.category}><button type="button" data-active={active?.category === row.category || undefined} aria-label={`${row.category}，${label} ${money(row.amount_minor, currency)}，占比 ${shareText(row.share_basis_points)}`} aria-describedby={active?.category === row.category ? tooltipId : undefined} onClick={()=>onSelect(row.category)} onPointerEnter={() => setHovered(row.category)} onPointerLeave={() => setHovered(null)} onFocus={() => setFocused(row.category)} onBlur={() => setFocused(null)} onKeyDown={event => { if (event.key === 'Escape') { setHovered(null); event.currentTarget.blur() } }}><span className="alcor-bill-dot" style={{ background: colors[index % colors.length] }} /><span>{row.category}</span><span data-direction={direction}>{money(row.amount_minor, currency)}</span><span>{shareText(row.share_basis_points)}</span></button></li>)}</ul>
    </> : <div className="alcor-bill-chart-empty">暂无{label}</div>}
  </section>
}
