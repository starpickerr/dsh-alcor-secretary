import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

// Retain our MIT-derived manager as Alcor UI; never apply its official-module registration.
export function automationUiPlugin() {
  return { name: 'alcor-automation-ui', setup(build) {
    build.onResolve({ filter: /^alcor:automation-ui$/ }, () => ({ path: 'manager', namespace: 'alcor-automation-ui' }))
    build.onLoad({ filter: /.*/, namespace: 'alcor-automation-ui' }, async () => {
      const directory = new URL('../../packages/dsh-alcor-secretary/vendor/', import.meta.url)
      const source = await readFile(new URL('ui-schedule/lib/client.js', directory), 'utf8')
      const provenance = JSON.parse(await readFile(new URL('NATIVE-UI-PROVENANCE.json', directory), 'utf8'))
      if (createHash('sha256').update(source).digest('hex') !== provenance.clients['ui-schedule'].client) throw Error('Retained automation UI provenance mismatch')
      const start = source.indexOf('\t\tObject.defineProperty(exports,'), end = source.lastIndexOf('\t\texports.apply = apply;')
      if (start < 0 || end < start || source.split('props.renderSlot("schedule.manager.header", {})').length !== 2) throw Error('Unexpected retained automation UI structure')
      let contents = source.slice(start, end).replace('props.renderSlot("schedule.manager.header", {})', 'props.managerHeader ?? props.renderSlot("alcor.automation.header", {})') + `
exports.registerAutomationUi = function(ctx) {
  ctx.effect(() => ctx.locale.register('alcor.automation', {zh,en,ja,es,fr,de,ru,pt}));
  ctx.effect(()=>ctx.slots.registerFactory({name:'alcor.automation.view',scope:'root',locale:'alcor.automation',
    children:{'alcor.automation.header':{kind:'list',scope:'root'}}, store:createEditorStore(),
    inject:()=>({wire:(remote,onNew)=>wireManager(ctx,remote,()=>{},()=>{},id=>ctx.uiWorkspace.openSession(id),onNew)})
  },ScheduleManager),'alcor: automation view');
};
`
      if (contents.split('props.scopeLabel &&').length !== 2) throw Error('Unexpected automation scope label')
      contents = contents.replace('props.scopeLabel &&', '!props.hideScopeLabel && props.scopeLabel &&')
      const heading = /jsxs\)\("div", \{\s*className: TaskManagerPage_module_css_default\.pageHeading,\s*children: \[\s*\/\* @__PURE__ \*\/ \(0, react_jsx_runtime\.jsx\)\("h1", \{\s*ref: headingRef,\s*tabIndex: -1,\s*children: t\("title"\)\s*\}\),/g
      if ([...contents.matchAll(heading)].length !== 1) throw Error('Unexpected Alcor automation page heading')
      contents = contents.replace(heading, 'jsxs)(AppHeader, { title: t("title"), icon: _deepseek_ai_dsh_client_ui_primitives.IconAlarmClockOutlineRegular, headingRef, children: [')
      // Keep the native menu, focus return and editor callbacks. Group the scope with the status filters.
      const actions = contents.indexOf('props.header,', contents.indexOf('jsxs)(AppHeader,'))
      const menu = contents.indexOf('(0, react_jsx_runtime.jsxs)(_deepseek_ai_dsh_client_ui_primitives.Menu, {', actions)
      const anchor = contents.indexOf('anchor:', menu)
      const items = contents.indexOf('children: [', anchor)
      const endMenu = contents.indexOf('})]', contents.indexOf('children: t("host.manualCreate")', items))
      const status = contents.indexOf('className: TaskManagerPage_module_css_default.filters,', endMenu)
      const search = contents.indexOf('className: TaskManagerPage_module_css_default.searchTools,', status)
      const nextRow = contents.lastIndexOf('(0, react_jsx_runtime.jsxs)("div",', search)
      if (!(actions > 0 && menu > actions && anchor > menu && items > anchor && endMenu > items && status > endMenu && nextRow > status && search > nextRow)) {
        throw Error('Unexpected automation toolbar structure')
      }
      contents = contents.slice(0, actions) + `
        (0, react_jsx_runtime.jsx)(HeaderAction, {label: "刷新自动化", icon: _deepseek_ai_dsh_client_ui_primitives.IconRefreshOutlineRegular, onClick: () => onRetry(catalog.readRequest)}),
        ` + contents.slice(menu, anchor) + `
          anchor: (0, react_jsx_runtime.jsx)(HeaderAction, {
            ref: createTriggerRef, primary: true, label: t("new.action"), "aria-haspopup":"menu",
            "aria-expanded": createMenuOpen, onClick: () => setCreateMenuOpen(value => !value)
          }),
        ` + contents.slice(items, endMenu) + `
          })] }),
        (0, react_jsx_runtime.jsxs)("div", {className:"alcor-automation-filters", children:[
          (0, react_jsx_runtime.jsx)("div", {
            ` + contents.slice(status, nextRow) + `props.header] }),
        ` + contents.slice(nextRow)
      const filters = 'className: TaskManagerPage_module_css_default.filterTabs,'
      if (contents.split(filters).length !== 2) throw Error('Unexpected Alcor automation status filters')
      contents = contents.replace(filters, 'className: clsx(TaskManagerPage_module_css_default.filterTabs, "alcor-view-switch"),')
      contents = "const {AppHeader, HeaderAction} = require('./packages/dsh-alcor-secretary/src/app-header.jsx');\n"
        + "const {useAutomationAnchor} = require('./packages/dsh-alcor-secretary/src/automation-anchor.jsx');\n"
        + contents.replaceAll('_deepseek_ai_dsh_client_ui_primitives.useAnchoredPosition', 'useAutomationAnchor')
      // Keep the retained view's CSS separate from the independently updated native view.
      contents = contents.replaceAll('@deepseek-ai/dsh-client-ui-schedule/', '@alcor/automation-ui/')
      for (const prefix of new Set([...source.matchAll(/\.([A-Za-z0-9]{6}_)\w/g)].map(match=>match[1]))) contents = contents.replaceAll(prefix, 'alcor_' + prefix)
      return { contents, loader: 'js', resolveDir: fileURLToPath(new URL('../../', import.meta.url)) }
    })
  } }
}
