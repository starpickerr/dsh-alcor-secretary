import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  Button, IconBranchOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular,
  IconGlobeOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSettingsOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from './notice.jsx'
import { memoryCall, scopeAllowed } from './memory-view.js'

const names = { tasks: '事务', calendar: '日程', bills: '账单', knowledge: '知识库' }
const domains = Object.keys(names)
const connectionModes = [
  { value:'iroh', title:'自动连接', note:'优先直连，不通时使用已选中继', Icon:IconRefreshOutlineRegular },
  { value:'network', title:'局域网连接', note:'适用于同一局域网或私有网络', Icon:IconBranchOutlineRegular },
  { value:'relay', title:'互联网连接', note:'始终通过中继连接设备', Icon:IconGlobeOutlineRegular },
]
function recentTime(value) {
  const date = new Date(value), now = new Date()
  const day = date.toDateString() === now.toDateString() ? '今天' : date.toLocaleDateString()
  return day + ' ' + date.toLocaleTimeString('zh-CN', { hour:'2-digit', minute:'2-digit' })
}

function syncProgress(peer, enabled) {
  if (!enabled) return '同步已暂停'
  if (peer.syncing) return '正在同步到本机'
  if (peer.error || peer.deferred > 0) return '需要处理'
  if (peer.pending || !peer.lastSync) return '待同步到本机'
  return `已同步到本机 · ${recentTime(peer.lastSync)}`
}

async function call(api, request) {
  const result = await api.peerSync(request)
  if (!result.ok) throw new Error(result.error?.message || '设备同步请求失败，请重试。')
  return result.value
}

function Fingerprint({ id }) {
  return <code className="alcor-peer-fingerprint">{id?.match(/.{1,8}/g)?.join(' ') || '未生成'}</code>
}

function Scope({ value, change, allowed = domains }) {
  return <fieldset className="alcor-peer-scope"><legend>同步范围</legend>
    {allowed.map(domain => <label key={domain}><input type="checkbox" checked={value.domains.includes(domain)} onChange={event =>
      change({ ...value, domains: event.target.checked ? [...value.domains, domain] : value.domains.filter(d => d !== domain) })} />{names[domain]}</label>)}
  </fieldset>
}

function accessText(scope) {
  return scope.domains.map(domain => names[domain]).join('、') + (scope.write ? '' : ' · 旧版授权')
}

