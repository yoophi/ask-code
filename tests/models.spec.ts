import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { startHost } from './host'

test('ACP models apply before sending and switching preserves the transcript without replaying history', async ({
  page,
}, info) => {
  const temp = mkdtempSync(resolve(tmpdir(), 'ask-code-models-'))
  const catalog = resolve(temp, 'agents.json')
  writeFileSync(
    catalog,
    JSON.stringify([
      {
        id: 'codex',
        label: 'Local ACP',
        command: 'python3 "' + resolve('tests/agent.py') + '" --models',
        models: [
          { id: 'alpha', label: 'Alpha Model' },
          { id: 'beta', label: 'Beta Model' },
          { id: 'missing', label: 'Unavailable' },
        ],
      },
    ]),
  )
  const host = await startHost(page, catalog)
  const { connection, prompts } = host
  try {
    await page.addInitScript(
      ({ connection, workDir }) => {
        const records = new Map()
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            invoke: async (cmd: string, args: { turn: { id: string } }) => {
              switch (cmd) {
                case 'receive':
                  return [{ repo: workDir, guide: null }]
                case 'entries':
                  return []
                case 'cached_codex_models':
                  return [{ id: 'cached', label: 'Cached Model' }]
                case 'agent_connection':
                  return connection
                case 'plugin:path|resolve_directory':
                  return workDir
                case 'save_turn':
                  records.set(args.turn.id, args.turn)
                  return
                case 'list_turns':
                  return [...records.values()]
              }
            },
          },
        })
      },
      { connection, workDir: host.workDir },
    )
    await page.goto('/')
    const model = page.getByLabel('ACP 모델', { exact: true })
    const draft = page.getByLabel('질문', { exact: true })
    const submit = page.getByTitle('질문 보내기')
    const last = page.locator('.answer').last()
    await expect(model).toHaveValue('')
    await model.selectOption({ label: 'Alpha Model' })
    await page.reload()
    await expect(model).toHaveValue('alpha')
    await draft.fill('첫 질문')
    await submit.click()
    await expect(last).toContainText('모델 alpha / 1 / 신규')
    await draft.fill('같은 모델')
    await submit.click()
    await expect(last).toContainText('모델 alpha / 2 / 신규')
    await draft.fill('이어지는 질문')
    await model.selectOption('beta')
    await expect(draft).toHaveValue('이어지는 질문')
    await submit.click()
    await expect(last).toContainText('모델 beta / 1 / 재개')
    await expect(page.locator('.answer')).toHaveCount(3)
    await expect(page.locator('.thread')).not.toContainText('과거 기록')
    await page.screenshot({ path: info.outputPath('model.png') })
    await page.getByRole('button', { name: '질문 이력', exact: true }).click()
    await expect(page.locator('.archive-list button')).toHaveCount(3)
    await page.locator('.archive-list button').last().click()
    await expect(page.locator('.saved-answer')).toContainText('모델 beta / 1 / 재개')
    await page.getByTitle('에이전트 대화').click()
    await model.selectOption('missing')
    await draft.fill('잘못된 모델로 보내지 않기')
    await submit.click()
    await expect(page.getByRole('status')).toContainText('모델을 적용하지 못해')
    await expect(draft).toHaveValue('잘못된 모델로 보내지 않기')
    expect(prompts).toHaveLength(3)
    await model.selectOption({ label: '모델 ID 직접 입력…' })
    await page.getByLabel('Codex 모델 ID').fill('custom-id')
    await page.getByRole('button', { name: '선택', exact: true }).click()
    await expect(model).toHaveValue('custom-id')
    await draft.fill('직접 입력')
    await submit.click()
    await expect(last).toContainText('모델 custom-id / 1')
    await model.selectOption('')
    await draft.fill('기본값')
    await submit.click()
    await expect(last).toContainText('모델 default / 1 / 신규')
    await expect(page.locator('.answer')).toHaveCount(5)
    expect(prompts).toHaveLength(5)
    await expect(page.getByText('여기부터 이전 맥락 없이 새 대화를 시작했습니다.').last()).toBeVisible()
    // A standard adapter may run successfully even when Workbench model discovery fails.
    writeFileSync(
      catalog,
      JSON.stringify([
        {
          id: 'codex',
          label: 'Local ACP',
          command: 'python3 "' + resolve('tests/agent.py') + '" --codex-acp',
        },
      ]),
    )
    await page.getByTitle('새 대화').click()
    await expect(model.locator('option[value="cached"]')).toHaveText('Cached Model')
    await expect(model).toHaveValue('')
  } finally {
    host.stop()
    rmSync(temp, { recursive: true, force: true })
  }
})
