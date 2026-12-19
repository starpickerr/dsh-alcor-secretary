import React from 'react'

export function RecordSource({record, detailed=false}) {
  const raw = record.business ?? {}
  const task = record.kind === 'task'
  const child = raw.source_type === 'alcor_subtask'
  const legacy = raw.apple?.legacy_local
  const apple = !legacy && (!child && raw.apple || raw.source_type === 'apple_reminder' || raw.source_type === 'apple_calendar')
  const readOnly = raw.apple?.can_modify === false
  const source = legacy ? '旧版本地' : child ? 'Alcor 子事务' : !apple ? 'Alcor 本地' : task ? 'Apple 提醒事项' : 'Apple 日历'
  const caption = source + (readOnly ? ' · 只读' : apple ? ' · 读写' : '')
  const path = !apple ? 'M3 4h18v12H3z M8 20h8 M12 16v4'
    : task ? 'M9 6h12M9 12h12M9 18h12 M3 6h1M3 12h1M3 18h1'
    : 'M3 5h18v16H3z M3 10h18M8 3v4M16 3v4'
  return <span className="alcor-record-source" data-apple={!!apple} title={caption} aria-label={caption} role="img">
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg>
    {readOnly && <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>}
    {detailed && caption}
  </span>
}