function MergeCounts({ counts, approving = false }) {
  return <table className="alcor-peer-counts"><caption>首次合并预览</caption>
    <thead><tr>{['类型', '仅本机', '仅对端', '相同', '需核对'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{domains.filter(d => counts[d]).map(d => {
      const row = counts[d]
      return <tr key={d}><th scope="row">{names[d]}</th>
        <td>{approving ? row.remoteOnly : row.localOnly}</td><td>{approving ? row.localOnly : row.remoteOnly}</td>
        <td>{row.same}</td><td>{row.different}</td></tr>
    })}</tbody>
  </table>
}

function DeviceMark() {
  return <span className="alcor-peer-mark" aria-hidden="true"><span /></span>
}

function LocalDevice({ status, run, settings, openSettings, openConflicts, back }) {
  const [mode, setMode] = useState(status.mode || 'network')
  const [host, setHost] = useState(() => [status.host, status.suggestedHost, '127.0.0.1'].find(ip => status.addresses.includes(ip)) || '')
  const [port, setPort] = useState(status.port || 47621)
  const [relay, setRelay] = useState(status.relay || '')
  const [relayChoice, setRelayChoice] = useState(status.publicRelay ? 'public' : status.relay ? 'custom' : 'none')
  const [identity, setIdentity] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const relayField = useId()
  const enabled = status.enabled
  const relayOnly = mode === 'relay'
  const missingRelay = relayOnly && relayChoice === 'none' || mode !== 'network' && relayChoice === 'custom' && !relay.trim()
  const validPort = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535
  const canStart = !missingRelay && (relayOnly || Boolean(host) && validPort)
  const start = event => {
    event?.preventDefault()
    if (!canStart) { openSettings(); return }
    const networkOptions = relayOnly ? {} : { host, port:Number(port) }
    const relayOptions = {
      public: { publicRelay:true }, custom: { relay:relay.trim() }, none: {},
    }
    run({ op:'start', mode, ...networkOptions, ...(mode !== 'network' && relayOptions[relayChoice]) }, { done:back })
  }
  function toggle() {
    if (enabled) run({ op:'pause' })
    else if (mode !== 'network' || !host) openSettings()
    else start()
  }
  if (!settings) return <div className="alcor-peer-local">
    <DeviceMark /><div className="alcor-peer-device-label"><strong data-local-name>{status.deviceName || '这台设备'}</strong>
      <small className="alcor-peer-indicator" data-on={enabled}>{enabled ? '同步已开启' : '同步已暂停'}</small></div>
    <button type="button" className="alcor-peer-switch" role="switch" aria-label="在这台设备上同步" aria-checked={enabled} onClick={toggle}><span /></button>
  </div>
  return <div className="alcor-peer-task">
    <form className="alcor-peer-connection" onSubmit={start}>
      <div className="alcor-peer-connection-head">
        <span className="alcor-peer-mark" aria-hidden="true"><IconRefreshOutlineRegular size={19}/></span>
        <h3>设备同步</h3>
        <span className="alcor-peer-badge" data-on={enabled}>{enabled ? '已开启' : status.self ? '已暂停' : '未开启'}</span>
      </div>
      <fieldset disabled={enabled} className="alcor-peer-form alcor-peer-modes"><legend>连接方式</legend>
        {connectionModes.map(({value, title, note, Icon}) => <label className="alcor-peer-option" key={value}>
          <input type="radio" name="network-mode" value={value} checked={mode === value} onChange={() => setMode(value)} />
          <span className="alcor-peer-option-icon" aria-hidden="true"><Icon size={22}/></span>
          <span className="alcor-peer-option-check" aria-hidden="true">{mode === value && <IconCheckOutlineRegular size={13}/>}</span>
          <strong>{title}</strong><small>{note}</small>
        </label>)}
      </fieldset>
      {mode !== 'network' ? <fieldset disabled={enabled} className="alcor-peer-form alcor-peer-relay">
        <div><label htmlFor={relayField}>中继服务</label>
          <select id={relayField} value={relayChoice} onChange={e => setRelayChoice(e.target.value)}>
            <option value="none" disabled={relayOnly}>{relayOnly ? '请选择中继' : '不使用中继'}</option>
            <option value="custom">自定义中继</option>
            <option value="public">公共测试中继</option>
          </select>
        </div>
        {relayChoice === 'public' && <small>仅限开发和个人业余用途。中继可见连接信息，但无法读取同步内容。</small>}
        {relayChoice === 'custom' && <label>服务器地址<input type="url" required pattern="https://.+" value={relay} onChange={e => setRelay(e.target.value)} placeholder="https://relay.example.com" /></label>}
        {enabled && status.relayReady === false && <p role="status">{relayOnly ? '中继尚未就绪，暂时无法同步。' : '中继尚未就绪，目前只能连接可直达的设备。'}</p>}
      </fieldset> : <div className="alcor-peer-network-note">
        <IconBranchOutlineRegular size={19} aria-hidden="true"/>
        <div><strong>局域网设备连接</strong><small>请确认两台设备位于同一局域网或已连入同一个私有网络。</small></div>
      </div>}
      {!relayOnly && <button type="button" className="alcor-peer-disclosure" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
        <IconSettingsOutlineMedium size={16} aria-hidden="true"/>高级网络设置<IconChevronDownOutlineRegular size={16} aria-hidden="true"/>
      </button>}
      {!relayOnly && advanced && <fieldset disabled={enabled} className="alcor-peer-form alcor-peer-parameters"><legend>网络参数</legend>
        <label>{mode === 'network' ? '本机监听地址' : '首选本机地址'}<select required value={host} onChange={e => setHost(e.target.value)}>
          {!host && <option value="">请选择地址</option>}{status.addresses.map(ip => <option key={ip}>{ip}</option>)}</select></label>
        <label>端口<input required type="number" min="1" max="65535" value={port} onChange={e => setPort(e.target.value)} /></label>
      </fieldset>}
      <div className="alcor-peer-connection-footer">
        <small>同步内容采用端到端加密</small>
        {enabled ? <button type="button" onClick={() => run({ op:'pause' }, { message:'已暂停，可以更改连接设置' })}>暂停以更改设置</button>
          : <button className="alcor-peer-primary" type="submit" disabled={!canStart}>开启同步</button>}
      </div>
    </form>
    {status.self && <section className="alcor-peer-advanced"><h3>本机信息</h3>
      <p>{accessText(status.local)}</p>
      {enabled && <button className="alcor-peer-link" onClick={openConflicts}>处理冲突</button>}
      <div className="alcor-peer-row"><button aria-pressed={identity === 'id'} onClick={() => setIdentity(identity === 'id' ? '' : 'id')}>核对本机指纹</button>
        {enabled && status.address && <button aria-pressed={identity === 'address'} onClick={() => setIdentity(identity === 'address' ? '' : 'address')}>查看连接地址</button>}</div>
      {identity === 'id' && <Fingerprint id={status.self} />}
      {enabled && identity === 'address' && <label>供已配对设备更新地址<textarea readOnly value={status.address} onFocus={e => e.target.select()} /></label>}
    </section>}
  </div>
}

function CopyInvitation({ value }) {
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true); setManual(false)
    } catch {
      setCopied(false); setManual(true)
    }
  }
  return <div className="alcor-peer-stack">
    <small>只交给要添加的设备，请对方选用相同的连接方式。</small>
    <button className="alcor-peer-primary" onClick={copy}>{copied ? '再次复制邀请' : '复制邀请'}</button>
    {copied && <small role="status">邀请已复制。</small>}
    {manual && <label>此处不能使用剪贴板，请手动复制邀请<textarea readOnly value={value} onFocus={e => e.target.select()} /></label>}
  </div>
}

