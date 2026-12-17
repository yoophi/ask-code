import { test, expect, type Locator } from '@playwright/test'

const sample = [
  'const total = 8',
  'const subtotal = total + 1',
  'const Total = "total"',
  '// total',
  ...Array.from({ length: 100 }, (_, i) => '  const value' + i + ' = ' + i),
  'console.log(total)',
].join('\n')
const files: Record<string, string> = {
  'app.mjs': sample,
  'main.rs': 'fn main() { let count = 1; }',
  'test.py': 'def run():\n    return 1',
  'types.pyi': 'def run() -> int: ...',
  'App.java': 'public class App {}',
  start: '#!/usr/bin/env node\nconst result = 1',
  'entry.cjs': 'const result = 2',
  'view.tsx': 'const label: string = "Hello"',
  'docs.md': '# Title\n\n' + 'Paragraph\n\n'.repeat(100),
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript((files) => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (cmd: string, args: { path: string }) => {
          switch (cmd) {
            case 'receive':
              return [{ repo: '/work', guide: null }]
            case 'entries':
              return Object.keys(files).map((name) => ({ name, dir: false }))
            case 'source':
              return files[args.path]
            case 'agent_connection':
              throw Error('offline')
          }
        },
      },
    })
  }, files)
  await page.goto('/')
})
test('Vim motions are opt-in, persistent, and scoped to focused viewers', async ({ page }, info) => {
  const dialog = page.getByRole('dialog', { name: '설정' })
  const vim = page.getByRole('switch', { name: 'Vim 키 이동' })
  const line = page.locator('.active-line-number')
  const press = (key: string) => page.keyboard.press(key)
  await page.getByTitle('app.mjs').click()
  await page
    .locator('.view-line')
    .first()
    .click({ position: { x: 2, y: 10 } })
  await press('j')
  await expect(line).toHaveText('1')
  await press('Meta+,')
  await expect(dialog).toBeVisible()
  await expect(vim).not.toBeChecked()
  await vim.check()
  await page.screenshot({ path: info.outputPath('settings.png') })
  await press('Escape')
  await expect(dialog).toBeHidden()
  await press('j')
  await expect(line).toHaveText('2')
  await press('ArrowDown')
  await expect(line).toHaveText('3')
  await page.keyboard.type('3j')
  await expect(line).toHaveText('6')
  await press('k')
  await expect(line).toHaveText('5')
  await page.keyboard.type('42G')
  await expect(line).toHaveText('42')
  await page.keyboard.type('gg')
  await expect(line).toHaveText('1')
  await press('G')
  await expect(line).toHaveText('105')
  await page.keyboard.type('gg0')
  await expect(line).toHaveText('1')
  const cursor = page.locator('.cursors-layer .cursor').first()
  const offset = () => cursor.evaluate((el) => parseFloat((el as HTMLElement).style.left))
  await expect.poll(offset).toBe(0)
  await press('l')
  await expect.poll(offset).toBeGreaterThan(0)
  await press('h')
  await expect.poll(offset).toBe(0)
  await press('w')
  await expect.poll(offset).toBeGreaterThan(10)
  await press('b')
  await expect.poll(offset).toBe(0)
  await press('Control+d')
  await expect(line).not.toHaveText('1')
  await press('Control+u')
  await expect(line).toHaveText('1')
  await press('/')
  const find = page.locator('.find-widget textarea, .find-widget input[type=text]').first()
  await expect(find).toBeFocused()
  await page.keyboard.type('hjkl')
  await expect(find).toHaveValue('hjkl')
  await find.fill('const')
  await expect(page.locator('.attach')).toContainText('app.mjs#L1')
  await press('Escape')
  await press('n')
  await expect(line).toHaveText('2')
  await press('N')
  await expect(line).toHaveText('1')
  await page.locator('.line-numbers').filter({ hasText: /^2$/ }).click()
  const inline = page.getByLabel('코드 댓글')
  await expect(inline).toBeFocused()
  await inline.pressSequentially('hjkl')
  await expect(inline).toHaveValue('hjkl')
  await press('Meta+,')
  await dialog.getByText('완료').click()
  await expect(inline).toHaveValue('hjkl')
  await expect(inline).toBeFocused()
  await press('Escape')
  const chat = page.getByLabel('질문', { exact: true })
  await chat.pressSequentially('gg 2j')
  await expect(chat).toHaveValue('gg 2j')
  await page.reload()
  await page.getByTitle('app.mjs').click()
  await expect(line).toHaveText('1')
  await press('j')
  await expect(line).toHaveText('2')
  await page.getByTitle('docs.md').click()
  const preview = page.locator('.document')
  await expect(preview).toBeFocused()
  await press('G')
  await expect.poll(() => preview.evaluate((e) => e.scrollTop)).toBeGreaterThan(0)
  await page.keyboard.type('gg')
  await expect.poll(() => preview.evaluate((e) => e.scrollTop)).toBe(0)
})

