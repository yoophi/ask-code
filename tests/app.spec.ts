import { startHost } from './host'
import { test, expect } from '@playwright/test'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

test('walkthrough, diagram, code selection, real Workbench with a local ACP fixture, Git', async ({
  page,
}, info) => {
  const temp = mkdtempSync(resolve(tmpdir(), 'ask-code-e2e-'))
  const catalog = resolve(temp, 'agents.json')
  writeFileSync(
    catalog,
    JSON.stringify([
      {
        id: 'codex',
        label: 'Local ACP',
        command: 'python3 "' + resolve('tests/agent.py') + '" --stream "' + temp + '"',
      },
    ]),
  )
  const host = await startHost(page, catalog)
  const { connection, workDir, prompts } = host
  try {
    await page.addInitScript(
      ({ connection, workDir }) => {
        const records = new Map<string, { id: string; askedAt: number }>()
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            transformCallback: () => 1,
            invoke: async (
              cmd: string,
              args: { path: string; turn: { id: string; askedAt: number }; id: string },
            ) => {
              switch (cmd) {
                case 'plugin:path|resolve_directory':
                  return workDir
                case 'receive':
                  return [
                    {
                      repo: workDir,
                      guide: {
                        title: '시작하기',
                        steps: [
                          {
                            title: '파일 읽기',
                            file: 'src/main.ts',
                            start: 1,
                            end: 1,
                            body: '여기서 파일을 읽습니다.\n\n```mermaid\nflowchart LR\nA[파일] --> B[코드]\n```',
                          },
                          { title: '결과', body: '결과 설명' },
                        ],
                      },
                    },
                  ]
                case 'save_turn':
                  records.set(args.turn.id, args.turn)
                  return
                case 'list_turns':
                  return Array.from(records.values()).sort((a, b) => b.askedAt - a.askedAt)
                case 'delete_turn':
                  records.delete(args.id)
                  return
                case 'entries':
                  return args.path
                    ? [{ name: 'main.ts', dir: false }]
                    : [
                        { name: 'src', dir: true },
                        { name: 'README.md', dir: false },
                      ]
                case 'source':
                  if (args.path === 'README.md')
                    return '# 프로젝트 소개\n\n| 입력 | 출력 |\n|---|---|\n| 이름 | 인사 |\n\n```mermaid\nflowchart LR\nA[입력] --> B[출력]\n```\n\n[소스 열기](./src/main.ts#L3)'
                  if (sessionStorage.getItem('missing')) throw Error('파일 없음')
                  if (sessionStorage.getItem('changed') && args.path === 'src/main.ts')
                    return '// changed\nconst greeting = "hi"\nconsole.log(greeting)\nfunction hello() {return greeting.toUpperCase()}\nhello()'
                  return 'const greeting = "hello"\nconsole.log(greeting)\nfunction hello() {return greeting}\nhello()'
                case 'commits':
                  return [{ hash: 'abc1234', subject: '최초 커밋', date: '2026-01-01', author: 'test' }]
                case 'patch':
                  return '+initial'
                case 'agent_connection':
                  return connection
              }
            },
          },
        })
      },
      { connection, workDir },
    )
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('/')
    await expect(page.locator('.attach')).toContainText('src/main.ts#L1')
    await expect(page.locator('.preview img')).toBeVisible()
    await page.locator('.preview').click()
    await expect(page.locator('.paper img')).toBeVisible()
    await page.getByText('전체 구조도 보기').click()
    await expect(page.locator('.topics button')).toHaveCount(2)
    await page.getByText('노드 캔버스').click()
    await expect(page.locator('.node-map rect')).toHaveCount(2)
    await page.screenshot({ path: info.outputPath('canvas.png') })
    await page.locator('.node-map rect').first().click()
    await expect(page.locator('.preview img')).toBeVisible()
    await expect(page.locator('.attach')).toContainText('#L1')
    await expect(page.locator('.view-line').first().locator('span span').nth(1)).toBeVisible()
    await page.screenshot({ path: info.outputPath('guide.png') })
    await page.getByText('사용처 찾기').click()
    await expect(page.getByTitle('질문 보내기')).toBeEnabled()
    await page.getByTitle('질문 보내기').click()
    await expect(page.locator('.answer')).toContainText('응답 1')
    const chart = page.locator('.answer .preview img')
    await expect(page.getByLabel('ACP 모델', { exact: true })).toBeDisabled()
    // A valid graph prefix must not render during a pause before the closing fence.
    await page.waitForTimeout(600)
    await expect(chart).toHaveCount(0)
    await expect(page.locator('.answer .fallback')).toHaveCount(0)
    await expect(page.locator('.answer .diagram-pending')).toBeVisible()
    writeFileSync(resolve(temp, '3'), '')
    await expect(chart).toBeVisible()
    await expect
      .poll(async () => decodeURIComponent((await chart.getAttribute('src')) ?? ''))
      .toContain('flowchart-C-')
    const original = await chart.elementHandle()
    writeFileSync(resolve(temp, '4'), '')
    await expect(page.locator('.answer')).toContainText('후속 설명')
    expect(await original!.evaluate((node) => node.isConnected)).toBe(true)
    expect(prompts[0]).toContain('src/main.ts#L1')
    expect(prompts[0]).toContain('const greeting')
    expect(prompts[0]).not.toContain('console.log')
    await page.locator('.answer .ref').first().click()
    await expect(page.locator('.attach')).toContainText('#L2')
    await page.getByLabel('질문', { exact: true }).fill('더 설명해 주세요')
    await page.getByTitle('질문 보내기').click()
    await expect(page.locator('.answer').last()).toContainText('응답 2')
    const inline = page.getByRole('textbox', { name: '코드 댓글' })
    await expect(inline).toHaveCount(0)
    const gutter = page.locator('.monaco-editor .line-numbers').filter({ hasText: /^2$/ })
    await gutter.click()
    await expect(inline).toBeFocused({ timeout: 3000 })
    await expect(page.locator('.comment-header')).toContainText('src/main.ts#L2')
    await page.getByTitle('대화 패널 접기').click()
    await expect(page.locator('.chat')).toBeHidden()
    await inline.fill('이 줄은 언제 실행되나요?')
    await inline.press('Shift+Enter')
    await expect(inline).toHaveValue('이 줄은 언제 실행되나요?\n')
    await page.screenshot({ path: info.outputPath('comment.png') })
    await inline.press('Enter')
    await expect(inline).toHaveCount(0)
    await expect(page.locator('.chat')).toBeVisible()
    await expect(page.locator('.answer').last()).toContainText('응답 3')
    expect(prompts[2]).toContain('src/main.ts#L2')
    expect(prompts[2]).toContain('"excerpt":"console.log(greeting)"')
    expect(prompts[2]).not.toContain('const greeting')
    await expect(page.locator('.user').last()).toContainText('이 줄은 언제 실행되나요?')

    const line = await page.locator('.view-line').first().boundingBox()
    if (!line) throw Error('first line missing')
    await page.mouse.move(line.x + 1, line.y + 10)
    await page.mouse.down()
    await page.mouse.move(line.x + 40, line.y + 10, { steps: 6 })
    await page.mouse.up()
    await expect(inline).toBeFocused({ timeout: 3000 })
    await expect(page.locator('.comment-header')).toContainText('src/main.ts#L1')
    await inline.fill('이 키워드의 의미는?')
    await page.getByTitle('댓글 보내기').click()
    await expect(page.locator('.answer').last()).toContainText('응답 4')
    expect(prompts[3]).toContain('"excerpt":"const"')
    expect(prompts[3]).toContain('src/main.ts#L1')
    const attachment = page.locator('.user .sent-code').last()
    await expect(attachment.locator('summary')).toHaveText('src/main.ts#L1')
    await attachment.locator('summary').click()
    await expect(attachment.locator('pre')).toHaveText('const')
    await gutter.click()
    await inline.fill('입력 중')
    await inline.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await expect(inline).toHaveValue('입력 중')
    await inline.press('Escape')
    await expect(inline).toHaveCount(0)
    await page.getByTitle('README.md').click()
    const preview = page.getByLabel('Markdown 프리뷰', { exact: true })
    await expect(preview.getByRole('heading')).toHaveText('프로젝트 소개')
    await expect(preview.getByRole('table')).toBeVisible()
    await expect(preview.locator('.preview img')).toBeVisible()
    await page.getByTitle('대화 패널 접기').click()
    await page.getByTitle('현재 파일 질문 이력').click()
    await expect(page.locator('.archive')).toBeVisible()
    await expect(page.locator('.archive')).toContainText('저장된 질문이 없습니다')
    await page.screenshot({ path: info.outputPath('markdown.png') })
    await page.getByTitle('Markdown 원문 보기').click()
    await expect(page.locator('.view-line').first()).toContainText('프로젝트')
    await page.getByTitle('Markdown 프리뷰 보기').click()
    await preview.getByText('소스 열기').click()
    await expect(page.locator('.archive-list button')).toHaveCount(4)
    await page.locator('.monaco-editor .line-numbers').filter({ hasText: /^3$/ }).click()
    await page.locator('.inline-comment').getByText('위키 만들기').click()
    await expect(page.locator('.answer').last()).toContainText('호출부와 사용처')
    expect(prompts[4]).toContain('코드 위키')
    expect(prompts[4]).toContain('src/main.ts#L3')
    expect(prompts[4]).toContain('function hello()')
    await page.getByRole('button', { name: '코드 위키', exact: true }).click()
    await expect(page.locator('.archive-list button')).toHaveCount(1)
    await page.locator('.archive-list button').click()
    await expect(page.locator('.saved-answer img')).toBeVisible()
    await page.locator('.saved-answer .markdown .ref').last().click()
    await expect(page.locator('.attach')).toContainText('#L4')
    await page.screenshot({ path: info.outputPath('wiki.png') })
    // Stored wikis must be refreshable even without the original chat session.
    await page.getByTitle('새 대화').click()
    await page.getByRole('button', { name: '코드 위키', exact: true }).click()
    await page.locator('.archive-list button').click()
    const refresh = page.getByTitle('최신 코드로 위키 갱신')
    const article = page.locator('.saved-answer')
    await page.evaluate(() => sessionStorage.setItem('changed', '1'))
    await refresh.click()
    await expect(refresh).toBeDisabled()
    await expect(page.getByTitle('기록 삭제')).toBeDisabled()
    await expect(page.locator('.answer').last()).toContainText('대문자 인사말')
    await expect(article).not.toContainText('대문자')
    await expect(article).toContainText('인사말을 읽고 반환합니다')
    expect(prompts[5]).toContain('위키를 갱신')
    expect(prompts[5]).toContain('greeting.toUpperCase()')
    expect(prompts[5]).toContain('src/main.ts#L3')
    expect(prompts[5]).not.toContain('walkthrough')
    writeFileSync(resolve(temp, 'refresh'), '')
    await expect(article).toContainText('대문자로 변환합니다')
    await expect(article.locator('img')).toBeVisible()
    await expect(article.locator('.wiki-date')).toContainText('갱신')
    await expect(article.locator('> .ref')).toHaveText('src/main.ts#L4')
    await article.locator('.markdown .ref').last().click()
    await expect(page.locator('.attach')).toContainText('#L5')
    await page.screenshot({ path: info.outputPath('wiki-refreshed.png') })
    // A refusal and a missing source must both leave the last good wiki intact.
    await refresh.click()
    const failure = page.getByRole('alert').filter({ hasText: '기존 문서를 유지했습니다' })
    await expect(failure).toContainText('정의 위치')
    await failure.click()
    await page.evaluate(() => sessionStorage.setItem('missing', '1'))
    await refresh.click()
    await expect(failure).toContainText('파일 없음')
    await failure.click()
    await page.evaluate(() => sessionStorage.removeItem('missing'))
    await page.getByRole('button', { name: '목록', exact: true }).click()
    await expect(page.locator('.archive-list button')).toHaveCount(1)
    await page.locator('.archive-list button').click()
    await expect(article).toContainText('대문자로 변환합니다')
    await page.getByTitle('현재 파일 질문 이력').click()
    await expect(page.locator('.archive-list button')).toHaveCount(5)
    await page.getByLabel('이력 검색').fill('후속 설명')
    await expect(page.locator('.archive-list button')).toHaveCount(1)
    await page.locator('.archive-list button').click()
    await expect(page.locator('.saved-answer .preview img')).toBeVisible()
    await page.getByTitle('기록 삭제').click()
    await page.getByRole('button', { name: '취소', exact: true }).click()
    await page.getByTitle('기록 삭제').click()
    await page.getByText('영구 삭제', { exact: true }).click()
    await expect(page.locator('.archive-list button')).toHaveCount(0)
    await page.getByLabel('이력 검색').fill('')
    await expect(page.locator('.archive-list button')).toHaveCount(4)
    await page.screenshot({ path: info.outputPath('history.png') })
    await page.getByText('Git 이력').click()
    await page.getByText('최초 커밋').click()
    await expect(page.locator('.attach')).toContainText('git show')
    // An adapter without read-only support must receive no prompt.
    writeFileSync(
      catalog,
      JSON.stringify([
        {
          id: 'codex',
          label: 'No modes',
          command: 'python3 "' + resolve('tests/agent.py') + '" --no-modes',
        },
      ]),
    )
    await page.getByTitle('새 대화').click()
    await page.locator('.monaco-editor .line-numbers').filter({ hasText: /^1$/ }).click()
    await inline.fill('권한 확인')
    await page.getByTitle('댓글 보내기').click()
    await expect(page.getByRole('status')).toContainText('읽기 전용 모드를 확인할 수 없어')
    await expect(page.getByLabel('질문', { exact: true })).toHaveValue('권한 확인')
    expect(prompts).toHaveLength(7)
    await page.getByRole('button', { name: '질문 이력', exact: true }).click()
    await expect(page.locator('.archive-list button')).toHaveCount(4)
    await expect(page.locator('.archive-list')).not.toContainText('권한 확인')
    expect(errors).toEqual([])
  } finally {
    host.stop()
    rmSync(temp, { recursive: true, force: true })
  }
})