function Pairing({ status, owner, run }) {
  const fullAccess = { domains: status.availableDomains ?? domains, write:true }
  const [view, setView] = useState('invite')
  const [scope, setScope] = useState(fullAccess)
  const [invite, setInvite] = useState(null)
  const [code, setCode] = useState('')
  const [name, setName] = useState(status.deviceName || '')
  const [preview, setPreview] = useState(null)
  const [joinScope, setJoinScope] = useState(fullAccess)
  const [comparison, setComparison] = useState(null)
  return <>
    {!status.joining && !status.peers.length && <div className="alcor-peer-row alcor-peer-tabs">
      {owner && <button aria-pressed={view === 'invite'} onClick={() => setView('invite')}>邀请新设备</button>}
      {!status.joining && !status.peers.length && <button aria-pressed={view === 'join'} onClick={() => setView('join')}>用邀请加入</button>}
    </div>}
    {owner && view === 'invite' && <div className="alcor-peer-panel">
      <Scope value={scope} change={next => { setScope(next); setInvite(null) }} allowed={fullAccess.domains} />
      <small>批准后双向同步所选内容。同步知识库前，请先更新组内所有设备。</small>
      <button className={invite ? "alcor-peer-link" : "alcor-peer-primary"} disabled={!scope.domains.length} onClick={() => run({ op: 'invite', ...scope }, {
        done: result => setInvite(result),
      })}>{invite ? '重新生成邀请' : '生成配对邀请'}</button>
      {invite?.relayReady === false && <Notice tone="warning">生成此邀请时中继尚未就绪，仅适用于可直连设备。异地使用请在中继就绪后重新生成邀请。</Notice>}
      {invite && <CopyInvitation key={invite.invite} value={invite.invite}/>}
    </div>}
    {status.joining ? <p role="status">申请已发出，等待邀请设备确认。</p> : !status.peers.length && view === 'join' && <div className="alcor-peer-panel">
      <label>配对邀请<textarea value={code} onChange={e => { setCode(e.target.value); setPreview(null); setComparison(null) }} /></label>
      {!preview ? <button disabled={!code.trim()} onClick={() => run({ op: 'preview', invite: code.trim() }, {
        done: result => {
          if (!result.write) throw new Error('此邀请不支持双向同步，请让对方重新生成邀请。')
          setPreview(result); setJoinScope({ domains: result.domains, write: true })
        },
      })}>核对邀请</button> : <>
        <p>与邀请设备核对以下指纹，再申请加入。</p><Fingerprint id={preview.owner} />
        <label>本机名称<input maxLength="80" value={name} onChange={e => setName(e.target.value)} /></label>
        <Scope value={joinScope} change={next => { setJoinScope(next); setComparison(null) }} allowed={preview.domains} />
        <small>仅比较摘要，不传正文。数量为当前估算。</small>
        {comparison ? <MergeCounts counts={comparison.counts} /> : <button disabled={!joinScope.domains.length} onClick={() =>
          run({ op: 'compare', invite: code.trim(), ...joinScope }, { done: setComparison })}>预览合并</button>}
        <button className="alcor-peer-primary" disabled={!name.trim() || !comparison?.plan} onClick={() => {
          const plan = comparison.plan
          setComparison(null)
          run({ op: 'join', invite: code.trim(), name: name.trim(), plan, ...joinScope },
            { done: () => { setCode(''); setPreview(null) }, message: '已发送配对申请' })
        }}>申请加入</button>
      </>}
    </div>}
  </>
}

