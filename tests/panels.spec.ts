import { test, expect, type Locator } from '@playwright/test'

test('resize and collapse both panels without losing work', async ({ page }, info) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (cmd: string) => {
          switch (cmd) {
            case 'receive':
              return [{ repo: '/work', guide: null }]
            case 'entries':
              return [{ name: 'app.ts', dir: false }]
            case 'source':
              return 'const answer = 42'
            case 'commits':
              return [{ hash: 'abc1234', subject: '최초 커밋', date: '2026-01-01', author: 'test' }]
            case 'list_turns':
              return []
            case 'agent_connection':
              throw Error('offline')
          }
        },
      },
    })
  })
  await page.goto('/')
  await page.getByTitle('app.ts').click()
  await expect(page.locator('.view-line').first()).toBeVisible()
  const left = page.getByRole('separator', { name: '탐색기 너비 조절' })
  const right = page.getByRole('separator', { name: '대화 패널 너비 조절' })
  const explorer = page.locator('.explorer')
  const chat = page.locator('.chat')
  const reader = page.locator('.reader')
  const input = page.getByLabel('질문', { exact: true })
  const width = async (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().width)
  async function drag(handle: Locator, dx: number) {
    const box = await handle.boundingBox()
    if (!box) throw Error('missing separator')
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 5 })
    await page.mouse.up()
  }
  const initialLeft = await width(explorer),
    initialRight = await width(chat)
  await drag(left, 60)
  await expect.poll(() => width(explorer)).toBe(initialLeft + 60)
  await drag(right, -90)
  await expect.poll(() => width(chat)).toBe(initialRight + 90)
  await right.press('ArrowRight')
  await expect.poll(() => width(chat)).toBe(initialRight + 80)
  await page.getByText('Git 이력').click()
  await input.fill('아직 보내지 않은 질문')
  await page.getByTitle('탐색기 접기').click()
  await page.getByTitle('대화 패널 접기').click()
  await expect(page.getByRole('separator')).toHaveCount(0)
  await expect(chat).toBeHidden()
  await expect(explorer).toBeHidden()
  await expect(reader).toHaveCSS('width', '1400px')
  await expect(page.locator('.monaco-editor')).toHaveCSS('width', '1400px')
  await page.getByTitle('탐색기 펼치기').click()
  await expect(page.getByText('최초 커밋')).toBeVisible()
  await page.getByTitle('대화 패널 펼치기').click()
  await expect(input).toHaveValue('아직 보내지 않은 질문')
  expect(await width(explorer)).toBe(initialLeft + 60)
  expect(await width(chat)).toBe(initialRight + 80)
  await page.setViewportSize({ width: 990, height: 640 })
  await expect.poll(() => width(reader)).toBeGreaterThanOrEqual(400)
  await expect(page.locator('.monaco-editor')).toHaveCSS('width', '400px')
  await expect(page.locator('.view-line')).toHaveCount(1)
  for (const bar of await page.locator('.bar').all()) {
    expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.screenshot({ path: info.outputPath('compact.png') })
  await page.setViewportSize({ width: 1400, height: 840 })
  await expect.poll(() => width(chat)).toBe(initialRight + 80)
  await page.reload()
  await expect(explorer).toBeVisible()
  expect(await width(explorer)).toBe(initialLeft + 60)
  expect(await width(chat)).toBe(initialRight + 80)
  await drag(left, 900)
  await expect(reader).toHaveCSS('width', '400px')
  await left.press('Home')
  await expect(explorer).toHaveCSS('width', '186px')
  await drag(right, 800)
  await expect(chat).toHaveCSS('width', '320px')
})
