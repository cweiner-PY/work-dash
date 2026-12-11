import type { CSSProperties } from 'react'
import { Toaster as Sonner } from 'sonner'

export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      closeButton
      style={{
        '--normal-bg': 'var(--popover)',
        '--normal-text': 'var(--popover-foreground)',
        '--normal-border': 'var(--border)',
        '--success-bg': 'var(--popover)',
        '--success-text': 'var(--success-ink)',
        '--success-border': 'var(--border)',
        '--error-bg': 'var(--popover)',
        '--error-text': 'var(--danger-ink)',
        '--error-border': 'var(--border)',
        fontFamily: 'var(--font-sans)',
      } as CSSProperties}
    />
  )
}
