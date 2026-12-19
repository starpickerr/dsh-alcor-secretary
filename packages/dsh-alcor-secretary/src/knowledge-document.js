// Source offsets for editing use UTF-16 (textarea); citation offsets come from Python in code points.
export function replaceRange(text,start,end,prefix,suffix='') {
  const value=text.slice(0,start)+prefix+text.slice(start,end)+suffix+text.slice(end)
  return {value, start:start+prefix.length, end:end+prefix.length}
}

export function tagList(text) {
  return [...new Set(text.split(/[,，、\n]/u).map(x=>x.trim()).filter(Boolean))]
}

const fence=/^ {0,3}(`{3,}|~{3,})(.*)/
const lines=text=>text.match(/[^\n]*\n|[^\n]+$/g)||[]

export function safeMarkdown(text) {
  // No remote-image requests when users open imported text. Images resolved by
  // reference require opening a library asset; other destinations stay links.
  let marker
  return lines(text).map(line=>{
    const match=fence.exec(line)
    if(marker) {
      if(match?.[1].startsWith(marker)&&!match[2].trim()) marker=null
      return line
    }
    if(match) marker=match[1]
    return line.replace(/!\[/g,'[')
  }).join('')
}

export function outlineSections(text) {
  let opened, title='', level=0, offset=0, start=0
  const result=[]
  function emit(end,diagram) {
    while(end>start) {
      let stop=Math.min(end,start+48000)
      if(stop<end) {
        const boundary=text.lastIndexOf('\n',stop-1)
        if(boundary>start+24000) stop=boundary+1
        if(/[\ud800-\udbff]/.test(text[stop-1])) stop--
      }
      result.push({text:text.slice(start,stop),title,level,start,diagram})
      start=stop
      title=''; level=0
    }
  }
  for(const line of lines(text)) {
    const match=fence.exec(line)
    const heading=/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(line)
    if(opened) {
      if(match?.[1].startsWith(opened.marker)&&!match[2].trim()) {
        if(opened.chart) {
          const chart=flowchart(text.slice(opened.body,offset))
          if(chart) {
            emit(opened.start)
            emit(offset+line.length,chart)
          }
        }
        opened=null
      }
    } else if(match) {
      opened={marker:match[1],chart:match[2].trim().toLowerCase()==='mermaid',start:offset,body:offset+line.length}
    } else if(heading) {
      emit(offset)
      title=heading[2].replace(/[\s#]+$/,'').slice(0,170)
      level=heading[1].length
    }
    offset+=line.length
  }
  emit(text.length)
  return result
}

// A deliberately small, closed grammar: no Mermaid callbacks, user CSS, HTML,
// remote assets, or generated markup. Unsupported diagrams stay as fenced code.
export function flowchart(text) {
  if(!text||text.length>6400)return null
  const statements=text.split(/[;\n]/).map(line=>line.trim()).filter(Boolean)
  const direction=/^(?:flowchart|graph)\s+(LR|TD|TB)$/.exec(statements.shift())
  if(!direction)return null
  const nodes=new Map(), edges=[]
  function node(token) {
    const parsed=/^([a-zA-Z_][a-zA-Z0-9_]{0,36})(?:\[([^\[\]<>]{1,72})\]|\(([^()<>]{1,72})\)|\{([^{}<>]{1,72})\})?$/.exec(token.trim())
    if(!parsed)return null
    const id=parsed[1],label=parsed[2]||parsed[3]||parsed[4]
    const item=nodes.get(id)||{id,label:id,depth:0,incoming:0,children:[]}
    if(label)item.label=label.replace(/^"(.+)"$/,'$1')
    nodes.set(id,item)
    return item
  }
  for(const line of statements) {
    const tokens=line.split(/\s*-->\s*(?:\|([^|<>]{1,32})\|)?\s*/)
    let prev=node(tokens[0])
    if(!prev)return null
    for(let i=1;i<tokens.length;i+=2) {
      const next=node(tokens[i+1])
      if(!next||nodes.size>48||edges.length>=64)return null
      next.incoming++
      prev.children.push(next)
      edges.push({from:prev.id,to:next.id,label:tokens[i]||''})
      prev=next
    }
  }
  if(!edges.length||nodes.size>48)return null
  const ordered=[...nodes.values()].filter(row=>row.incoming===0)
  for(const row of ordered) {
    for(const child of row.children) {
      child.depth=Math.max(child.depth,row.depth+1)
      if(--child.incoming===0)ordered.push(child)
    }
  }
  if(ordered.length!==nodes.size)return null
  const horizontal=direction[1]==='LR'
  const widths=[]
  for(const row of ordered) {
    row.index=widths[row.depth]||0
    widths[row.depth]=row.index+1
  }
  const span=Math.max(...widths)
  for(const row of ordered) {
    const across=row.index+(span-widths[row.depth])/2
    row.x=95+(horizontal?row.depth*250:across*190)
    row.y=38+(horizontal?across*76:row.depth*104)
    delete row.children
  }
  return {nodes:ordered,edges,horizontal,width:Math.max(...ordered.map(n=>n.x))+95,height:Math.max(...ordered.map(n=>n.y))+38}
}

// This is a placement hint only. The authenticated Host must independently
// resolve registry membership immediately before committing the document.
export function documentPlacement(items,sessionId,selected) {
  const matches=items.filter(row=>sessionId?row.sessionIds?.includes(sessionId):
    selected?row.workspaceId===selected:items.length===1)
  if(matches.length!==1 || !matches[0].workspaceId) return null
  return {workspaceId:matches[0].workspaceId,...(sessionId?{sessionId}:{})}
}

export function scopedLibrary(api,scope,current=()=>scope) {
  function verify(){
    const active=current()
    if(!scope || !active || !(scope.sessionId || scope.workspaceId) ||
       scope.workspaceId!==active.workspaceId||scope.sessionId!==active.sessionId) {
      throw Error('工作区或会话已变化，请重新打开知识库。')
    }
  }
  return {
    async business(input) {
      verify()
      const response=await api.business({...input,...scope})
      verify()
      return response
    }
  }
}

// DSH's workspace data source is a class instance. React invokes both
// callbacks without a receiver; never pass the instance's methods directly.
export function workspaceSubscription(store) {
  return {
    subscribe: listener=>store.subscribe(listener),
    getSnapshot: ()=>store.getSnapshot(),
  }
}

export async function turnStatus(api,sessionId,turnNumber) {
  if(!sessionId || !Number.isSafeInteger(turnNumber) || turnNumber<0 || typeof api.contextStatus!=='function')return null
  const result=await api.contextStatus({sessionId,turn:turnNumber})
  return result?.ok?result.value:null
}

function refKey(row) {
  return JSON.stringify([row.id,row.revision,row.page])
}

// Never display an unverified title from tool output, or request a document body
// to populate badges. This stage only collects bounded, typed locators.
export function turnCandidates(calls,status) {
  const rows=new Map()
  function add(item,archivedResult=false,confirmation=false) {
    const page=item?.page??1
    if(typeof item?.id!=='string'||!item.id||item.id.length>80 ||
      !Number.isSafeInteger(item.revision)||item.revision<1||!Number.isSafeInteger(page)||page<1)return
    const row={id:item.id,revision:item.revision,page,archivedResult,confirmation}
    const key=refKey(row)
    const previous=rows.get(key)
    if(previous?.archivedResult||previous?.confirmation||rows.size>=25&&!previous)return
    if(item.section!=='source'&&Number.isSafeInteger(item.start)&&item.start>=0&&item.start<=5242880) {
      row.start=item.start
      const end=item.stop??(typeof item.snippet==='string'?item.start+Array.from(item.snippet.slice(0,1200)).length:undefined)
      if(Number.isSafeInteger(end)&&end>item.start)row.stop=Math.min(end,item.start+1200)
    }
    if(!previous||previous.start===undefined&&row.start!==undefined)rows.set(key,row)
  }
  if(status?.confirmation?.reason==='confirmation_required')add(status.confirmation,false,true)
  if(status?.archive?.saved!==false&&!status?.archive?.reason)add(status?.archive,true)
  if(Array.isArray(status?.sources))for(const row of status.sources.slice(0,25))add(row)
  for(const {root} of calls||[]) {
    if(root?.name!=='alcor_knowledge'||root.isError||!Array.isArray(root.content))continue
    try{
      const value=JSON.parse(root.content.find(part=>part.type==='text')?.text)
      if(Array.isArray(value?.items))for(const item of value.items.slice(0,25))add(item)
      else add(value)
    }catch{ /* Unfinished or invalid tool output isn't evidence of a document. */ }
  }
  return [...rows.values()]
}

export function verifiedSources(candidates,reply) {
  if(!Array.isArray(reply?.items))return []
  const available=new Map(reply.items.filter(row=>typeof row?.title==='string'&&row.title.trim())
    .map(row=>[refKey(row),row]))
  return candidates.flatMap(row=>{
    const verified=available.get(refKey(row))
    return verified?[{...row,title:verified.title,kind:verified.kind,section:'page',key:refKey(row)}]:[]
  })
}

export function completedTurn(chat,turn) {
  const timeline=chat?.getSnapshot?.()?.timeline
  const number=turn?.turn
  if(!Number.isSafeInteger(number)||timeline?.turnOrder?.at(-1)!==number)return null
  return (timeline.turns?.get(number)??turn).status==='closed'?number:null
}

export function referenceExcerpt(source,target,page) {
  if(!target || target.section!=='page' || source.id!==target.id || target.page!==page ||
     target.revision!==source.revision || !Number.isSafeInteger(target.start) || target.start<0 ||
     !Number.isSafeInteger(target.stop) || target.stop<=target.start)return null
  const letters=Array.from(source.text||'')
  if(target.start>=letters.length)return null
  return {...target,snippet:letters.slice(target.start,Math.min(target.stop,target.start+1200)).join('')}
}

// Interpret only unified-diff control lines. A user's literal "--" or "++"
// at the beginning of a changed paragraph must remain readable.
export function readableChanges(text) {
  const lines=text.split('\n')
  if(lines[0]?.startsWith('--- ')&&lines[1]?.startsWith('+++ '))lines.splice(0,2)
  return lines.map(line=>{
    const hunk=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@$/.exec(line)
    if(hunk)return {change:'range',text:'原第 '+hunk[1]+' 行 → 现第 '+hunk[2]+' 行'}
    const change=line[0]==='+'?'add':line[0]==='-'?'remove':'context'
    return {change,text:/^[ +\-]/.test(line)?line.slice(1):line}
  })
}

// Only render an owner action for the exact saved revision. The authoritative
// workspace and ACL still come from the Host, not the document's display flag.
export function copyRequest(source,workspaceId) {
  if(!workspaceId || !source?.id || source.workspace!==false || source.archived || source.historical ||
    !Number.isSafeInteger(source.revision) || source.revision<1)return null
  return {id:source.id,revision:source.revision}
}
