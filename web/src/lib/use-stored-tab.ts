import { useState } from 'react'

export type Tab = 'board' | 'team'

const TAB_KEY = 'work-dash:tab'

function storedTab(): Tab {
  try {
    return localStorage.getItem(TAB_KEY) === 'team' ? 'team' : 'board'
  } catch {
    return 'board'
  }
}

export function useStoredTab() {
  const [tab, setTab] = useState<Tab>(storedTab)
  const chooseTab = (next: Tab) => {
    setTab(next)
    try { localStorage.setItem(TAB_KEY, next) } catch {}
  }
  return [tab, chooseTab] as const
}
