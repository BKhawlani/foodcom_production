import { describe, expect, it } from 'vitest'
import { parseSidebarPreference, parseWorkspacePreferences } from './preference'

describe('sidebar preference', () => {
  it('preserves explicit choices and falls back to the viewport for unknown values', () => {
    expect(parseSidebarPreference('expanded')).toBe('expanded')
    expect(parseSidebarPreference('collapsed')).toBe('collapsed')
    expect(parseSidebarPreference(null)).toBeNull()
    expect(parseSidebarPreference('true')).toBeNull()
  })
})

it('preserves supported workspace preferences and defaults invalid fields independently', () => {
  expect(parseWorkspacePreferences('{"density":"compact","pageSize":25,"refreshSeconds":60}'))
    .toEqual({ density: 'compact', pageSize: 25, refreshSeconds: 60 })
  expect(parseWorkspacePreferences('{"density":"compact","pageSize":0,"refreshSeconds":"30"}'))
    .toEqual({ density: 'compact', pageSize: 10, refreshSeconds: 0 })
  expect(parseWorkspacePreferences('{')).toEqual({ density: 'standard', pageSize: 10, refreshSeconds: 0 })
})