const memoryLabels = {
  off:'未授权',waiting:'等待另一台设备授权',blocked:'长期记忆已关闭或处于临时对话模式',
  synced:'已同步',upgrade:'对方需要升级才能使用私人记忆同步',scope:'双端工作区不一致',
}

function MemoryGrant({api,peer,run}) {
  const [spaces,setSpaces] = useState([])
  const [problem,setProblem] = useState('')
  const [selected,setSelected] = useState(peer.memoryWorkspaceId||'')
  const [confirm,setConfirm] = useState(false)
  const legacy = peer.memoryState==='upgrade'||peer.memoryEligible!==true
  useEffect(()=>{
    if (legacy) return
    let disposed=false
    memoryCall(api,'workspaces').then(value=>{
      if (!disposed) setSpaces(value.items)
    }).catch(()=>{if (!disposed) setProblem('工作区不可用，请检查本机授权。')})
    return ()=>{disposed=true}
  },[api,legacy])
  const scope=spaces.find(item=>item.id===selected)
  const eligible=scopeAllowed(peer,selected,spaces)
  const revoke=()=>run({op:'memoryScope',id:peer.id,workspaceId:null},{message:'已停止同步私人记忆。'})
  return <div className="alcor-peer-panel">
    <strong>双端同工作区授权</strong>
    <p>{!peer.memoryEligible?'无法同步，请检查双端版本与写入授权。':memoryLabels[peer.memoryState]}</p>
    {!legacy&&<>
      <small>仅共享已确认的记忆，接收后须在本机核对。</small>
      <label>同步工作区<select disabled={confirm} value={selected} onChange={e=>setSelected(e.target.value)}>
        <option value="">不同步</option>{spaces.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      {problem&&<Notice tone="error" role="alert">{problem}</Notice>}
      {eligible&&selected!==peer.memoryWorkspaceId&&(confirm?<div>
        <p>向「{peer.name}」授权同步「{scope.title}」中的已确认工作区记忆？</p>
        <div className="alcor-peer-row"><button type="button" className="alcor-peer-primary"
          onClick={()=>run({op:'memoryScope',id:peer.id,workspaceId:selected},{message:'已保存本机授权。',done:()=>setConfirm(false)})}>确认授权</button>
          <button type="button" onClick={()=>setConfirm(false)}>取消</button></div>
      </div>:<button type="button" onClick={()=>setConfirm(true)}>授权同步此工作区</button>)}
    </>}
    {peer.memoryWorkspaceId&&!confirm&&<button type="button" onClick={revoke}>停止同步私人记忆</button>}
  </div>
}

function Member({ api, peer, pending, owner, run, enabled, openConflicts, available = domains }) {
  const [scope, setScope] = useState({ domains: peer.domains.filter(d=>available.includes(d)), write: true })
  const [confirm, setConfirm] = useState(false)
  const [managing, setManaging] = useState(false)
  const [edit, setEdit] = useState(pending ? 'grant' : 'identity')
  const [address, setAddress] = useState('')
  const name = peer.name || '未命名设备'
  return <article className="alcor-peer-member">
    <div className="alcor-peer-member-head"><DeviceMark />
      {pending ? <div className="alcor-peer-device-label"><strong>{name}</strong><small>{accessText(peer)}</small></div>
        : <button className="alcor-peer-device-label alcor-peer-manage" aria-label={'管理设备：' + name} aria-expanded={managing}
          onClick={() => { setManaging(!managing); setEdit('identity'); setConfirm(false) }}>
          <strong>{name}</strong><small>{accessText(peer)}</small>
          <small>{syncProgress(peer, enabled)}</small></button>}
      {!pending && <button className="alcor-peer-icon" aria-label="立即同步" title="立即同步" disabled={!enabled || peer.syncing} onClick={() => run({ op:'sync', id:peer.id }, { message:'已请求对端同步' })}><IconRefreshOutlineRegular size={17}/></button>}
    </div>
    {peer.offered && <small>等待该成员同意授权调整：{accessText(peer.offered)}</small>}
    {!pending && peer.deferred > 0 && <div className="alcor-peer-row"><small>{peer.deferred} 项待处理</small><button disabled={!enabled} className="alcor-peer-link" onClick={openConflicts}>检查冲突</button></div>}
    {!pending && enabled && peer.error && !peer.syncing && <small>可尝试立即同步，或在故障诊断查看原因。</small>}
    {pending && <p>请与申请设备核对指纹：</p>}
    {pending && <Fingerprint id={peer.id} />}
    {pending && peer.counts && <MergeCounts counts={peer.counts} approving />}
    {!pending && managing && <div className="alcor-peer-row alcor-peer-views">
      <button aria-pressed={edit === 'identity'} onClick={() => setEdit('identity')}>核对指纹</button>
      <button aria-pressed={edit === 'address'} onClick={() => setEdit('address')}>更新连接地址</button>
      <button aria-pressed={edit === 'memory'} onClick={() => setEdit('memory')}>私人记忆</button>
      {owner && <button aria-pressed={edit === 'grant'} onClick={() => setEdit('grant')}>管理授权</button>}
    </div>}
    {!pending && managing && edit === 'memory'&&<MemoryGrant key={peer.memoryWorkspaceId||'off'} api={api} peer={peer} run={run}/>}
    {!pending && managing && edit === 'identity' && <div className="alcor-peer-stack">
      <p>{peer.lastConnected ? `上次连接：${recentTime(peer.lastConnected)}` : '尚未确认连接'}</p><Fingerprint id={peer.id} />
    </div>}
    {managing && edit === 'address' && <div className="alcor-peer-panel">
      <label>对方最新连接地址<textarea value={address} onChange={e => setAddress(e.target.value)} /></label>
      <button disabled={!address.trim()} onClick={() => run({ op: 'address', id: peer.id, address: address.trim() },
        { done: () => { setAddress(''); setEdit('identity') }, message: '已更新地址，无需重新配对' })}>保存连接地址</button>
    </div>}
    {owner && (pending ? enabled : managing) && edit === 'grant' && <div className="alcor-peer-panel">
      <Scope value={scope} change={setScope} allowed={pending ? peer.domains : available} />
      {pending && !peer.write && <Notice tone="warning">此申请来自旧版授权，请拒绝后重新配对。</Notice>}
      {!pending && scope.domains.includes('knowledge') && !peer.domains.includes('knowledge') &&
        <small>同步知识库前，请先更新组内所有设备。</small>}
      <div className="alcor-peer-row"><button className="alcor-peer-primary" disabled={!scope.domains.length || pending && !peer.write}
        onClick={() => run({ op: pending ? 'approve' : 'grant', id: peer.id, ...scope }, { message: pending ? '已批准设备' : '已提交授权调整' })}>
        {pending ? '指纹一致，批准' : '保存授权'}</button>
        {pending ? <button onClick={() => run({ op: 'reject', id: peer.id }, { message: '已拒绝申请' })}>拒绝</button> :
          <button onClick={() => setConfirm(true)}>撤销设备</button>}</div>
      {confirm && <div><p>撤销后，此设备不能继续同步；已保存在该设备的数据不会被清除。</p>
        <div className="alcor-peer-row"><button onClick={() => run({ op: 'revoke', id: peer.id }, { message: '设备授权已撤销' })}>确认撤销</button>
          <button onClick={() => setConfirm(false)}>取消</button></div></div>}
    </div>}
  </article>
}

const fieldNames = {
  name:'名称', title:'标题', amount_minor:'金额', currency:'币种', note:'备注', notes:'备注', details:'详情',
  description:'说明', occurred_at:'交易时间', due_at:'到期时间', due_on:'截止日期', due_time:'截止时间', planned_on:'计划日期',
  category:'类别', category_id:'分类', entry_type:'收支', txn_type:'交易类型', status:'状态', archived:'归档',
  account_id:'账户', counterparty:'交易对方', planned_payment_id:'关联计划付款', recurrence_type:'重复类型',
  recurrence_rule:'重复规则', reminder_days:'提前提醒天数', completed_at:'完成时间', remind_at:'提醒时间',
  start_at:'开始时间', end_at:'结束时间', all_day:'全天', location:'地点', priority:'优先级', flagged:'已标记',
  repeat_frequency:'重复频率', repeat_days:'重复日期', repeat_until:'重复截止', repeat_interval:'重复间隔',
  repeat_timezone:'重复时区', timezone:'时区', tags:'标签', checklist:'检查项', parent_id:'上级事务',
  sort_order:'排序', created_at:'创建时间', updated_at:'更新时间', color:'颜色', digest:'导入来源标识',
  floating:'跟随当地时间', alarms:'提醒', completions:'完成记录', checks:'检查项完成记录', exclusions:'跳过日期',
  prerequisites:'前置事务', source:'来源', when:'时间',
}
const labels = { income:'收入', expense:'支出', posted:'已入账', pending:'待处理', reversed:'已冲正', completed:'已完成', cancelled:'已取消', todo:'待办', doing:'进行中', done:'已完成', blocked:'受阻',
  none:'无', daily:'每天', weekly:'每周', monthly:'每月', yearly:'每年', custom:'自定义' }

const references = new Set(['account_id','planned_payment_id','parent_id','category_id','prerequisites','digest'])
const recordKinds = { category:'分类', source:'外部记录', links:'事务依赖', ledger:'账单', import:'导入账单', plan:'计划付款', period:'账期备注' }

function displayFields(choice, details = false) {
  const value = choice.value?.entry ?? choice.value
  if (!value || choice.value.entry === null) return {}
  const result = {}
  function visit(object, prefix = '') {
    for (const [key, raw] of Object.entries(object)) {
      if (!fieldNames[key] || (!details && references.has(key))) continue
      const name = prefix + fieldNames[key]
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) { visit(raw, name + ' · '); continue }
      if (key === 'amount_minor' && /^[0-9]+$/.test(raw)) {
        try {
          const digits = new Intl.NumberFormat('zh-CN', { style:'currency', currency:object.currency }).resolvedOptions().maximumFractionDigits
          const amount = String(raw).padStart(digits + 1, '0')
          result[name] = (digits ? amount.slice(0, -digits) + '.' + amount.slice(-digits) : amount) + ' ' + object.currency
        } catch { result[name] = raw + '（最小货币单位）' }
      } else if (Array.isArray(raw)) {
        result[name] = raw.map(item => {
          if (key === 'checklist') return (item.completed ? '已完成：' : '待办：') + item.title
          if (key === 'alarms') return item.absolute || ('相对提醒：' + item.offset + ' 秒')
          if (key === 'checks' && !details) return item[0]
          return Array.isArray(item) ? item.join(' · ') : String(item)
        }).join('；') || '无'
      } else if (typeof raw === 'boolean') result[name] = raw ? '是' : '否'
      else result[name] = (['status','entry_type','repeat_frequency','recurrence_type'].includes(key) ? labels[raw] : '') || String(raw ?? '') || '无'
    }
  }
  visit(value)
  if (details && choice.value.digest) result[fieldNames.digest] = choice.value.digest
  return result
}

