import { test, expect } from 'vitest'
import { context, prompt, readPrompt, reference, mindDocument, boardDocument, fromAnswer } from './model'
test('select only the requested excerpt, keep its location and question', () => {
  const code = context(
    { content: 'before\nsafe\nafter', path: 'src/main.ts' },
    { start: 2, end: 2, text: 'safe' },
  )
  const q = prompt('무슨 뜻인가요?', code)
  expect(q).toContain('src/main.ts#L2')
  expect(q).not.toContain('before')
  expect(q).toContain('safe')
  expect(q.endsWith('무슨 뜻인가요?')).toBe(true)
})
test('keep the revision and bound the excerpt', () => {
  const code = context({ content: 'a'.repeat(17000), path: 'subject', hash: 'abc' }, null)
  expect(code?.label).toBe('git show abc')
  expect(code?.excerpt.length).toBe(16000)
  expect(code?.truncated).toBe(true)
})
test('only relative source links', () => {
  expect(reference('src/a.ts#L1-L5')).toEqual({ path: 'src/a.ts', start: 1, end: 5 })
  for (const path of ['../foo#L1', '/foo#L1', 'https://other/#L1', 'a#L0', 'foo#L10-L1'])
    expect(reference(path)).toBeUndefined()
})
test('turn linked sections into fluffy-mind topics and fluffy-canvas notes', () => {
  const g = fromAnswer('## 시작\n[코드](src/entry.ts#L2)\n## 끝\n내용')
  const mind = mindDocument(g)
  expect(mind.nodes[1]).toMatchObject({
    parentId: 'root',
    title: '시작',
    note: expect.stringContaining('src/entry.ts#L2'),
  })
  const canvas = boardDocument(g)
  expect(canvas.edges[0]).toMatchObject({ from: canvas.notes[0].id, to: canvas.notes[1].id })
})

test('show the originally attached lines and preserve multiline questions', () => {
  const code = context({ path: 'a.ts', content: 'ignored' }, { start: 3, end: 4, text: 'x\ny' })
  const question = '해석해 주세요\n\n질문\n예제도 보여주세요'
  expect(readPrompt(prompt(question, code))).toEqual({
    question,
    label: 'a.ts#L3-L4',
    excerpt: 'x\ny',
    truncated: false,
  })
  expect(readPrompt(prompt(question, undefined))).toEqual({ question })
  expect(readPrompt('이전 질문')).toEqual({ question: '이전 질문' })
})

import { documentLink, isMarkdown, wikiTitle, wikiDefinition, wikiRefreshPrompt } from './model'
test('resolve repository-local links relative to the Markdown document', () => {
  expect(isMarkdown('docs/Readme.MD')).toBe(true)
  expect(isMarkdown('docs/file.markdown')).toBe(true)
  expect(isMarkdown('README.md.ts')).toBe(false)
  expect(documentLink('docs/intro.md', '../src/a.ts#L5-L9')).toEqual({
    path: 'src/a.ts',
    start: 5,
    end: 9,
  })
  expect(documentLink('docs/intro.md', './about%20us.md')).toEqual({ path: 'docs/about us.md' })
  for (const href of ['../../escape', 'https://example.org', '../Private/secret', '%ZZ', '/abs']) {
    expect(documentLink('docs/intro.md', href)).toBeUndefined()
  }
})
test('use a short symbol name as the wiki title without copying the selected code', () => {
  const title = (text: string) => wikiTitle({ text, start: 1, end: 1 })
  expect(title('export class Client {')).toBe('Client')
  expect(title('async function hello() { return 1 }')).toBe('hello')
  expect(title('단어')).toBe('단어')
  expect(title('return someValue;')).toBe('코드 위키')
})

test('refresh uses the current source and treats stale lines as a hint only', () => {
  const doc = { path: 'lib.ts', start: 27, end: 30, content: 'export function run() {}' }
  const sent = readPrompt(wikiRefreshPrompt(doc, 'run'))
  expect(sent.label).toBe('lib.ts')
  expect(sent.excerpt).toBe(doc.content)
  expect(sent.question).toContain('lib.ts#L27-L30')
  expect(sent.question).toContain('run')
  expect(wikiDefinition('[정의](lib.ts#L1-L2)', doc.path, 2)).toEqual({
    path: doc.path,
    start: 1,
    end: 2,
  })
  for (const answer of [
    '답변 중단',
    '[정의](lib.ts#L3)',
    '[다른 파일](other.ts#L1) [사용](lib.ts#L1)',
  ]) {
    expect(wikiDefinition(answer, doc.path, 2)).toBeUndefined()
  }
})
