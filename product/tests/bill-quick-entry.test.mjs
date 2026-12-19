import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

const bundle=await build({entryPoints:[fileURLToPath(new URL('../../packages/dsh-alcor-secretary/src/bill-editor.jsx',import.meta.url))],
  write:false,bundle:true,platform:'node',format:'cjs',packages:'external',loader:{'.svg':'dataurl'}})
const require=createRequire(import.meta.url)

function editor(record) {
  const values=[]
  let index,submitted,fields
  const React={
    createElement:(type,props,...children)=>({type,props:props||{},children}),
    useEffect(){},
    useState(initial){
      const key=index++
      if(!(key in values))values[key]=typeof initial==='function'?initial():initial
      return [values[key],v=>values[key]=typeof v==='function'?v(values[key]):v]
    },
  }
  const module={exports:{}}
  new Function('module','exports','require',bundle.outputFiles[0].text)(module,module.exports,
    name=>name==='react'?React:name.startsWith('@deepseek-ai/')?{}:require(name))
  function visit(node) {
    if(Array.isArray(node))return node.forEach(visit)
    if(!node?.props)return
    if(node.props.label)fields.set(node.props.label,node.props)
    if(node.props.className==='finance-disclose')fields.set('more',node.props)
    visit(node.children)
  }
  function render() {
    index=0;fields=new Map()
    const form=module.exports.BillEditor({record,save:v=>{submitted=v}})
    visit(form)
    return form
  }
  return {
    fields(){render();return fields},
    change(label,value){render();fields.get(label).onChange(value)},
    toggle(){render();fields.get('more').onClick()},
    async submit(){await render().props.onSubmit({preventDefault(){}});return submitted},
  }
}

test('new everyday bill is amount-first, dated today, with only essential fields',async()=>{
  const ui=editor()
  const fields=ui.fields()
  assert.equal(fields.keys().next().value,'金额')
  assert.equal(fields.get('金额')['data-modal-autofocus'],true)
  assert.equal(fields.get('交易类型').value,'expense')
  assert.equal(fields.get('币种').value,'CNY')
  const now=new Date()
  assert.equal(fields.get('发生时间').value.slice(0,10),[now.getFullYear(),...([now.getMonth()+1,now.getDate()].map(x=>String(x).padStart(2,'0')))].join('-'))
  assert.ok(fields.get('标题').required)
  assert.ok(!fields.get('分类').required)
  for(const key of ['支付渠道','商家 / 交易对方','资金账户','备注','项目','标签'])assert.equal(fields.has(key),false)
  ui.change('标题','午餐');ui.change('金额','26.50')
  ui.toggle();ui.change('支付渠道','现金');ui.toggle()
  const payload=await ui.submit()
  assert.equal(payload.amount_minor,2650)
  assert.equal(payload.channel,'现金')
  assert.equal(payload.category,'')
})

test('special transactions keep required direction/transfer UI; editing preserves collapsed fields and exact original instant',async()=>{
  const ui=editor({title:'Entry',amount:'7',currency:'USD',direction:'income',details:'memo',business:{
    kind:'income',status:'posted',occurred_at:'2026-03-26T11:03:00-05:00',counterparty:'Store',channel:'cash',
    account_id:'a',tags:['保留'],project:'项目',fixed:true,exclude_budget:true}})
  ui.change('标题','更名')
  const saved=await ui.submit()
  assert.equal(saved.occurred_at,'2026-03-26T11:03:00-05:00')
  assert.equal(saved.note,'memo')
  assert.deepEqual([saved.account_id,saved.channel,saved.counterparty,saved.project,saved.fixed,saved.exclude_budget],['a','cash','Store','项目',true,true])
  assert.deepEqual(saved.tags,['保留'])
  ui.change('交易类型','transfer')
  assert.ok(ui.fields().has('转入账户') && ui.fields().has('转出账户'))
  ui.change('交易类型','adjustment')
  assert.ok(ui.fields().has('收支方向'))
})

test('collapsed exchange details and split totals cannot bypass required-field validation',async()=>{
  const base={title:'拆分',amount:'7',currency:'CNY',direction:'expense',business:{kind:'expense',status:'posted',occurred_at:'2026-01-02T03:04:05+08:00'}}
  const ui=editor({...base,business:{...base.business,fx:{rate:'0.14',currency:'USD',source:'测试',at:'2026-01-02T00:00:00Z'}}})
  ui.change('汇率来源','')
  ui.toggle()
  assert.equal(await ui.submit(),undefined)
  assert.ok(ui.fields().get('汇率来源').required)
  const split=editor({...base,business:{...base.business,splits:[{category:'早',amount_minor:300},{category:'晚',amount_minor:400}]}})
  split.change('拆分金额 1','1')
  split.toggle()
  assert.equal(await split.submit(),undefined)
  assert.ok(split.fields().get('拆分金额 1').required)
})
