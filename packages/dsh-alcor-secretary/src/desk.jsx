import { KnowledgePage } from './knowledge.jsx'
import {sharedWorkspaceContext} from './shared-workspace.js'
import { Notice } from './notice.jsx'
import { BearLogo } from './bear-logo.jsx'
import { SectionToggle, WorkspaceToggle, useSidebarSection } from './sidebar-sections.jsx'
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, useModalLayer, IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, IconPluginPinwheelOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { BusinessDesk, applicationViews } from './business.jsx'
import { BriefingWorkspace } from './briefing.jsx'
import { canonicalPanel } from './mode.js'

export const deskViews = applicationViews

export function SecretaryDesk({ startSession, openSession, modeNotice, view = 'alcor-tasks', business, currentSession, openPlugins, briefingNavigation, startBriefing, workspaces }) {
  const [startError, setStartError] = useState('')
  const briefingVisit = useSyncExternalStore(briefingNavigation.subscribe, briefingNavigation.getSnapshot)
  async function begin(prompt) {
    setStartError('')
    try { await startSession(prompt) } catch (error) { setStartError(error.message) }
  }
  const date = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date())
  const currentView = deskViews.find(item => item.id === view)
  const application = applicationViews.some(item => item.id === view)
  return <section className={`alcor-desk${application ? ' alcor-desk-application' : ''}`}>
    {!application && <><header className="alcor-desk-header"><span className="alcor-wordmark">私人秘书</span><span>{date}</span></header>
    <div className="alcor-page-heading"><div><h1>{currentView.label}</h1>
      </div>
      <Button variant="outline" className="alcor-heading-chat" onClick={() => begin()}><IconNewChatOutlineRegular size={16} />开始 Alcor 对话</Button></div></>}
    {startError && <Notice tone="error" role="alert" className="alcor-error">{startError}</Notice>}
    {globalThis.__ALCOR_CLIENT_SHELL__ && modeNotice?.() && <Notice role="status" tone="warning">{modeNotice()}</Notice>}
    {view === 'alcor-briefing' && <BriefingWorkspace api={business} openSession={openSession} openPlugins={openPlugins} initialView={briefingVisit?.returning ? briefingVisit.view : undefined} startBriefing={startBriefing} workspaces={workspaces} currentSession={currentSession} />}
    {view === 'alcor-knowledge' && <KnowledgePage api={business} />}
    {application && view !== 'alcor-briefing' && view !== 'alcor-knowledge' && <BusinessDesk key={view} view={view} api={business} currentSession={currentSession} startSession={begin} openSession={openSession} />}
  </section>
}

export function SecretarySidebar({ collapsed, drawer, width, navigate, startSession, toggleSidebar, usePanelInfo, useRemoteAccess, renderFactorySlot, renderSlot, nativeShared=false, pluginPanels, t }) {
  const panel = usePanelInfo(value => value.activePanelId)
  const canManagePlugins = useRemoteAccess('pluginManager/listBundles')
  const applications = [...applicationViews]
  const system = canManagePlugins ? [{ id:'plugins', label:'插件', icon:IconPluginPinwheelOutlineRegular }] : []
  const [error, setError] = useState('')
  const sidebar = useRef()
  const nav = useRef(null)
  const appsSection = useSidebarSection('applications')
  const systemSection = useSidebarSection('system')
  const wide = drawer || !collapsed
  useModalLayer(sidebar, drawer && !collapsed, toggleSidebar)
  const actions=<>
    <button type="button" className="alcor-sidebar-chat" title={t('session.new.label')} aria-label={t('session.new.label')} onClick={async () => { setError(''); try { await startSession() } catch (reason) { setError(reason.message) } }}><IconNewChatOutlineRegular size={17} />{wide && <span>新对话</span>}</button>
    {error && <Notice tone="error" role="alert">{error}</Notice>}
    <nav aria-label="秘书功能" ref={nav}>{[['应用', applications, appsSection], ['系统', system, systemSection]].map(([label, items, section]) =>
      <div className="alcor-nav-group" role="group" aria-label={label} key={label}>
        {wide && <SectionToggle label={label} section={section} />}
        {(!wide || section.expanded) && <>
          {items.map(item => {
            const Icon = item.icon
            return <button key={item.id} type="button" title={item.label} aria-label={item.label} aria-current={canonicalPanel(panel) === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}>
              <Icon size={18} />{wide && <span>{item.label}</span>}
            </button>
          })}
          {label === '系统' && <PluginPanels source={pluginPanels} wide={wide} panel={panel} navigate={navigate} />}
        </>}
      </div>)}</nav>
    {wide && <WorkspaceToggle nav={nav} />}
  </>
  return <aside className="alcor-sidebar" data-native-shared={nativeShared || undefined} ref={sidebar} style={{ width: wide ? width : 56 }} data-collapsed={!wide || undefined} data-shortcut-modal={drawer ? 'sidebar' : undefined} role={drawer && !collapsed ? 'dialog' : undefined} aria-modal={drawer && !collapsed ? true : undefined} tabIndex={-1} aria-label="Alcor 秘书导航">
    <div className="alcor-sidebar-brand"><span className="alcor-emblem" aria-hidden="true"><BearLogo size={32} /></span>{wide && <span>Alcor</span>}<button type="button" data-sidebar-toggle title={t(collapsed ? 'toggle.open' : 'toggle.collapse')} aria-label={t(collapsed ? 'toggle.open' : 'toggle.collapse')} onClick={toggleSidebar}><IconPanelLeftOutlineRegular size={17} /></button></div>
    {actions}
    <section className="alcor-sidebar-workspaces" aria-label="工作区与会话">{nativeShared ? renderSlot('sidebar.workspaces', {wide,expandSidebar:()=>{if(collapsed)toggleSidebar()}}, {hookContext:sharedWorkspaceContext}) : renderFactorySlot('workspace.browser', { wide, expandSidebar: () => { if (collapsed) toggleSidebar() } })}</section>
    <footer>{nativeShared ? <>{renderSlot('sidebar.footer.action',{wide})}{renderSlot('sidebar.settings',{wide})}</> : renderFactorySlot('settings.shell', { wide })}</footer>
  </aside>
}


