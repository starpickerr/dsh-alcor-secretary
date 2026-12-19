import test from 'node:test'
import assert from 'node:assert/strict'
import { outlineSections, flowchart, safeMarkdown, replaceRange, tagList } from '../../packages/dsh-alcor-secretary/src/knowledge-document.js'

test('outline anchors ignore fenced examples, support Unicode and long unbroken text',()=>{
  const parts=outlineSections('# 读书 📖\n~~~js\n# example\n~~~\n## 第二章\n正文')
  assert.deepEqual(parts.map(s=>s.title),['读书 📖','第二章'])
  assert.equal(parts.map(s=>s.text).join(''),'# 读书 📖\n~~~js\n# example\n~~~\n## 第二章\n正文')
  const large='🌙'.repeat(81000)
  const chunks=outlineSections(large)
  assert.ok(chunks.length>2)
  assert.equal(chunks.map(s=>s.text).join(''),large)
  assert.ok(chunks.every(s=>!/[\ud800-\udbff]$/.test(s.text)))
})

test('Mermaid supported syntax builds static nodes, refusing directives, links and excessive complexity',()=>{
  const diagram=flowchart('flowchart LR\n A[读书] -->|笔记| B(归纳) --> C\nA --> D')
  assert.equal(diagram.nodes.length,4)
  assert.equal(diagram.edges.length,3)
  assert.equal(diagram.edges[0].label,'笔记')
  for(const code of ['graph TD\nA-->B\nclick A "https://invalid"', 'graph TD\nA[<svg/onload=1>]-->B', 'graph TD\n'+Array.from({length:200},(_,i)=>'A-->B'+i).join('\n'),'%%{init: {}}%%\ngraph TD\nA-->B','graph TD\nA-->B\nB-->A']){
    assert.equal(flowchart(code),null)
  }
})

test('external images never auto-load, code and formulas are preserved, edits use textarea offsets',()=>{
  const safe=safeMarkdown('![track](https://invalid)\n![private][a]\n\n[a]: https://invalid\n```js\n![snippet]\n```\n$x^2$')
  assert.ok(!safe.includes('![track]')&&!safe.includes('![private]'))
  assert.ok(safe.includes('![snippet]')&&safe.includes('$x^2$'))
  assert.equal(replaceRange('📖abc',2,5,'**','**').value,'📖**abc**')
  assert.deepEqual(tagList('研究、课程，课程, AI '),['研究','课程','AI'])
})

test('document creation never falls back from stale or ambiguous sessions to a global or unrelated workspace',async()=>{
  const {documentPlacement}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  const a={workspaceId:'a',sessionIds:['one']}, b={workspaceId:'b',sessionIds:['two']}
  assert.equal(documentPlacement([a],'stale'),null)
  assert.equal(documentPlacement([a,b]),null)
  assert.equal(documentPlacement([a,a],'one'),null)
  assert.deepEqual(documentPlacement([a,b],'two'),{workspaceId:'b',sessionId:'two'})
  assert.deepEqual(documentPlacement([a]),{workspaceId:'a'})
  assert.deepEqual(documentPlacement([a,b],undefined,'b'),{workspaceId:'b'})
})

test('every desktop knowledge request carries the captured scope; stale reads are discarded',async()=>{
  const {scopedLibrary}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  let active={sessionId:'s1',workspaceId:'work'}
  const seen=[]
  const library=scopedLibrary({business:async request=>{seen.push(request);return {ok:true}}},active,()=>active)
  for(const method of ['search','read','links','create_note','import','versions','batch','original']){
    await library.business({domain:'knowledge',method,workspaceId:'wrong'})
    assert.equal(seen.at(-1).workspaceId,'work')
    assert.equal(seen.at(-1).sessionId,'s1')
  }
  const pending=library.business({domain:'knowledge',method:'read'})
  active={sessionId:'s2',workspaceId:'other'}
  await assert.rejects(pending,/已变化/)
  await assert.rejects(library.business({method:'create_note'}),/已变化/)
  assert.equal(seen.length,9)
})

test('DSH workspace data source retains this for detached React snapshots, subscriptions, changes and cleanup',async()=>{
  const {workspaceSubscription}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  class WorkspaceStore {
    listeners=new Set()
    snapshot={items:[{workspaceId:'a',sessionIds:['s1']}]}
    refreshSnapshot(){return this.snapshot}
    getSnapshot(){return this.refreshSnapshot()}
    subscribe(fn){this.listeners.add(fn);return ()=>this.listeners.delete(fn)}
    replace(items){this.snapshot={items};for(const fn of this.listeners)fn()}
  }
  const store=new WorkspaceStore()
  const {subscribe,getSnapshot}=workspaceSubscription(store)
  const snapshots=[getSnapshot()]
  const remove=subscribe(()=>snapshots.push(getSnapshot()))
  assert.equal(getSnapshot(),snapshots[0])
  store.replace([{workspaceId:'b',sessionIds:['s2']}])
  remove()
  store.replace([])
  assert.deepEqual(snapshots.map(value=>value.items[0].workspaceId),['a','b'])
  assert.equal(store.listeners.size,0)
})

