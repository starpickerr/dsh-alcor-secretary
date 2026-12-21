import { organizerViewState } from './organizer-view-state.js'
import { watchSecretary } from './preset-availability.js'
import { remote as mailRemote } from '../../dsh-alcor-mail/src/remote.js'
import { mountMail } from '../../dsh-alcor-mail/src/client.jsx'
import { KnowledgeSessionTail } from './knowledge.jsx'
import knowledgeStyle from './knowledge.css'
import {withModeView} from '../../dsh-alcor-plugin-information/src/mode-view.jsx'
import {applicationEnvironment} from '../../dsh-alcor-plugin-information/src/assignments.js'
import noticeStyle from '../../dsh-alcor-plugin-information/src/notice.css'
import automationAnchorStyle from './automation-anchor.css'
import sharedSidebarStyle from './shared-sidebar.css'
import { Notice } from './notice.jsx'
import { canonicalPackage } from './briefing-source-selection.js'
import { PluginBriefingSources, BriefingPluginReturn } from './briefing-sources.jsx'
import { startBriefingRun } from './briefing-task.js'
import React, { useState, useSyncExternalStore } from 'react'
import { remote } from './remote.js'
import { leaveSecretary, canonicalPanel, createModeController, observeSharedMode, legacyPanelIds, openSecretaryHome, startSecretarySession } from './mode.js'
import { SecretaryDesk, SecretarySidebar, ApplicationRail, deskViews } from './desk.jsx'
import { AutomationPage, SharedAutomationPage } from './automation.jsx'
import { registerAutomationUi } from 'alcor:automation-ui'
import { createSpaceNavigation } from './space-navigation.js'
import { SpacePreferences } from './space-preferences.jsx'
import { StorageSettings } from './storage.jsx'
import { AppleSourceSettings } from '../../dsh-alcor-apple/src/settings.jsx'
import { DailyAccess } from './service-sharing.jsx'
import { DevelopmentSection } from './development.jsx'
import devStyle from './development.css'
import { DiagnosticsSection } from './logs.jsx'
import { PeerSyncSettings } from './peer-sync-settings.jsx'
import peerStyle from './peer-sync-settings.css'
import logStyle from './logs.css'
import deskBaseStyle from './desk.css'
import editionStyle from './briefing-edition.css'
import businessStyle from './business-pages.css'
import billStyle from './bills.css'
import financeManagementStyle from './bill-management.css'
import financeImportStyle from './bill-import.css'
import connectionStyle from '../../dsh-alcor-plugin-information/src/connection-settings.css'
import themeStyle from './theme.css'
const deskStyle = devStyle + deskBaseStyle + businessStyle + billStyle + financeManagementStyle + financeImportStyle + connectionStyle + themeStyle + noticeStyle + automationAnchorStyle + sharedSidebarStyle + logStyle + knowledgeStyle + peerStyle + editionStyle
import { remote as organizerRemote } from '../../dsh-alcor-organizer/src/remote.js'
import { Button, FishLogo, IconFolderOpenRegular, IconInspectOutlineRegular, IconLayersOutlineRegular,
  IconNewChatOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

export const inject = ['locale','loader','configForms','slots', 'remote', 'layout', 'uiWorkspace', 'uiSession', 'sessions', 'workspaces']

function Workbench({ navigation, startSession, openSession }) {
  const [error,setError]=useState('')
  async function begin(id) {
    try {setError('');await startSession(id)} catch(reason){setError(reason.message)}
  }
  return <section className="alcor-workbench">
    <header><div className="alcor-workbench-title"><FishLogo size={26} /><h1>DSH 工作台</h1></div>
      <Button variant="primary" onClick={()=>begin()}>开始 DSH 对话</Button></header>
    {error && <Notice tone="error">{error}</Notice>}
    {navigation && <WorkbenchHistory navigation={navigation} begin={begin} openSession={openSession} />}
  </section>
}
function WorkbenchHistory({navigation,begin,openSession}) {
  const [expanded,setExpanded]=useState(false)
  const projects=useSyncExternalStore(navigation.workspaces.subscribe,navigation.workspaces.getSnapshot).items
  const catalog=useSyncExternalStore(navigation.sessions.subscribe,navigation.sessions.getSnapshot)
  return <>
    {projects.length>0 && <section><h2>项目</h2><div className="alcor-workbench-projects">{(expanded?projects:projects.slice(0,4)).map(item=>
      <button type="button" key={item.workspaceId} title={item.path} aria-label={'在'+item.title+'中新建对话'} onClick={()=>begin(item.workspaceId)}>
        <IconFolderOpenRegular size={21} /><span>{item.title}</span><small>{item.sessionIds.length} 段对话</small></button>)}</div>{projects.length>4 && <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?'收起项目':'查看全部项目'}</Button>}</section>}
    {catalog.ids.length>0 && <section><h2>最近对话</h2>{catalog.ids.slice(0,6).map(id=>
      <button className="alcor-workbench-chat" type="button" key={id} onClick={()=>openSession(id)}><IconNewChatOutlineRegular size={16} /><span>{catalog.byId[id]?.displayTitle || '未命名对话'}</span></button>)}</section>}
  </>
}

