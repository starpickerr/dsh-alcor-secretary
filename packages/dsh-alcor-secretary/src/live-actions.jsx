import React,{useState} from 'react'
import {Button} from '@deepseek-ai/dsh-client-ui-primitives'

function BillForm({row,run,busy,close}) {
  return <form className="dev-confirm" onSubmit={e=>{
    e.preventDefault()
    run({op:'bill',...Object.fromEntries(new FormData(e.currentTarget)),...(row.id?{ref:row.id,revision:row.revision}:{})})
    close()
  }}>
    <input aria-label="账单名称" name="title" placeholder="账单名称" defaultValue={row.title} required maxLength={160}/>
    <input aria-label="金额" name="amount" placeholder={'金额 · '+(row.currency||'CNY')} defaultValue={row.amount} inputMode="decimal" required/>
    <input type="date" aria-label="发生日期" name="date" defaultValue={row.date} required/>
    <select aria-label="收支" name="direction" defaultValue={row.direction||'expense'}><option value="expense">支出</option><option value="income">收入</option></select>
    <div className="dev-actions"><Button type="button" variant="ghost" onClick={close}>取消</Button><Button type="submit" disabled={busy}>保存到正式版</Button></div>
  </form>
}

export function LiveActions({service,write,run,busy,items,sending}) {
  const [edit,setEdit]=useState(null)
  if(service==='model') return null
  if(service==='bills'||service==='briefing') return <>
    {write && service==='bills' && (edit?<BillForm key={edit.id||'new'} row={edit} close={()=>setEdit(null)} {...{busy,run}}/>:
      <Button variant="outline" disabled={busy} onClick={()=>setEdit({})}>新增真实账单</Button>)}
    {write && service==='briefing' && <form onSubmit={e=>{
      e.preventDefault()
      run({op:'generate',notes:e.currentTarget.elements.notes.value})
    }}>
      <input name="notes" aria-label="简报备注" placeholder="今日简报备注（可选）" maxLength={1500}/>
      <Button disabled={busy} type="submit" variant="outline">请求生成正式简报</Button>
    </form>}
    {items?.map(row=><div key={row.id} className="dev-entry">
      <div className="dev-line"><strong>{row.title}</strong><span>{row.date} {row.archived?'已归档':''}</span></div>
      {service==='bills'?<p>{row.direction==='expense'?'支出':'收入'} · {row.amount} {row.currency}</p>:
        <details><summary>阅读简报</summary><p className="dev-results">{row.body}</p></details>}
      {write && <div className="dev-actions">
        {service==='bills'&&!row.archived&&row.status!=='reversed'&&<Button variant="ghost" disabled={busy} onClick={()=>setEdit(row)}>修改</Button>}
        <Button variant="outline" disabled={busy} onClick={()=>run({op:'archive',ref:row.id,revision:row.revision,archived:!row.archived})}>{row.archived?'请求恢复':'请求归档'}</Button>
      </div>}
    </div>)}
  </>
  if(service==='email') return write && (sending?<details>
    <summary>发送真实邮件</summary>
    <form onSubmit={e=>{
      e.preventDefault()
      run({op:'send',...Object.fromEntries(new FormData(e.currentTarget))})
    }}>
      <input aria-label="收件人" name="to" type="email" placeholder="收件人" required/>
      <input aria-label="邮件主题" name="subject" placeholder="主题" maxLength={300} required/>
      <textarea aria-label="邮件正文" name="body" placeholder="正文" rows={5} maxLength={12000} required/>
      <Button disabled={busy} type="submit" variant="outline">请求正式版确认发送</Button>
    </form>
  </details>:<small>发信还需在开发环境开启「外部消息发送」。</small>)
  return <details>
    <summary>查询作业{write?'或申请提交':''}</summary>
    <form onSubmit={e=>{
      e.preventDefault()
      const {course,assignment,attempt}=Object.fromEntries(new FormData(e.currentTarget))
      if (e.nativeEvent.submitter?.value==='submit' && !attempt) {
        const field=e.currentTarget.elements.attempt
        field.setCustomValidity('请先核对并填写已提交次数。')
        field.reportValidity()
        return
      }
      run(e.nativeEvent.submitter?.value==='submit'?{op:'submit',course,assignment,attempt:Number(attempt)}:{op:'assignment',course,assignment})
    }}>
      <input name="course" aria-label="课程编号" placeholder="课程编号" required/>
      <input name="assignment" aria-label="作业编号" placeholder="作业编号" required/>
      <Button type="submit" variant="outline" disabled={busy}>查询当前提交次数</Button>
      {write && <>
        <input type="number" min="0" name="attempt" onInput={e=>e.currentTarget.setCustomValidity('')} aria-label="已提交次数" placeholder="已提交次数（首次填 0）"/>
        <Button type="submit" value="submit" variant="outline" disabled={busy}>申请在正式版选择文件并提交</Button>
      </>}
    </form>
  </details>
}