function Conflicts({ status, run }) {
  const options = status.local?.domains ?? domains
  const [selectedDomain, setDomain] = useState('')
  const domain = options.includes(selectedDomain) ? selectedDomain : (options[0] || '')
  const [list, setList] = useState(null)
  const [details, setDetails] = useState(false)
  const [selection, setSelection] = useState({})
  const load = () => run({ op: 'conflicts', domain }, { done: r => { setList(r.conflicts); setSelection({}) } })
  return <section className="alcor-peer-task">
    <div className="alcor-peer-row"><label>业务类型<select value={domain} onChange={e => { setDomain(e.target.value); setList(null); setSelection({}) }}>
      {options.map(d => <option key={d} value={d}>{names[d]}</option>)}</select></label>
      <button disabled={!domain} onClick={load}>查看冲突</button></div>
    {list?.length === 0 && <p role="status">没有待处理的冲突。</p>}
    {!!list?.length && <button className="alcor-peer-link" aria-pressed={details} onClick={() => setDetails(!details)}>{details ? '隐藏关联标识' : '查看关联标识'}</button>}
    {list?.map(item => {
      const fields = item.choices.map(choice => displayFields(choice, details))
      const changed = [...new Set(fields.flatMap(Object.keys))].filter(name => new Set(fields.map(row => row[name])).size > 1)
      const title = item.choices.map(c => c.value?.entry ?? c.value).map(r => r?.title || r?.name).find(Boolean) || recordKinds[item.key.split(':')[0]] || names[domain]
      return <fieldset className="alcor-peer-conflict" key={item.key}><legend>{title}</legend>
      {item.choices.map((choice, index) => {
        const peer = status.peers.find(p => p.id === choice.origin)
        const record = choice.value?.entry ?? choice.value
        const deleted = choice.value == null || choice.value.entry === null
        return <div className="alcor-peer-version" key={choice.id}><label><input type="radio" name={item.key} checked={selection[item.key] === choice.id}
          onChange={() => setSelection(old => ({ ...old, [item.key]: choice.id }))} />
          {choice.origin === status.self ? '本机' : peer?.name || ('其他设备（版本 ' + (index + 1) + '）')} · {deleted ? '已删除' : (record?.title || record?.name || '已修改')}</label>
          {!deleted && <dl>{changed.map(name => <div key={name}><dt>{name}</dt><dd>{fields[index][name] ?? '无'}</dd></div>)}</dl>}
        </div>
      })}
      <button disabled={!selection[item.key] || status.local?.write === false} onClick={() => run({ op: 'resolve', domain, key: item.key, choice: selection[item.key], heads: item.choices.map(c => c.id) },
        { done: () => setList(old => old.filter(v => v.key !== item.key)), message: '已采用所选版本' })}>采用此版本</button>
    </fieldset>})}
  </section>
}