async function expectOffscreenMarker(minimap: Locator) {
  // The last use is outside the viewport. Its green marker should still appear on the map.
  await expect
    .poll(() =>
      minimap.locator('canvas').evaluateAll((canvases) =>
        canvases.some((canvas) => {
          if (!(canvas instanceof HTMLCanvasElement)) return false
          const { width, height } = canvas
          const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
          for (let i = 0; i < pixels.length; i += 4) {
            if (
              pixels[i] === 0 &&
              pixels[i + 1] === 134 &&
              pixels[i + 2] === 116 &&
              pixels[i + 3] > 0 &&
              Math.floor(i / 4 / width) > 95
            )
              return true
          }
          return false
        }),
      ),
    )
    .toBe(true)
}

for (const mode of ['normal', 'vim']) {
  test(`the cursor tracks identifiers without a selection in ${mode} mode`, async ({ page }) => {
    await expect(page.getByTitle('app.mjs')).toBeVisible()
    if (mode === 'vim') {
      await page.keyboard.press('Meta+,')
      await page.getByRole('switch', { name: 'Vim 키 이동' }).check()
      await page.getByText('완료').click()
    }
    await page.getByTitle('app.mjs').click()
    const lines = page.locator('.view-line')
    const marks = page.locator('.identifier-match')
    const outside = page.getByRole('button', { name: '설정', exact: true })
    if (mode === 'normal') await lines.first().click({ position: { x: 2, y: 10 } })
    else await expect(page.locator('.active-line-number')).toHaveText('1')
    await outside.hover()
    const press = (normal: string, vim: string) => page.keyboard.press(mode === 'vim' ? vim : normal)
    if (mode === 'vim') await page.keyboard.press('w')
    else for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight')
    await expect(marks).toHaveText(['total', 'total'], { timeout: 2500 })
    await expectOffscreenMarker(page.locator('.minimap'))
    await expect(page.locator('.attach')).toHaveText('app.mjs')
    // Hover temporarily overrides the cursor. Leaving the identifier restores it.
    await lines.nth(1).getByText('subtotal', { exact: true }).hover()
    await expect(marks).toHaveText(['subtotal'])
    await lines.nth(3).hover({ position: { x: 35, y: 10 } })
    await expect(marks).toHaveText(['total', 'total'])
    await press('ArrowDown', 'j')
    await expect(marks).toHaveText(['subtotal'])
    await outside.hover()
    await press('ArrowUp', 'k')
    await expect(marks).toHaveText(['total', 'total'])
    await press('ArrowDown', 'j')
    await press('ArrowDown', 'j')
    await expect(marks).toHaveText(['Total'])
    await press('ArrowDown', 'j')
    await expect(marks).toHaveCount(0)
    // A plain click highlights even after the pointer leaves the viewer.
    await lines.first().getByText('total', { exact: true }).click()
    await outside.hover()
    await expect(marks).toHaveText(['total', 'total'])
    await expect(page.getByLabel('코드 댓글')).toHaveCount(0)
  })
}