test('turn receipts are scoped, archive first, deduplicated, and retain only verified version/page identities',async()=>{
  const {turnCandidates,verifiedSources,turnStatus}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  const old={id:'old',revision:2,title:'old title',page:1,start:3,stop:9}
  const fresh={id:'new',revision:3,title:'new title',page:2}
  const api={contextStatus:async request=>{
    assert.equal(request.sessionId,'one')
    return {ok:true,value:request.turn===2?{sources:[old,fresh],archive:fresh}:{sources:[],archive:null}}
  }}
  const lookup=[{root:{name:'alcor_knowledge',content:[{type:'text',text:JSON.stringify({items:[old,fresh,{id:123}]})}]}}]
  const result=turnCandidates(lookup,await turnStatus(api,'one',2))
  assert.equal(result.length,2)
  assert.equal(result[0].id,'new')
  assert.equal(result[0].archivedResult,true)
  assert.equal(result[1].id,'old')
  assert.equal(result[1].start,3)
  assert.equal(result[1].stop,9)
  assert.ok(!JSON.stringify(result).includes('old title'))
  const rows=verifiedSources(result,{items:[{...old,revision:1},{...fresh,page:3}]})
  assert.deepEqual(rows,[])
  assert.equal(verifiedSources(result,{items:[fresh]})[0].title,'new title')
  assert.deepEqual(turnCandidates([],await turnStatus(api,'one',3)),[])
  assert.deepEqual(turnCandidates([],await turnStatus(api,'one',undefined)),[])
  assert.deepEqual(turnCandidates([{root:{name:'alcor_knowledge',content:[{type:'text',text:'{"items":"bad"}'}]}}],null),[])
})

test('an open or superseded turn cannot display the previous status, excerpts bind to exact revision and Unicode offsets',async()=>{
  const {completedTurn,referenceExcerpt}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  const timeline={turnOrder:[1],turns:new Map([[1,{status:'open'}]])}
  const chat={getSnapshot:()=>({timeline})}
  assert.equal(completedTurn(chat,{turn:1}),null)
  timeline.turns.get(1).status='closed'
  assert.equal(completedTurn(chat,{turn:1}),1)
  timeline.turnOrder.push(2)
  assert.equal(completedTurn(chat,{turn:1}),null)
  const source={id:'a',text:'🌙原文片段',revision:2}
  const target={id:'a',section:'page',start:1,stop:3,page:1,revision:2}
  assert.equal(referenceExcerpt(source,target,1).snippet,'原文')
  assert.equal(referenceExcerpt(source,target,2),null)
  assert.equal(referenceExcerpt({...source,revision:3},target,1),null)
})

test('readable versions hide control lines without dropping paragraph indentation or literal signs',async()=>{
  const {readableChanges}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  assert.deepEqual(readableChanges('--- 1\n+++ 2\n@@ -2,2 +3,2 @@\n   背景\n--- 标题\n+++ 标题'),[
    {change:'range',text:'原第 2 行 → 现第 3 行'},
    {change:'context',text:'  背景'},
    {change:'remove',text:'-- 标题'},
    {change:'add',text:'++ 标题'},
  ])
})

test('a protected draft is never mislabeled as an archive or overwritten by a retrieved snippet', async()=>{
  const {turnCandidates,verifiedSources}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  const original={id:'manual',revision:3,title:'Private draft',page:1,reason:'confirmation_required'}
  const status={confirmation:original,archive:null,sources:[{...original,start:7,stop:20},{id:'other',revision:1}]}
  const candidates=turnCandidates([],status)
  assert.equal(candidates.length,2)
  assert.equal(candidates[0].confirmation,true)
  assert.equal(candidates[0].archivedResult,false)
  assert.equal(candidates[1].confirmation,false)
  assert.ok(!JSON.stringify(candidates).includes('Private draft'))
  assert.deepEqual(verifiedSources(candidates,{items:[]}),[])
  assert.equal(verifiedSources(candidates,{items:[original]})[0].confirmation,true)
  assert.deepEqual(turnCandidates([],{confirmation:{...original,reason:'ambiguous'}}),[])
  assert.deepEqual(turnCandidates([],{archive:{...original,saved:false}}),[])
})

test('copying a legacy source needs an explicit current document version and a bound owner workspace',async()=>{
  const {copyRequest}=await import('../../packages/dsh-alcor-secretary/src/knowledge-document.js')
  const row={id:'original',revision:4,workspace:false,archived:0,historical:false,title:'sensitive'}
  assert.deepEqual(copyRequest(row,'active'),{id:'original',revision:4})
  assert.equal(copyRequest(row,null),null)
  for(const patch of [{workspace:true},{workspace:undefined},{archived:1},{historical:true},{revision:0}]){
    assert.equal(copyRequest({...row,...patch},'active'),null)
  }
})
