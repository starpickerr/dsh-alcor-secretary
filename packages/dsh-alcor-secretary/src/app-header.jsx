import { Button, IconPlusOutlineRegular, IconSettingsOutlineMedium, IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import React, { useLayoutEffect, useRef } from 'react'

export function AppHeader({ title, icon: Icon, back, headingRef, children, className }) {
  const header = useRef(null)
  useLayoutEffect(() => {
    const element = header.current
    const desk = element.closest('.alcor-desk')
    if (!desk) return
    const update = () => desk.style.setProperty('--alcor-app-header-height', `${element.offsetHeight}px`)
    const observer = new ResizeObserver(update)
    observer.observe(element)
    update()
    return () => {
      observer.disconnect()
      desk.style.removeProperty('--alcor-app-header-height')
    }
  }, [])
  return <header ref={header} className={className ? `alcor-app-header ${className}` : 'alcor-app-header'}>
    <div className="alcor-business-title">
      {back}
      {Icon && <Icon size={22} aria-hidden="true" />}
      <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h1>
    </div>
    {children && <div className="alcor-app-header-actions">{children}</div>}
  </header>
}

// The same accessible name drives hover help and keyboard/screen-reader navigation.
export const HeaderAction = React.forwardRef(function HeaderAction({ label, icon: Icon = IconPlusOutlineRegular, primary = false, ...props }, ref) {
  return <Button {...props} type="button" ref={ref} variant={primary ? 'primary' : 'ghost'}
    className={primary ? 'alcor-header-primary' : 'alcor-icon-action'} aria-label={label} title={label}>
    <Icon size={18} aria-hidden="true" />
  </Button>
})

export function ModuleSettings({ name, onBack, busy, children }) {
  const heading = useRef(null)
  useLayoutEffect(() => { heading.current?.focus() }, [])
  return <section className="alcor-business">
    <AppHeader title={name + '设置'} icon={IconSettingsOutlineMedium} headingRef={heading}
      back={<HeaderAction label={'返回' + name} icon={IconChevronLeftOutlineRegular} disabled={busy} onClick={onBack} />} />
    <div className="alcor-module-settings">{children}</div>
  </section>
}
