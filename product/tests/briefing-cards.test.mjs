import test from 'node:test'
import assert from 'node:assert/strict'
import { cardsFor, evidenceFor, choicesFor, filteredRuns, originTarget } from '../../packages/dsh-alcor-secretary/src/briefing-cards.js'

const sources = [0,1,2,3].map(i=>({source:'email',accountId:'box'+i,label:'email (abc'+i+'@example.org)',arguments:{account_id:'m'+i}}))
function sample(count=5){
  const items=[], mail=[], source_windows={}
  for(let i=0;i<count+3;i++){
    const course=i>=count
    const source=course?'elearning':'email',account_id=course?'campus':'box'+i%4
    const id='original-'+i
    const title=i<3?'Security alert':'事项'+i
    const snippet='摘要'+i
    source_windows[account_id]={source,account_id,start:'2026-12-20T12:00Z',end:'2026-12-21T12:00Z'}
    mail.push({id,source,account_id,source_id:'mid'+i,category:'selected',body:'正文'+i,title,metadata:{recipients:'to'+i+'@example.org'},sender_email:'from@example.org'})
    items.push({id:'card-'+i,source,account_id,source_item_id:id,title,snippet,payload:{}})
  }
  const lines=['**考试前**　核对安全设置','评教','领域模型','跟进项目','课程资料','其他活动']
  for(let i=0;i<items.length;i++){
    const n=i<3?0:i<5?1:i-3
    items[i].payload._briefing_entry={heading:n<3?'今日重点':'其他动态',position:n<3?n:n-3,text:lines[n]}
  }
  const body='## 今日重点\n\n'+lines.slice(0,3).join('\n\n')+'\n\n> **AI 建议**：复习\n\n## 其他动态\n\n'+lines.slice(3,count).join('\n\n')
  return {briefing:{body,source_windows,mail_snapshot_available:true},mail,items:items.reverse()}
}
for(const n of [5,6])test('preserve '+(n+3)+' original documents in '+n+' actionable events',()=>{
  const detail=sample(n),cards=cardsFor(detail),stats=evidenceFor(detail,sources)
  assert.equal(cards.length,n)
  assert.equal(cards.filter(c=>c.other).length,n-3)
  assert.equal(cards.flatMap(c=>c.originals).length,n+3)
  assert.equal(cards[0].deadline,'考试前')
  assert.equal(cards[2].advice,'复习')
  assert.equal(cards[0].originals.length,3)
  assert.equal(cards[0].target.id,'card-0')
  assert.equal(cards[0].originals[0].body,'正文0')
  assert.equal(originTarget(cards[0].originals[1],sources).mailbox,'m1')
  assert.equal(stats.groups.length,2)
  assert.equal(stats.groups.find(g=>g.source==='email').accounts.length,4)
  assert.equal(stats.groups.reduce((n,g)=>n+g.selected,0),n+3)
  assert.ok(stats.shared)
  detail.actions={'card-1':{todo:{target_id:'exists'}}}
  assert.equal(cardsFor(detail)[0].canCreate,false)
})
test('distinct collection windows, filtered rows, third source without results',()=>{
  const detail=sample()
  detail.briefing.source_windows.extra={source:'plugin:news',account_id:'test',uncovered:true,start:'2026-12-21T00:00Z',end:'2026-12-21T12:00Z'}
  detail.mail.push({...detail.mail[1],id:'x',category:'filtered'})
  const stats=evidenceFor(detail,sources)
  assert.equal(stats.groups.length,3)
  assert.equal(stats.shared,null)
  assert.equal(stats.groups.find(g=>g.source==='email').filtered,1)
  assert.equal(stats.groups.find(g=>g.source==='plugin:news').candidate,0)
  assert.ok(stats.incomplete)
})
test('only one copy of current snapshot, excluding failed attempts, keep actual run revision',()=>{
  const detail=sample()
  Object.assign(detail.briefing,{status:'completed',generated_at:'2026-12-21T22:00:00Z'})
  detail.revisions=[{number:3,status:'completed',created_at:detail.briefing.generated_at},{number:2,status:'failed'},{number:1,status:'partial',created_at:'2026-12-21T08:00:00Z'}]
  assert.deepEqual(choicesFor(detail).map(x=>x.number),[0,1])
  const rows=['completed','failed','cancelled'].map((phase,i)=>({phase,createdAt:'2026-12-0'+(8-i)+'T21:00:00Z'}))
  assert.equal(filteredRuns(rows,'failed',7,'2026-12-14','Asia/Shanghai').length,1)
  assert.equal(filteredRuns(rows,'all',30,'2026-12-14','Asia/Shanghai').length,3)
})
test('a course permalink joins an email and an assignment across sections without joining namesakes',()=>{
  const detail=sample()
  const link='https://campus.example.org/courses/12/assignments/789'
  detail.mail[3].body='请复习 [要求]('+link+'?utm_source=email)'
  detail.mail[6].url=link
  detail.mail[7].title=detail.mail[6].title
  detail.mail[7].url=link.replace('/12/','/13/')
  const result=cardsFor(detail)
  assert.equal(result.length,4)
  assert.deepEqual(result[1].originals.map(o=>o.source),['email','email','elearning'])
  assert.equal(result.filter(c=>c.other).length,1)
})
test('a summary of several assignments or a generic link cannot bridge unrelated events',()=>{
  const detail=sample()
  const url='https://example.org/courses/1/assignments/2'
  detail.mail[4].body=url+' and '+url+'0'
  detail.mail[6].url=url
  detail.mail[7].url=url+'0'
  assert.equal(cardsFor(detail).length,5)
  detail.mail[4].url=detail.mail[6].url='https://example.org/login'
  detail.mail[4].title=detail.mail[6].title='课程更新'
  assert.equal(cardsFor(detail).length,5)
})
test('one saved email thread retains all selected originals and the correct mailbox even without web URLs',()=>{
  const detail=sample()
  const thread=detail.items.find(r=>r.id==='card-0')
  thread.payload._briefing_members=[0,1,2].map(i=>({id:'original-'+i}))
  detail.items=detail.items.filter(r=>!['card-1','card-2'].includes(r.id))
  detail.mail[1].url='mid:message@example.org'
  const cards=cardsFor(detail)
  assert.equal(cards[0].originals.length,3)
  assert.equal(cards[0].target,thread)
  const second=cards[0].originals[1]
  assert.deepEqual(originTarget(second,sources),{mailbox:'m1',account_id:'box1',source_id:'mid1'})
  assert.equal(second.sender_email,'from@example.org')
  assert.equal(second.metadata.recipients,'to1@example.org')
  assert.equal(originTarget(second,[]),undefined)
  assert.equal(originTarget({url:'javascript:alert(1)'},sources),undefined)
})