test('Vim visual selections attach code and keep occurrences after focus moves', async ({ page }) => {
  await expect(page.getByTitle('app.mjs')).toBeVisible()
  await page.keyboard.press('Meta+,')
  await page.getByRole('switch', { name: 'Vim 키 이동' }).check()
  await page.getByText('완료').click()
  await page.getByTitle('app.mjs').click()
  await expect(page.locator('.active-line-number')).toHaveText('1')
  const marks = page.locator('.identifier-match')
  const attachment = page.locator('.attach')
  const selected = page.locator('.view-overlays .selected-text').first()
  const question = page.getByLabel('질문', { exact: true })
  await page.keyboard.type('gg0wvw')
  await expect(attachment).toContainText('app.mjs#L1')
  await expect(selected).toBeVisible()
  const width = () => selected.evaluate((el) => el.getBoundingClientRect().width)
  const wordWidth = await width()
  expect(wordWidth).toBeGreaterThan(30)
  expect(wordWidth).toBeLessThan(45)
  await question.focus()
  await expect(marks).toHaveText(['total', 'total'])
  await expectOffscreenMarker(page.locator('.minimap'))
  await question.pressSequentially('vw')
  await expect(question).toHaveValue('vw')
  await page.locator('.monaco-editor .inputarea, .monaco-editor .native-edit-context').first().focus()
  await page.keyboard.press('Escape')
  await expect(attachment).toHaveText('app.mjs')
  await page.keyboard.press('v')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
  await expect.poll(width).toBe(wordWidth)
  await page.keyboard.press('ArrowDown')
  await expect(attachment).toContainText('app.mjs#L1-L2')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowRight')
  await question.focus()
  await expect.poll(width).toBeLessThan(wordWidth)
  await expect(marks).toHaveText(['total', 'total'])
  await expectOffscreenMarker(page.locator('.minimap'))
})

test('a selected identifier survives focus and hover changes across panels', async ({ page }) => {
  await page.getByTitle('app.mjs').click()
  const lines = page.locator('.view-line')
  const marks = page.locator('.identifier-match')
  await lines.first().getByText('total', { exact: true }).dblclick()
  await expect(page.locator('.attach')).toContainText('app.mjs#L1')
  await lines.nth(1).getByText('subtotal', { exact: true }).hover()
  await expect(marks).toHaveText(['subtotal'])
  const question = page.getByLabel('질문', { exact: true })
  // Move focus by keyboard while the pointer remains above another identifier.
  await question.focus()
  await expect(marks).toHaveText(['total', 'total'])
  await question.pressSequentially('hello')
  await expect(question).toHaveValue('hello')
  await expectOffscreenMarker(page.locator('.minimap'))
  await page.getByRole('button', { name: '질문 이력', exact: true }).click()
  await expect(marks).toHaveText(['total', 'total'])
  await page.locator('.file').getByText('main.rs', { exact: true }).click()
  await expect(page.locator('.viewer')).toHaveAttribute('data-mode-id', 'rust')
  await expect(marks).toHaveCount(0)
})

test('hover marks whole code identifiers in the source and minimap', async ({ page }, info) => {
  await page.getByTitle('app.mjs').click()
  const word = page.locator('.view-line').first().getByText('total', { exact: true })
  const minimap = page.locator('.minimap')
  const marks = page.locator('.identifier-match')
  await expect(minimap).toBeVisible()
  await word.hover()
  await expect(marks).toHaveText(['total', 'total'])
  await expectOffscreenMarker(minimap)
  await page.screenshot({ path: info.outputPath('occurrences.png') })
  await page
    .locator('.view-line')
    .nth(3)
    .hover({ position: { x: 38, y: 10 } })
  await expect(marks).toHaveCount(0)
  await page.getByRole('button', { name: '설정', exact: true }).click()
  await page.getByRole('switch', { name: '미니맵 표시' }).uncheck()
  await page.getByText('완료').click()
  await expect(minimap).toBeHidden()
  await word.hover()
  await expect(marks).toHaveCount(2)
})

test('registered language modes color real keywords', async ({ page }) => {
  for (const [name, language, keyword] of [
    ['main.rs', 'rust', 'fn'],
    ['test.py', 'python', 'def'],
    ['types.pyi', 'python', 'def'],
    ['App.java', 'java', 'public'],
    ['start', 'javascript', 'const'],
    ['entry.cjs', 'javascript', 'const'],
    ['app.mjs', 'javascript', 'const'],
    ['view.tsx', 'typescript', 'const'],
  ]) {
    await page.locator('.file').getByText(name, { exact: true }).click()
    await expect(page.locator('.viewer')).toHaveAttribute('data-mode-id', language)
    await expect(page.locator('.view-line').getByText(keyword, { exact: true }).first()).toHaveCSS(
      'color',
      'rgb(129, 81, 170)',
    )
  }
})
