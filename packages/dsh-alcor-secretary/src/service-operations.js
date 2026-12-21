import { randomUUID } from 'node:crypto'
import { minorUnits } from '../../dsh-alcor-organizer/src/records.js'

function requireCurrent(ok) { if (!ok) throw Error('请刷新后重新核对。') }

export async function organizerOperation(source,kind,command,approve,check) {
  const bill=kind==='bill'
  const records=await source.developmentRecords(kind)
  check()
  const list=records.filter(row=>row.kind===kind)
  if (!command) {
    const items=[]
    let bytes=0
    for (const row of list.sort((a,b)=>b.date.localeCompare(a.date)).slice(0,100)) {
      const {id,revision,title,date,archived}=row
      const item={id,revision,title:title.slice(0,300),date,archived:!!archived}
      if(bill) Object.assign(item,{amount:row.amount,currency:row.currency,direction:row.direction,status:row.status})
      else item.body=(row.body||'').slice(0,8000)
      bytes+=Buffer.byteLength(JSON.stringify(item))
      if(bytes>240000) break
      items.push(item)
    }
    return {items,rows:items.map(r=>[r.date,r.title,bill?r.amount+' '+r.currency:''].join(' '))}
  }
  const current=command.ref && list.find(row=>row.id===command.ref)
  if(command.ref) requireCurrent(current && current.revision===command.revision)
  if(command.op==='archive') {
    requireCurrent(!!current.archived!==command.archived)
    await approve((command.archived?'归档':'恢复')+' · '+current.date+' · '+current.title)
  } else if(command.op==='generate') {
    await approve('使用正式版已启用的本地来源（日历、事务、账单）生成今日简报并保存。\n'+command.notes)
  } else {
    requireCurrent(bill && (!current || !current.archived && current.status!=='reversed'))
    minorUnits(command.amount,current?.currency??'CNY')
  }
  check()
  await source.developmentWrite(kind,{...command,requestId:randomUUID()},check)
  return ['正式版已保存，请刷新核对。']
}

export async function schoolOperation(command,read,approve) {
  const rows=await read('list_courses',{})
  requireCurrent(Array.isArray(rows))
  if(!command) return rows.slice(0,100).map(row=>[String(row.id??'').match(/^[1-9]\d{0,18}$/)?.[0],row.name.slice(0,300)].filter(Boolean).join(' · '))
  const course=rows.find(row=>String(row.id)===command.course)
  requireCurrent(course)
  const args={course_id:command.course,assignment_id:command.assignment}
  const assignment=await read('get_assignment',args)
  const attempt=assignment.submission?.attempt
  requireCurrent(Number.isSafeInteger(attempt) && attempt>=0 && String(assignment.course_id)===command.course && String(assignment.assignment_id)===command.assignment)
  const label=[course.name,assignment.name,command.course+'/'+command.assignment,'已提交 '+attempt+' 次'].join(' · ')
  if(command.op==='assignment') return [label]
  requireCurrent(command.attempt===attempt)
  const file=await approve('向学校正式提交作业 · '+label,true)
  const result=await read('submit_assignment',{...args,expected_attempt:attempt,file_paths:[file]})
  requireCurrent(result.status==='submitted' && result.attempt===attempt+1)
  return ['学校已确认提交。']
}
