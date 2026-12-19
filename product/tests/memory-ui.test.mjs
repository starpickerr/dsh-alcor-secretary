import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clientScope, memoryArgs, memoryDraft, updateFor, memoryCall, tokenRows, scopeAllowed,
} from '../../packages/dsh-alcor-secretary/src/memory-view.js'

test('memory source navigation checks live workspace membership and ambiguity', () => {
  const office={workspaceId:'one',sessionIds:['A']}
  assert.equal(clientScope([office],'A'),'one')
  assert.equal(clientScope([office],'B'),null)
  assert.equal(clientScope([office,{workspaceId:'two',sessionIds:['A']}],'A'),null)
  assert.equal(clientScope([],null),null)
  assert.equal(scopeAllowed({memoryEligible:true},'one',[{id:'one'}]),true)
  assert.equal(scopeAllowed({memoryEligible:true},'one',[]),false)
  assert.equal(scopeAllowed({memoryEligible:true,memoryState:'upgrade'},'one',[{id:'one'}]),false)
  assert.equal(scopeAllowed({},'one',[{id:'one'}]),false)
})

test('temporary conversations, disabled preferences and missing workspace fail closed',async () => {
  const calls=[]
  const api={memory: async input=>{calls.push(input);return {ok:true,value:{}}}}
  await memoryCall(api,'settings')
  await memoryCall(api,'configure',{revision:2,patch:{enabled:false}})
  await assert.rejects(memoryCall(api,'list',{}))
  await assert.rejects(memoryCall(api,'list',{},'example',{temporary:true}))
  await memoryCall(api,'list',{},'example',{enabled:false})
  assert.deepEqual(calls.map(x=>x.method),['settings','configure','list'])
  assert.deepEqual(calls[2],{method:'list',args:{},workspaceId:'example'})
  await assert.rejects(memoryCall({memory:async()=>({ok:false,error:{message:'拒绝'}})},'settings'),/拒绝/)
})

test('memory editor strips owner metadata, preserves precision and protects session scope', () => {
  const row={text:'  示例内容 ',type:'preference',pinned:false,expiresAt:'2028-02-29T04:30:35.413Z',id:'A',scope:'course:算法',version:7,sourceId:'session',source:'user'}
  const draft=memoryDraft(row)
  assert.deepEqual(updateFor(draft,row),{id:'A',version:7,text:'示例内容',type:'preference',pinned:false,scope:'course:算法',expiresAt:row.expiresAt})
  assert.equal(updateFor({...draft,expiry:''},row).expiresAt,null)
  assert.throws(()=>updateFor({...draft,expiry:'not-a-date'},row))
  assert.throws(()=>updateFor({...draft,scopeName:''},row))
  assert.throws(()=>updateFor({...draft,scopeKind:'session'},row))
  assert.throws(()=>updateFor({...draft,text:' '}))
  const scoped={...row,scope:'session:id'}
  assert(!('scope' in updateFor(memoryDraft(scoped),scoped)))
  assert.deepEqual(memoryArgs({query:'  预算 ',type:'project',status:'',offset:20}),{query:'预算',type:'project',offset:20,limit:20})
})

test('token statistics never substitute estimates for absent measurements',()=>{
  const rows=tokenRows({core:{estimatedTokens:200,actualTokens:null,modelCalls:0},history:{estimatedTokens:100,actualTokens:0,cacheHits:3}})
  assert.equal(rows.find(r=>r.bucket==='core').actualTokens,null)
  assert.equal(rows.find(r=>r.bucket==='history').actualTokens,0)
  assert.equal(rows.find(r=>r.bucket==='history').cacheHits,3)
  for(const name of ['core','dynamic','knowledge','history','background'])assert(rows.some(r=>r.bucket===name))
})
