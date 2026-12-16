import * as React from 'react'
import { JSDOM } from 'jsdom'

export const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})

const globals: Record<string, unknown> = globalThis
globals.window = dom.window
globals.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
globals.IS_REACT_ACT_ENVIRONMENT = true
// tsx compiles src/*.tsx with the classic JSX runtime because tsconfig.json has no compilerOptions.
globals.React = React
globals.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
for (const key of [
  'HTMLElement',
  'Element',
  'Node',
  'MutationObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'Event',
  'FocusEvent',
  'KeyboardEvent',
  'MouseEvent',
  'PopStateEvent',
  'HTMLTextAreaElement',
  'HTMLInputElement',
  'localStorage',
  'Range',
  'getSelection',
] as const) {
  globals[key] = (dom.window as unknown as Record<string, unknown>)[key]
}

dom.window.scrollTo = () => {}
dom.window.Element.prototype.scrollIntoView = () => {}

export const windowState = { focused: true }
dom.window.document.hasFocus = () => windowState.focused
