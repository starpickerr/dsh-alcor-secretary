import { unwrap } from './mail-session.js'
import { messageText, searchRows, title } from './smart-mail.js'

// Pick excerpts locally. Never give the model access to a retrieval API, a
// document id, task notes, a workspace, an attachment, or an entire mailbox.
export function candidates(state,query) {
  return searchRows(state.rows,query).map(row=>({
    kind:'history', key:'mail:'+row.source_id, title:title(row).slice(0,200), text:messageText(row).slice(0,600),
  }))
}

export async function searchContext(api,owner,{kind,query,source}) {
  if (kind==='library' && query?.trim()) {
    const {items}=await unwrap(api.business({
      domain:'knowledge',method:'search',arguments:{query:query.trim(),grouped:true,limit:8},
    }))
    return items.map(row=>({
      kind,query,key:JSON.stringify([row.id,row.revision,row.page,row.start]),
      title:row.title.slice(0,200),text:row.snippet.slice(0,600),
    }))
  }
  if (kind==='task' && source) {
    const {todo}=await unwrap(api.business({
      domain:'briefing',method:'mail_relation',arguments:{...owner,source_id:source,command:{}},
    }))
    const task=todo?.business
    if (!task?.title || task.unresolved || todo.state==='deleted') return []
    const completed=task.completed || task.completed_at || ['done','completed'].includes(task.status)
    return [{kind,source,key:'task:'+todo.target_id,title:task.title.slice(0,200),text:completed?'已完成':'尚未完成'}]
  }
  return []
}

export async function excerpts(selected,state,api,owner) {
  return Promise.all(selected.map(async ref=>{
    const rows=ref.kind==='history'?candidates(state,''):await searchContext(api,owner,ref)
    const row=rows.find(item=>item.key===ref.key)
    if (!row || row.title!==ref.title || row.text!==ref.text)
      throw Error('参考资料已变化，请重新选择。')
    return {title:row.title,text:row.text}
  }))
}