export function ApplicationRail({navigate, openHome, toggleSidebar, usePanelInfo, pluginPanels}) {
  const panel = usePanelInfo(value => value.activePanelId)
  const home = panel == null || panel === 'conversation'
  const [error, setError] = useState('')
  const nav = useRef(null)
  useLayoutEffect(() => {
    const frame = nav.current?.closest('[data-shell-overlay]')?.parentElement
    if (!frame) return
    const sidebar = frame.querySelector(':scope > [class$="_sidebarCol"]')
    // An open native drawer makes the main panel inert, including when opened by a shortcut.
    const syncDrawer = () => {
      if (!home && frame.matches('[data-sidebar-drawer]:not([data-sidebar-collapsed])')) toggleSidebar()
      // In the closed drawer, only the native account launcher is painted outside it.
      if (sidebar?.inert && frame.matches('[data-sidebar-drawer][data-sidebar-collapsed]')) sidebar.inert = false
    }
    const observer = new MutationObserver(syncDrawer)
    observer.observe(frame, { attributes:true, attributeFilter:['data-sidebar-drawer','data-sidebar-collapsed'] })
    if (sidebar) observer.observe(sidebar, { attributes:true, attributeFilter:['inert'] })
    syncDrawer()
    return () => {
      observer.disconnect()
      if (sidebar && frame.matches('[data-sidebar-drawer][data-sidebar-collapsed]')) sidebar.inert = true
    }
  }, [home, toggleSidebar])
  const action = ({id, label, icon: Icon}) => <button key={id} type="button" title={label} aria-label={label}
    aria-current={canonicalPanel(panel) === id ? 'page' : undefined} onClick={() => navigate(id)}>
    <Icon size={21}/>
  </button>
  async function goHome() {
    setError('')
    try { await openHome() } catch (reason) { setError(reason.message) }
  }
  return <aside className="alcor-sidebar-actions alcor-app-rail" aria-label="Alcor" data-alcor-page={home ? undefined : ''}>
    <nav aria-label="Alcor 应用导航" ref={nav}>
      <button type="button" title="新建 Alcor 对话" aria-label="新建 Alcor 对话" className="alcor-sidebar-chat" onClick={goHome}>
        <BearLogo size={30}/>
      </button>
      <button type="button" title="首页" aria-label="首页"
        aria-current={home ? 'page' : undefined} onClick={goHome}>
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 10.5 12 3.5l8.5 7V19a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5a1 1 0 0 0-1-1h-3a1 1 0 0 0-1 1v5H5A1.5 1.5 0 0 1 3.5 19z"/>
        </svg>
      </button>
      <div className="alcor-nav-group" role="group" aria-label="应用">
        {applicationViews.filter(item => item.id !== 'alcor-schedules').map(action)}
        <PluginPanels source={pluginPanels} wide={false} panel={panel} navigate={navigate} only="dsh-message-channel"/>
      </div>
    </nav>
    {error && <Notice tone="error" role="alert">{error}</Notice>}
    <WorkspaceToggle nav={nav}/>
  </aside>
}

function MessageChannelIcon({ size }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3.5 4h13A1.5 1.5 0 0 1 18 5.5v7A1.5 1.5 0 0 1 16.5 14H9l-4.5 3v-3h-1A1.5 1.5 0 0 1 2 12.5v-7A1.5 1.5 0 0 1 3.5 4Z" />
    <path d="M6 8h8M6 11h5" />
  </svg>
}

export function PluginPanels({source, wide, panel, navigate, only}) {
  const [entries,setEntries] = useState(() => source.list())
  useEffect(() => { const refresh=()=>setEntries(source.list()); const stop=source.subscribe(refresh); refresh(); return stop },[source])
  const panels=entries.map(({options})=>options).filter(row=>only ? row.id === only : !['plugins','schedules'].includes(row.id)).sort((a,b)=>(a.order??0)-(b.order??0))
  if (!panels.length) return null
  return <>{panels.map(row=>{
    const label=typeof row.label==='function' ? row.label() : row.label ?? row.id
    const Icon = row.id === 'dsh-message-channel' ? MessageChannelIcon : IconPluginPinwheelOutlineRegular
    return <button type="button" key={row.id} title={label} aria-label={label} aria-current={panel===row.id?'page':undefined} onClick={()=>navigate(row.id)}>
      <Icon size={only ? 21 : 18} />{wide && <span>{label}</span>}
    </button>
  })}</>
}
