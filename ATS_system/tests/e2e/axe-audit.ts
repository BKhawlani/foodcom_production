import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import axe from 'axe-core'

declare global {
  interface Window { axe?: Pick<typeof axe, 'run'> }
}

export async function audit(page: Page, context: string) {
  await page.addScriptTag({ content: axe.source })
  const findings = await page.evaluate(async () => {
    const engine = window.axe
    if (!engine) throw new Error('axe-core did not load')
    const result = await engine.run({
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    })
    return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }))
  })
  expect(findings, context).toEqual([])
}
