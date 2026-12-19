import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeSources, selectCourseScope, briefingScope, visibleBriefingDetail } from '../../packages/dsh-alcor-secretary/src/briefing-source-selection.js'

test('discovery preserves the saved course scope and disconnected sources', () => {
  const source = { source: 'elearning', accountId: 'school', tool: 'mcp__elearning__fetch', arguments: { course_ids: ['12'], offset: 0 } }
  const stale = { source: 'email', accountId: 'removed' }
  assert.deepEqual(mergeSources([source, stale], [{ ...source, arguments: {} }]), [source, stale])
  assert.equal(briefingScope(source), '已选择 1 门课程')
})

test('course selection cannot accidentally turn an empty subset into all courses', () => {
  const source = { source: 'elearning', arguments: { course_ids: ['old'], page_size: 50 } }
  assert.throws(() => selectCourseScope(source, false, []), /至少选择/)
  assert.deepEqual(selectCourseScope(source, false, ['12', '12']).arguments, { course_ids: ['12'], page_size: 50 })
  assert.deepEqual(selectCourseScope(source, true, []).arguments, { page_size: 50 })
  assert.deepEqual(source.arguments.course_ids, ['old'])
})


test('current report shows only selected sources, accounts and courses while history stays intact', () => {
  const rows = [{source:'alcor_tasks',account_id:'local'}, {source:'email',account_id:'other'},
    {source:'elearning',account_id:'school',metadata:{course_id:'one'},payload:{course_id:'one',resource_type:'assignment'}},
    {source:'elearning',account_id:'school',metadata:{course_id:'two'},payload:{course_id:'two',resource_type:'assignment'}}]
  const detail={briefing:{body:'Old body includes unselected sources',source_windows:{tasks:{source:'alcor_tasks',account_id:'local'},school:{source:'elearning',account_id:'school'}}},mail:rows,items:rows}
  const sources=[{source:'elearning',accountId:'school',arguments:{course_ids:['one']}}]
  const visible=visibleBriefingDetail(detail,sources)
  assert.deepEqual(visible.items,[rows[2]])
  assert.deepEqual(visible.mail,[rows[2]])
  assert.deepEqual(Object.keys(visible.briefing.source_windows),['school'])
  assert.equal(visible.briefing.body,'')
  assert.equal(visible.scopeChanged,true)
  assert.equal(visibleBriefingDetail(detail,sources,true),detail)
  assert.equal(visibleBriefingDetail(detail,[]).items.length,0)
  assert.deepEqual(visibleBriefingDetail(detail,[]).briefing.source_windows,{})
})

test('historical source identifiers remain visible under the new local selection', () => {
  const row = { source: 'stella_tasks', account_id: 'local' }
  const detail = { briefing: { body: 'preserved', source_windows: { old: row } }, mail: [row], items: [row] }
  const result = visibleBriefingDetail(detail, [{ source: 'alcor_tasks', accountId: 'local' }])
  assert.deepEqual(result.items, [row])
  assert.equal(result.briefing.body, 'preserved')
  assert.equal(briefingScope({ source: 'stella_tasks' }), '未归档事务')
})

test('email cards aggregate accounts without subscribing, expose no addresses, and preserve unavailable selections', async () => {
  const { briefingSourceCards, sourceOwner } = await import('../../packages/dsh-alcor-secretary/src/briefing-source-selection.js')
  const accounts = ['one', 'two', 'three'].map(accountId => ({ source: 'email', accountId, label: accountId + '@private.test', tool: 'mcp__email__fetch_messages', arguments: { account_id: accountId } }))
  const saved = [{ ...accounts[0], arguments: { account_id: 'one', folder: 'selected-folder' } }, accounts[1]]
  const snapshot = JSON.stringify(saved)
  const cards = briefingSourceCards(saved, { sources: accounts, connections: [{ package: '@starpickerr/dsh-email', status: 'ready' }] })
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0], { key: 'email', package: '@starpickerr/dsh-email', title: 'Email', count: 3, selected: 2, unavailable: 0, connection: 'ready' })
  assert(!JSON.stringify(cards).includes('@private.test'))
  assert.equal(JSON.stringify(saved), snapshot)
  assert.equal(briefingSourceCards([], { sources: accounts })[0].selected, 0)
  assert.equal(briefingSourceCards(saved, { sources: [], connections: [] })[0].unavailable, 2)
  assert.equal(sourceOwner({ source: 'elearning' }), '@starpickerr/dsh-fudan-elearning')
  assert.equal(sourceOwner({ source: 'calendar_agenda' }), '@starpickerr/dsh-alcor-secretary')
})


