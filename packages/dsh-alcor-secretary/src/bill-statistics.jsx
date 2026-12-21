import React, { useState } from 'react'
import { IconChevronRightOutlineRegular, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { breakdown, cumulativeTrend, trendExplanation } from './bill-dashboard.js'
import { basisNames } from './bill-budget-view.js'
import { money } from './bill-view.js'
import { Composition } from './bill-charts.jsx'
import { Analysis } from './bill-analysis.jsx'

const points = rows => rows.map(({ x, y }) => x + ',' + y).join(' ')

function Lines({ report, previous, metric, name }) {
  const { current, comparison, length, ticks } = cumulativeTrend(report.trend, previous.trend, metric)
  const last = current.at(-1)
  const month = !!report.month
  const labels = month ? [1, 5, 10, 15, 20, 25, length] : Array.from({ length }, (_, i) => i + 1)
  return <>
    <div className="bill-line-key"><span>{month ? '本月' : '本年'}</span><span>{month ? '上月' : '上年'}</span></div>
    <svg className="bill-lines" viewBox="0 0 716 204" role="img" aria-label={'累计' + name + '，本期实线，上期虚线'}>
      {ticks.map(({ y, value }) => {
        const label = money(value, report.currency)
        return <g key={String(value)}>
          <text x="68" y={y + 4} textAnchor="end" {...(label.length > 9 ? { textLength: 65, lengthAdjust: 'spacingAndGlyphs' } : {})}>{label}</text>
          <line x1="80" x2="690" y1={y} y2={y}/>
        </g>
      })}
      {labels.map(n => <text key={n} x={80 + (n - 1) * 610 / (length - 1)} y="196" textAnchor="middle">{n}{month ? '日' : '月'}</text>)}
      <polyline points={points(comparison)} strokeDasharray="5 5"/>
      <polyline points={points(current)} className="bill-current"/>
      {last && <circle cx={last.x} cy={last.y} r="5"/>}
    </svg>
  </>
}

export function Statistics({ report, previous, budgets, subscriptions, basis, drill, edit, ask }) {
  const [metric, setMetric] = useState('expense')
  const [direction, setDirection] = useState('expense')
  const names = basisNames(basis)
  const { start, end, currency, totals } = report
  const explanation = trendExplanation(report, metric, !report.month)
  const { difference } = explanation
  const open = (type, category) => drill({ start, end, status: 'posted',
    ...(type !== 'net' && { entry_type: type, ...(basis === 'consumption' && { kind: type }) }),
    ...(category && { category }) })
  return <div className="bill-dashboard">
    <section className="alcor-bill-card bill-trend">
      <header className="bill-card-bar">
        <select className="bill-heading-select" aria-label="累计指标" value={metric} onChange={e => setMetric(e.target.value)}>
          {['expense','income','net'].map(key => <option key={key} value={key}>累计{names[key]}</option>)}
        </select>
        <span className="finance-caption">{start} 至 {end}</span>
      </header>
      <div className="bill-current-amount">
        <strong>{money(totals[metric + '_minor'], currency)}</strong>
        <span title={report.previous_start + ' 至 ' + report.previous_end}>
          较{report.month ? '上月' : '上年'}同期 {difference > 0n ? '+' : ''}{money(difference, currency)}
        </span>
      </div>
      <Lines {...{ report, previous, metric }} name={names[metric]}/>
      <div className="bill-explanation"><span>{explanation.text}</span>
        <button className="finance-link" onClick={() => open(metric, explanation.category)}>查看明细</button>
      </div>
    </section>
    <section className="alcor-bill-card bill-breakdown">
      <header className="bill-card-bar">
        <h2>分类统计</h2>
        <SegmentedControl id="bill-breakdown" label="分类方向" value={direction} onChange={setDirection}
          options={['expense','income'].map(value => ({ value, label: names[value] }))}/>
      </header>
      <Composition key={direction} rows={breakdown(report, direction)} total={totals[direction + '_minor']}
        direction={direction} currency={currency} basis={basis} onSelect={category => open(direction, category)}/>
    </section>
    <details className="bill-analysis-more">
      <summary>查看完整分析<IconChevronRightOutlineRegular size={15} aria-hidden="true"/></summary>
      <Analysis {...{ report, budgets, subscriptions, basis, drill, edit, ask }}/>
    </details>
  </div>
}
