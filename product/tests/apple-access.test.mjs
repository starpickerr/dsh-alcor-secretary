import test from 'node:test'
import assert from 'node:assert/strict'
import { schemas } from '../../packages/dsh-alcor-organizer/src/remote.js'

const accepts = request => schemas.appleSource[0].safeParse(request).success

test('Apple permission actions accept only a domain, never a caller-provided launch target', () => {
  for (const action of ['state','dismiss','authorize','privacy']) {
    for (const domain of ['tasks','calendar']) {
      assert.ok(accepts({action,domain}))
      assert.ok(!accepts({action,domain,url:'file:///tmp'}))
      assert.ok(!accepts({action,domain,access:'write'}))
    }
    assert.ok(!accepts({action,domain:'other'}))
  }
})

test('partial calendar view accepts bounded, typed reads only', () => {
  const tasks = {action:'range', domain:'tasks', start:'2026-03-01', end:'2026-04-01'}
  const events = {action:'range', domain:'calendar', start:'2026-03-01T00:00:00Z', end:'2026-04-01T00:00:00Z'}
  for (const input of [tasks,events]) {
    assert.ok(accepts(input))
    assert.ok(!accepts({...input,end:input.start}))
    assert.ok(!accepts({...input,end:input.end.replace('2026','2028')}))
    assert.ok(!accepts({...input,domain:input===tasks?'calendar':'tasks'}))
    assert.ok(!accepts({...input,method:'create_todo'}))
  }
})

test('only local or a concrete scoped group can become the default', () => {
  const input = {action:'default',domain:'tasks',group:'local'}
  assert.ok(accepts(input))
  assert.ok(accepts({...input, group:'ek:'+'c'.repeat(64)}))
  assert.ok(!accepts({...input,group:'iCloud'}))
  assert.ok(!accepts({...input,access:'write'}))
})

test('explicit destination wins; never silently choose the first writable Apple group', async () => {
  const {newDestination} = await import('../../packages/dsh-alcor-secretary/src/organizer-actions.js')
  const local = {id:'local-id'}, cloud = {id:'ek:1',apple:{direct:true,can_modify:true}}
  assert.equal(newDestination([cloud]),'__default__')
  assert.equal(newDestination([cloud,local]),local.id)
  assert.equal(newDestination([cloud,local],cloud.id),cloud.id)
  cloud.apple.default = true
  assert.equal(newDestination([local,cloud],'all'),cloud.id)
  assert.equal(newDestination([local,cloud],local.id),local.id)
  cloud.apple.can_modify = false
  assert.equal(newDestination([local,cloud]),cloud.id)
  assert.equal(newDestination([local],'ek:missing'),'ek:missing')
})

test('Mac always uses Apple, never local or an arbitrary first group', async () => {
  const {newDestination} = await import('../../packages/dsh-alcor-secretary/src/organizer-actions.js')
  const local = {id:'local'}, first = {id:'ek:first',apple:{direct:true,can_modify:true}}
  const system = {id:'ek:system',apple:{direct:true,default:true,can_modify:true}}
  assert.equal(newDestination([local,first,system],'all',true),system.id)
  assert.equal(newDestination([local,first,system],first.id,true),first.id)
  assert.equal(newDestination([local,first],'all',true),'__apple__')
  assert.equal(newDestination([local,first],'all',false),local.id)
})

test('task details follow only the acknowledged Apple version, never a lookalike or next occurrence', async()=>{
  const {refreshTaskDetails,appleTaskRecord}=await import('../../packages/dsh-alcor-secretary/src/task-focus.js')
  const row={id:'ek:old',title:'Step',apple:{direct:true},status:'todo'}
  const previous={record:appleTaskRecord(row)}
  const saved={...row,id:'ek:new',status:'completed',title:'Updated'}
  assert.equal(refreshTaskDetails(previous,[],null),null)
  assert.equal(refreshTaskDetails(previous,[appleTaskRecord(saved)],null),null)
  assert.equal(refreshTaskDetails(previous,[appleTaskRecord(saved)],'ek:other'),previous)
  const next=refreshTaskDetails(previous,[appleTaskRecord(saved)],'ek:old')
  assert.equal(next.record.status,'done')
  assert.equal(next.record.title,'Updated')
  assert.equal(next.record.id,'ek:new')
  assert.equal(refreshTaskDetails(previous,[appleTaskRecord({...saved,repeat_frequency:'weekly'})],'ek:old'),null)
})
