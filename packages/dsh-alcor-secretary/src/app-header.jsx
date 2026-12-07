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
