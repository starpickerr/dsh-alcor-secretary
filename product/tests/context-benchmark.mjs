// Offline, synthetic context routing, not an LLM benchmark. Run separately:
// node product/tests/context-benchmark.mjs [memory-count] [document-count] [idle-ms]
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { fixture, guide, followup, lessons } from './context-fixture.mjs'

const [records=10000,documents=1000,idle=10000]=process.argv.slice(2).map(Number)
for(const n of [records,documents,idle]) assert.ok(Number.isSafeInteger(n)&&n>0)
const round=x=>Math.round(x*1000)/1000
const f=await fixture()
try {
  const {prepare}=await f.route()
  const output={
    runtime:{node:process.version,platform:process.platform,arch:process.arch},
    model:null,actualInputTokens:null,actualOutputTokens:null,
    estimator:'@deepseek-ai/dsh-token-meter/estimate',trials:[],setup:{},
  }
  const enabled={enabled:true,autoRecall:true,autoCapture:true,history:true,autoArchive:true}
  await f.configure(enabled)
  async function trial(stage,text,subject,turn=1) {
    const start=performance.now()
    const idx=f.calls.length
    const injected=await prepare(text,subject,turn)
    const ms=performance.now()-start
    const calls=f.calls.slice(idx)
    const retrieval=name=>calls.find(r=>r.service===name && r.method==='recall')
    const mem=retrieval('memory'), kb=retrieval('knowledge')
    const estimated=injected.reduce((n,m)=>n+estimateMessage(m),0)
    const buckets=injected.flatMap(m=>JSON.parse(m.content[0].text.split('\n').slice(1).join('\n')))
    const row={stage,ms:round(ms),injectedEstimate:estimated,coreDynamicBackground:mem?.estimate??null,
      memoryHits:mem?.hits??0,repeatHits:mem?.cacheHits??0,workerCalls:calls.length,
      memoryMs:mem?round(mem.ms):null,libraryMs:kb?round(kb.ms):null,
      snippets:Object.fromEntries(buckets.map(b=>[b.bucket,b.items.length]))}
    output.trials.push(row)
    return row
  }
  const first=label=>{
    f.workspaces[0].sessionIds.push(label)
    return f.agent(label)
  }
  await f.memory('list')
  await f.library('search',{query:'预热'})
  assert.equal((await trial('enabled-no-data',guide,first('empty'))).injectedEstimate,0)
  await f.learn()
  await f.memory('save',{type:'learning',text:'算法复习中欠缺动态规划推导。'})
  await f.memory('save',{type:'preference',text:'算法课程统一使用 C++',scope:'course:算法'})
  await f.memory('save',{type:'goal',text:'计划完成算法期末考试。'})
  f.events.set('first',[{type:'user/message',surfaceOp:'append',seq:1,
    data:{source:{kind:'user'},content:[{type:'text',text:'算法复习先学图论，再看动态规划。'}]}}])
  await f.configure({enabled:false})
  const off=await trial('disabled',guide,first('disabled'))
  assert.equal(off.memoryMs,null)
  await f.configure({enabled:true})
  assert.equal((await trial('enabled-miss','帮我挑一把轻便的晴雨伞。',first('miss'))).injectedEstimate,0)
  const small=await trial('small',guide,first('few'))
  assert.deepEqual(small.snippets,{memory:3,knowledge:4})
  let start=performance.now()
  for(let i=0;i<records;i++) await f.memory('save',{text:'档案 '+i+'：热带植物观察数据。',type:'background'})
  output.setup.saveMemoryMs=round(performance.now()-start)
  start=performance.now()
  for(let i=0;i<documents;i++) await f.library('save',{title:'植物记录 '+i,text:'雨量与日照数值表，观察记录编号 '+i+'。'})
  output.setup.saveDocumentsMs=round(performance.now()-start)
  output.setup.documents=documents+lessons.length
  output.setup.records=(await f.memory('list')).total
  assert.equal(output.setup.records,records+3)
  const series=first('repeat')
  const large=await trial('large',guide,series)
  assert.deepEqual(large.snippets,small.snippets)
  assert.deepEqual(large.coreDynamicBackground,small.coreDynamicBackground)
  for(let turn=2;turn<=4;turn++) {
    const row=await trial('repeat-'+turn,guide,series,turn)
    assert.equal(row.injectedEstimate,0)
  }
  const resumed=await trial('new-session',followup,first('resume'))
  assert.equal(resumed.snippets.history,1)
  await trial('deep','请深入分析算法期末课程全部讲义、历史作业和研究资料，整理复习指南。',first('deep'))
  assert.equal((await trial('large-miss','帮我挑一把轻便的晴雨伞。',first('other-miss'))).injectedEstimate,0)
  for(const [name,text] of [['chat','你好'],['math','13 + 19 = ?']]) {
    const row=await trial(name,text,first(name))
    assert.equal(row.workerCalls,0)
    assert.equal(row.injectedEstimate,0)
  }
  const before=await f.memory('usage')
  const idx=f.calls.length
  start=performance.now()
  await wait(idle)
  output.idle={ms:round(performance.now()-start),contextCalls:f.calls.length-idx}
  const after=await f.memory('usage')
  assert.deepEqual(before.totals,after.totals)
  assert.equal(output.idle.contextCalls,0)
  output.measuredByWorker=after.totals
  for(const bucket of Object.values(after.totals))assert.equal(bucket.modelCalls,0)
  console.log(JSON.stringify(output,null,2))
} finally {await f.close()}