export async function apply(ctx) {
  await ctx.remote.$mount(remote)
  await ctx.remote.$mount(organizerRemote)
  // Gateway serializes namespace removal. Mount all remotes on this owner so
  // disposing a dependent view never queues a removal behind its own provider.
  if (globalThis.__ALCOR_MAIL__) await ctx.remote.$mount(mailRemote)
  await ctx.inject(['remote.alcorSecretary', 'remote.alcorOrganizer', 'remote.settings', 'remote.agentPresets', 'remote.schedule', 'remote.session'], scope =>
    watchSecretary(scope, mountSecretary, leaveSecretary))
}

async function mountSecretary(ctx) {
  const shared = !globalThis.__ALCOR_CLIENT_SHELL__
  let storage
  try { storage = window.localStorage } catch { /* Settings remain available in memory. */ }
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = deskStyle
    document.head.append(style)
    return () => style.remove()
  })
  await registerViews(ctx, shared, storage)
}

async function registerViews(ctx, shared, storage) {
    let modeController, spaceNavigation
    ctx.inject(['uiConversation'], ctx => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
      name:'conversation.chat.turnTail', id:'alcor-knowledge-sources',
      inject:sessionId => {
        const chat = ctx.uiConversation.binding(ctx.sessions.binding(sessionId)).target('chat')
        return {api:ctx.remote.alcorOrganizer, sessionId, chat, sessionSource:ctx.uiSession.adapter?.current, workspaces:ctx.workspaces.list, keyedHooks:{knowledgeCalls:turn=>chat.getSnapshot().nodes.turnDataSource(Number(turn),'tool-call')}}
      },
    }, KnowledgeSessionTail)))
    let briefingVisit = null
    const visitListeners = new Set()
    const briefingNavigation = {
      getSnapshot: () => briefingVisit,
      subscribe(listener) { visitListeners.add(listener); return () => visitListeners.delete(listener) },
      update(value) { briefingVisit = value; for (const listener of visitListeners) listener() },
    }
    ctx.effect(() => ctx.layout.panelInfo.subscribe(() => {
      if (!briefingVisit) return
      const panel = canonicalPanel(ctx.layout.panelInfo.getSnapshot().activePanelId)
      const expected = briefingVisit.returning ? 'alcor-briefing' : briefingVisit.panel ?? 'plugins'
      if (panel !== expected) briefingNavigation.update(null)
    }))
    const startSession = prompt => { modeController?.switchMode('alcor'); return startSecretarySession(ctx, prompt) }
    const briefingContext = () => {
      const current = ctx.uiSession.adapter.current.getSnapshot().props.sessionId
      const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(current)) || ctx.workspaces.list.getSnapshot().items[0]
      return workspace ? { workspaceId: workspace.workspaceId } : {}
    }
    // Keep the same service identity across panel registrations and deep links.
    const organizerApi = ctx.remote.alcorOrganizer
    const mailVisibility = globalThis.__ALCOR_MAIL__ ? mountMail(ctx, () => {
      if (briefingVisit?.panel==='alcor-mail-settings') briefingNavigation.update({...briefingVisit,returning:true})
      ctx.layout.selectPanel('alcor-briefing')
    }, shared, (panel,target)=>{
      if (panel==='alcor-briefing' && target) {
        briefingNavigation.update({returning:true,view:{selected:target}})
        modeController?.switchMode('alcor')
        return ctx.layout.selectPanel(panel)
      }
      if (panel==='alcor-calendar' && target) Object.assign(organizerViewState(organizerApi,panel),{view:'day',selected:target,scroll:0})
      if (panel==='alcor-tasks' && target) Object.assign(organizerViewState(organizerApi,panel),{taskView:'all',mailTask:target,list:'all',search:'',scroll:0})
      navigate(panel)
    }) : null
    const SchoolSources=withModeView(ctx,'@alcor/elearning',PluginBriefingSources)
    ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({ name: 'plugins.detail.section', id: 'alcor-briefing-sources', inject: () => ({ api: ctx.remote.alcorOrganizer }) }, props=>props.subject?.kind==='bundle' && canonicalPackage(props.subject.pkg?.name)==='@starpickerr/dsh-fudan-elearning' ? <SchoolSources {...props}/> : null))
    ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
      name:'plugins.detail.actions', id:'alcor-briefing-return', order:-10,
      inject:() => ({navigation:briefingNavigation, onReturn:() => {
        const visit = briefingVisit
        if (!visit) return
        modeController?.switchMode('alcor')
        briefingNavigation.update({...visit, returning:true})
        ctx.layout.selectPanel('alcor-briefing')
      }}),
    }, BriefingPluginReturn))
    const navigate = panel => { briefingNavigation.update(null); modeController?.switchMode('alcor'); ctx.layout.selectPanel(canonicalPanel(panel)) }
    ctx.effect(() => {
      const open = ({detail}) => {
        if (!detail || !['entry','budget','loan','reimbursement','subscription','refund','anomaly','summary'].includes(detail.kind) || typeof detail.id!=='string') return
        globalThis[Symbol.for('alcor.finance.route')] = {kind:detail.kind,id:detail.id}
        navigate('alcor-bills')
        window.dispatchEvent(new Event('alcor:finance-ready'))
      }
      window.addEventListener('alcor:finance-open',open)
      return () => window.removeEventListener('alcor:finance-open',open)
    })
    // Keep the previous entry as an alias for saved layouts and unpatched DSH clients.
    for (const panel of [...new Set([...legacyPanelIds, ...deskViews.map(view => view.id)])].filter(key => canonicalPanel(key) !== 'alcor-schedules')) ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, inject: () => ({
      startSession,
      openSession: id => ctx.uiWorkspace.openSession(id),
      view: canonicalPanel(panel),
      business: organizerApi, sharing:ctx.remote.alcorSecretary,
      openCalendarDay: day => {
        Object.assign(organizerViewState(organizerApi, 'alcor-calendar'), {view:'day',selected:day,scroll:0})
        navigate('alcor-calendar')
      },
      startBriefing: date => startBriefingRun({ api: ctx.remote.alcorOrganizer, context: briefingContext(), date }),
      workspaces: ctx.workspaces.list,
      briefingView:() => briefingVisit?.returning ? briefingVisit.view : undefined,
      openPlugins: (name, view) => {
        modeController?.switchMode('alcor')
        if (globalThis.__ALCOR_MAIL__ && name && canonicalPackage(name)==='@starpickerr/dsh-email') {
          briefingNavigation.update({packageName:name,view,returning:false,panel:'alcor-mail-settings'})
          return ctx.layout.selectPanel('alcor-mail-settings')
        }
        briefingNavigation.update({packageName:name, view, returning:false})
        const navigation = ctx.get('pluginNavigation')
        if (name && navigation) navigation.openBundle(name)
        else if (navigation) navigation.openList()
        else ctx.layout.selectPanel('plugins')
      },
      sessionSource: ctx.uiSession.adapter?.current,
      currentSession: () => ctx.uiSession.adapter?.current?.getSnapshot()?.props?.sessionId,
      modeNotice: () => modeController?.notice,
    }) }, SecretaryDesk))
    const automationProps = (scope, available = false) => ({ scope, api: ctx.remote.alcorOrganizer, schedule: ctx.remote.schedule,
      available, openNative: () => ctx.layout.selectPanel('schedules'),
    })
    if (shared) {
      registerAutomationUi(ctx)
      for (const panel of ['alcor-schedules', 'stella-schedules']) ctx.slots.inject('main', () => ctx.slots.register({name:'main',key:panel,inject:()=>({api:ctx.remote.alcorOrganizer,schedule:ctx.remote.schedule})},SharedAutomationPage))
    } else {
      for (const panel of ['alcor-schedules', 'stella-schedules']) ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, inject: () => automationProps('alcor') }, AutomationPage))
      ctx.slots.inject('schedule.manager.header', () => {
        for (const panel of ['alcor-schedules', 'stella-schedules']) ctx.slots.register({ name: 'main', key: panel, priority: -10, inject: () => automationProps('alcor', true) }, AutomationPage)
        ctx.slots.register({ name: 'main', key: 'schedules', priority: -10, inject: () => automationProps('all', true) }, AutomationPage)
      })
    }
    function settingsSection(id, order, label, inject, page, icon) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id, order, label: () => label, inject,
      }, page))
      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id }, icon))
    }
    const organizer = () => ({ api: ctx.remote.alcorOrganizer })
    const secretary = () => ({ api: ctx.remote.alcorSecretary })
    if (globalThis.__ALCOR_DEV__ || /Mac/.test(globalThis.navigator?.platform ?? '')) {
      settingsSection('alcor-storage', 26, '数据与存储', organizer, StorageSettings, IconFolderOpenRegular)
      settingsSection('alcor-apple-sources', 27, '数据来源', organizer, AppleSourceSettings, IconLayersOutlineRegular)
    }
    if (globalThis.__ALCOR_DEV__) {
      settingsSection('alcor-development', 28, '开发环境', secretary, DevelopmentSection, IconInspectOutlineRegular)
    } else if (/Mac/.test(globalThis.navigator?.platform ?? '')) {
      settingsSection('alcor-daily-access', 28, '开发授权', secretary, DailyAccess, IconInspectOutlineRegular)
    }
    settingsSection('alcor-peer-sync', 29, '设备同步', organizer, PeerSyncSettings, IconRefreshOutlineRegular)
    settingsSection('alcor-diagnostics', 30, '故障诊断', secretary, DiagnosticsSection, IconSearchOutlineRegular)
    if (!shared) ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'alcor', order: 5, label: () => 'Alcor' }, () => (
      spaceNavigation && <div className="alcor-settings-content"><SpacePreferences navigation={spaceNavigation} allWorkspaces={ctx.workspaces.list} allSessions={ctx.sessions.list} /></div>
    )))
    if(applicationEnvironment()!=='alcor')ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh', inject: () => ({ navigation:spaceNavigation, startSession:id => spaceNavigation ? spaceNavigation.startSession(id) : ctx.uiWorkspace.startSession(id), openSession:id => ctx.uiWorkspace.openSession(id) }) }, Workbench))
    const pluginPanels = {
      list: () => ctx.slots.entriesOfSlot('sidebar.panellist'),
      subscribe: listener => ctx.slots.subscribe('sidebar.panellist', listener),
    }
    if (shared) {
      ctx.effect(() => observeSharedMode(ctx))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'alcor-applications',
        inject: () => ({ navigate, mailVisibility,
          newChat: () => { briefingNavigation.update(null); return startSession() },
          openHome: () => { briefingNavigation.update(null); return openSecretaryHome(ctx) },
          toggleSidebar: () => ctx.layout.toggleSidebar(), pluginPanels }),
      }, ApplicationRail))
      return
    }
    ctx.slots.inject('shell.top', () => {
      const controller = createModeController(ctx, storage)
      modeController = controller
      spaceNavigation = createSpaceNavigation(ctx, controller)
      let releaseSidebar
      const syncSidebar = () => {
        if (controller.getSnapshot() === 'alcor' && !releaseSidebar) {
          releaseSidebar = ctx.slots.register({ name: 'sidebar', priority: -10, locale: 'sidebar', inject: () => ({
            navigate, startSession, pluginPanels, toggleSidebar: () => ctx.layout.toggleSidebar(),
          }) }, SecretarySidebar)
        } else if (controller.getSnapshot() !== 'alcor' && releaseSidebar) {
          releaseSidebar(); releaseSidebar = undefined
        }
      }
      syncSidebar()
      const stop = controller.subscribe(syncSidebar)
      ctx.effect(() => () => {
        stop(); releaseSidebar?.(); spaceNavigation.dispose(); modeController = undefined; controller.dispose()
      })
    })
}