export function PeerSyncSettings({ api }) {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState('home')
  const pageTitle = { home:'设备同步', connection:'连接设置', pair:'添加设备', conflicts:'处理冲突' }[view]
  const back = () => setView('home')
  const generation = useRef(0), acting = useRef(false)
  const refresh = useCallback(async () => {
    const request = ++generation.current
    try {
      const next = await call(api, { op: 'status' })
      if (request === generation.current) { setStatus(next); setReadError('') }
      return true
    } catch {
      if (request === generation.current) setReadError('无法读取同步状态，请刷新重试。')
      return false
    }
  }, [api])
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => { if (!document.hidden && !acting.current) void refresh() }, 5000)
    return () => { generation.current++; clearInterval(timer) }
  }, [refresh])
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(''), 4000)
    return () => clearTimeout(timer)
  }, [feedback])
  async function run(request, { done, message } = {}) {
    if (acting.current) return
    acting.current = true; generation.current++; setBusy(true); setError(''); setFeedback('')
    try {
      const result = await call(api, request)
      done?.(result)
      if (message) setFeedback(message)
      if (request.op === 'join') back()
      await refresh()
    } catch (reason) {
      if (request.op === 'sync') {
        await refresh()
        setError('未能完成同步，请重试或查看故障诊断。')
      } else setError(reason?.message || '操作未完成，请刷新设备状态。')
    }
    finally { acting.current = false; setBusy(false) }
  }
  const owner = Boolean(status?.self && status.self === status.owner)
  return <section className="alcor-peer-settings" aria-label="设备同步" data-peer-sync>
    <header>
      <div className="alcor-peer-title">{view !== 'home' && <button className="alcor-peer-icon" onClick={back} aria-label="返回设备同步" title="返回设备同步"><IconChevronLeftOutlineRegular size={17}/></button>}<h2>{pageTitle}</h2></div>
      {view === 'home' && <button className="alcor-peer-icon" aria-label="连接设置" title="连接设置" onClick={() => setView('connection')}><IconSettingsOutlineMedium size={18}/></button>}
    </header>
    {(error || readError) && <Notice tone="error" actions={readError && <Button variant="outline" size="sm" onClick={() => void refresh()}>重新读取</Button>}>{error || readError}</Notice>}
    {status?.error && status.error !== error && <Notice tone="error">{status.error}</Notice>}
    <div className="alcor-peer-feedback" aria-live="polite">{busy ? <Notice>正在处理…</Notice> : feedback && <Notice tone="success">{feedback}</Notice>}</div>
    {!status ? (!error && !readError && <Notice role="status">正在读取同步状态…</Notice>) : <fieldset className="alcor-peer-controls" disabled={busy}>
      {(view === 'home' || view === 'connection') && <LocalDevice status={status} run={run} settings={view === 'connection'} openSettings={() => setView('connection')} openConflicts={() => setView('conflicts')} back={back} />}
      {view === 'pair' && <div className="alcor-peer-task"><Pairing status={status} owner={owner} run={run}/></div>}
      {view === 'conflicts' && <Conflicts key={status.local?.domains.join()} status={status} run={run}/>}
      {view === 'home' && <>
      {status.availableDomains && !status.availableDomains.includes('tasks') && <small>提醒事项与日程由 Apple 账户同步，Alcor 子事务保留在本机。</small>}
      {status.enabled && status.scopeOffer && <div className="alcor-peer-card" aria-label="同步授权调整">
        <h3>同步授权调整</h3>
        <p>当前权限：{accessText(status.local)}</p><p>提议权限：{accessText(status.scopeOffer)}</p>
        <small>同意后才会扩大本机同步范围。拒绝将保留现有权限。</small>
        {status.grantDecision?.id === status.scopeOffer.id ? <p role="status">已选择{status.grantDecision.accept ? '同意' : '拒绝'}，等待管理设备确认。</p> : <div className="alcor-peer-row">
          <button onClick={() => run({ op: 'acceptGrant', offer: status.scopeOffer.id }, { message: '已同意授权调整' })}>同意调整</button>
          <button onClick={() => run({ op: 'rejectGrant', offer: status.scopeOffer.id }, { message: '已拒绝授权调整' })}>拒绝调整</button>
        </div>}</div>}
      {owner && status.requests.length > 0 && <div className="alcor-peer-card"><h3>等待批准</h3>{status.requests.map(peer =>
        <Member api={api} available={status.availableDomains} key={peer.id + peer.domains.join() + peer.write} peer={peer} pending owner run={run} enabled={status.enabled} />)}</div>}
      <section className="alcor-peer-devices">
        <div className="alcor-peer-section-heading"><h3>已配对设备</h3>
          {status.enabled && !status.joining && (owner || !status.peers.length) && <button className="alcor-peer-add" onClick={() => setView('pair')}><IconPlusOutlineRegular size={14}/>添加设备</button>}
        </div>
        {status.peers.length ? <div className="alcor-peer-list">{status.peers.map(peer =>
          <Member api={api} available={status.availableDomains} key={peer.id + peer.domains.join() + peer.write} peer={peer} owner={owner} run={run} enabled={status.enabled} openConflicts={() => setView('conflicts')} />)}</div>
          : <p className="alcor-peer-empty">{status.joining ? '已发送申请，等待另一台设备批准。' : (status.enabled ? '还没有配对的设备。' : '开启同步后即可添加设备。')}</p>}
      </section>
      </>}
    </fieldset>}
  </section>
}