test('current report preserves rule-selected announcements and files in the selected course', () => {
  const rows = ['assignment','announcement','file'].map(resource_type => ({source:'elearning',account_id:'school',payload:{course_id:'one',resource_type}}))
  const detail = {briefing:{body:'rule-selected items',source_windows:{}},mail:rows,items:rows}
  const result = visibleBriefingDetail(detail,[{source:'elearning',accountId:'school',arguments:{course_ids:['one']}}])
  assert.deepEqual(result.items,rows)
  assert.equal(result.briefing.body,detail.briefing.body)
})

test('contracted scope strips composite text, members and old title but preserves history',()=>{
  const sources=[{source:'elearning',accountId:'A',arguments:{filters:{course_ids:['1'],resource_types:['grade']}}}]
  const grade={source:'elearning',account_id:'A',payload:{course_id:'1',resource_type:'grade',_briefing_members:[{title:'secret'}],_briefing_report:'secret'}}
  const hidden={source:'elearning',account_id:'A',payload:{course_id:'1',resource_type:'course_grade'}}
  const detail={items:[grade,hidden],mail:[],briefing:{title:'secret',body:'secret'}}
  assert.equal(JSON.stringify(visibleBriefingDetail(detail,sources)).includes('secret'),false)
  assert.equal(visibleBriefingDetail(detail,sources,true),detail)
})

test('new providers keep distinct identities and own their filters, even with school-like field names', () => {
  const first = { source:'plugin:notes:course:one', accountId:'two', tool:'notes_briefing_fetch',
    arguments:{ source_id:'course:one', filters:{ course_ids:['1'], resource_types:['note'] } } }
  const second = { ...first, source:'plugin:notes:course', accountId:'one:two', arguments:{source_id:'course'} }
  assert.deepEqual(mergeSources([first], [second]), [second, first])
  const item = {source:first.source, account_id:first.accountId, payload:{title:'Notes'}}
  const detail = { briefing:{source_windows:{}}, mail:[item], items:[item] }
  assert.deepEqual(visibleBriefingDetail(detail,[first]).items, [item])
})

test('changing a provider filter hides its old text and coverage until a new report is generated', () => {
  const source = { source: 'plugin:notes:inbox', accountId: 'local', tool: 'notes_briefing_fetch',
    method: 'briefing_fetch', arguments: { source_id: 'inbox', filters: { folders: ['work'] } } }
  const item = { source: source.source, account_id: 'local', title: 'work note' }
  const task = { source: 'alcor_tasks', account_id: 'local' }
  const local = { source: 'alcor_tasks', accountId: 'local' }
  const scope = JSON.stringify({ ...source, arguments: { filters: { folders: ['work'] }, source_id: 'inbox' } })
  const detail = { briefing: { title: 'work note', body: 'work note', source_windows: {
    notes: { source: item.source, account_id: 'local', scope }, task,
  } }, mail: [item], items: [task, item] }
  const changed = { ...source, arguments: { ...source.arguments, filters: { folders: ['study'] } } }
  const current = visibleBriefingDetail(detail, [local, { ...source, label: 'New label' }])
  assert.deepEqual(current.items, [task, item])
  assert.equal(current.scopeChanged, false)
  const filtered = visibleBriefingDetail(detail, [local, changed])
  assert.deepEqual(filtered.items, [task])
  assert.deepEqual(filtered.mail, [])
  assert.deepEqual(filtered.briefing.source_windows, { task })
  assert.equal(filtered.briefing.body, '')
  assert.equal(filtered.briefing.title, '')
  assert.equal(visibleBriefingDetail(detail, [local, changed], true), detail)
  detail.briefing.source_windows.notes.scope = '{'
  assert.deepEqual(visibleBriefingDetail(detail, [local, source]).items, [task])
})
