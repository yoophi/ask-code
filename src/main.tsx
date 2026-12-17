import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  BookOpenText,
  ChevronRight,
  ChevronLeft,
  CodeXml,
  FileCode2,
  Eye,
  History as HistoryIcon,
  FolderOpen,
  GitFork,
  LockKeyhole,
  MessagesSquare,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Square,
  Waypoints,
  X,
} from 'lucide-react'
import { History, useHistory, type Panel } from './History'
import { bindPreviewKeys } from './vim'
import { SettingsButton, readSettings, type ViewerSettings } from './Settings'
import { PanelLayout } from './PanelLayout'
import { Explorer } from './Explorer'
import { Diagram, GuideMap, RichText, type Actions } from './Visual'
import {
  context,
  fromAnswer,
  locationOf,
  isMarkdown,
  wikiTemplate,
  wikiTitle,
  presets,
  prompt,
  readPrompt,
  type Presentation,
  type Document,
  type Selection,
  type Reference,
  type Guide,
  type Step,
} from './model'
import { submitOnEnter } from './submitOnEnter'
import { useChat } from './useChat'
import { ModelPicker } from './ModelPicker'
import './style.css'

const Viewer = lazy(() => import('./Viewer'))
const icons = [GitFork, Network, BookOpenText]
const basename = (name: string) => name.split('/').at(-1) || name

function App() {
  const [settings, change] = useState(readSettings)
  const [current, receive] = useState<Presentation>()
  const [issue, fail] = useState('')
  async function choose() {
    fail('')
    try {
      if (!isTauri()) throw Error('로컬 파일을 열려면 데스크톱 앱을 실행하세요.')
      const repo = await invoke<string | null>('choose_folder')
      if (repo) receive({ repo, guide: null })
    } catch (e) {
      fail(String(e))
    }
  }
  useEffect(() => {
    if (!isTauri()) return
    async function drain() {
      try {
        const messages = await invoke<Presentation[]>('receive')
        for (const item of messages) receive(item)
      } catch (e) {
        fail(String(e))
      }
    }
    const off = listen('inbox-ready', drain)
    void off.then(drain).catch((e) => fail(String(e)))
    const shortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'o' && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        void choose()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => {
      void off.then((fn) => fn())
      window.removeEventListener('keydown', shortcut)
    }
  }, [])
  return (
    <>
      <header>
        <div className="brand">
          <span>
            <CodeXml />
          </span>
          Ask Code
        </div>
        {current && (
          <>
            <span className="slash">/</span>
            <strong title={current.repo} className="clip">
              {basename(current.repo)}
            </strong>
          </>
        )}
        <span className="push readonly">
          <LockKeyhole />
          읽기 전용
        </span>
        <SettingsButton settings={settings} change={change} />
        <button className="open" onClick={choose}>
          <FolderOpen />
          {current ? '폴더 변경' : '폴더 열기'}
          <kbd>⌘ O</kbd>
        </button>
      </header>
      {issue && (
        <button role="alert" className="alert" onClick={() => fail('')}>
          {issue} ×
        </button>
      )}
      {current ? (
        <Workspace settings={settings} key={current.repo} presentation={current} />
      ) : (
        <main className="landing">
          <section>
            <div className="logo">
              <CodeXml />
            </div>
            <h1>코드에서 답을 찾아보세요</h1>
            <p>
              로컬 폴더를 열면 코드와 Git 이력을 읽고,
              <br />
              궁금한 부분을 선택해 에이전트에게 질문할 수 있어요.
            </p>
            <button className="primary" onClick={choose}>
              <FolderOpen />
              폴더 열기<kbd>⌘ O</kbd>
            </button>
            <div className="examples">
              {presets.map((p, i) => {
                const Icon = icons[i]
                return (
                  <div key={p.title}>
                    <Icon />
                    <b>{p.title}</b>
                    <small>{p.detail}</small>
                  </div>
                )
              })}
            </div>
          </section>
        </main>
      )}
    </>
  )
}
function Workspace({
  presentation,
  settings,
}: {
  presentation: Presentation
  settings: ViewerSettings
}) {
  const { repo } = presentation
  const [doc, load] = useState<Document | null>(null)
  const [selection, select] = useState<Selection | null>(null)
  const [error, fail] = useState('')
  const [loading, wait] = useState(false)
  const [leftOpen, setLeftOpen] = useState(true)
  const [rightOpen, setRightOpen] = useState(true)
  const [guide, show] = useState<Guide | null>(null)
  const [index, step] = useState(0)
  const [map, setMap] = useState<Guide | null>(null)
  const [mode, view] = useState<'code' | 'diagram' | 'map'>('code')
  const [diagram, draw] = useState('')
  const [preview, setPreview] = useState(false)
  const [panel, setPanel] = useState<Panel>('chat')
  function switchPanel(next: Panel) {
    setPanel(next)
    setRightOpen(true)
  }
  const markdown = doc && !doc.hash && isMarkdown(doc.path)
  const request = useRef(0)
  async function open(ref: Reference, hash?: string) {
    const id = ++request.current
    view('code')
    wait(true)
    load(null)
    fail('')
    select(null)
    try {
      const content = await invoke<string>(
        hash ? 'patch' : 'source',
        hash ? { repo, hash } : { repo, path: ref.path },
      )
      if (id !== request.current) return
      if (ref.end && ref.end > content.split('\n').length) throw Error('이 파일에 해당 줄이 없습니다.')
      setPreview(!hash && !ref.start && isMarkdown(ref.path))
      load({ ...ref, content, hash })
    } catch (e) {
      if (id === request.current) fail(String(e))
    } finally {
      if (id === request.current) wait(false)
    }
  }
  const actions: Actions = {
    jump: open,
    expand: (src) => {
      draw(src)
      view('diagram')
    },
  }
  function topic(g: Guide, i: number) {
    show(g)
    step(i)
    setMap(g)
    const s = g.steps[i]
    if (s.file) void open({ path: s.file, start: s.start ?? undefined, end: s.end ?? undefined })
    else {
      ++request.current
      load(null)
      wait(false)
      fail('')
      select(null)
      view('map')
    }
  }
  useEffect(() => {
    const g = presentation.guide
    if (g) {
      switchPanel('chat')
      topic(g, 0)
    } else {
      show(null)
      setMap(null)
      view('code')
    }
  }, [presentation])
  const current = guide?.steps[index]
  const questions = useQuestions(repo, doc, current, () => switchPanel('chat'))
  function wiki(selection: Selection) {
    const title = wikiTitle(selection)
    return !!title && questions.send(wikiTemplate, selection, false, title)
  }
  return (
    <PanelLayout leftOpen={leftOpen} rightOpen={rightOpen}>
      <Explorer
        hidden={!leftOpen}
        repo={repo}
        active={doc?.hash ?? doc?.path}
        file={(path) => open({ path })}
        commit={(c) => open({ path: c.hash.slice(0, 8) + ' · ' + c.subject }, c.hash)}
      />
      <section className="reader">
        <div className="bar">
          <button
            className="icon panel-toggle"
            title={leftOpen ? '탐색기 접기' : '탐색기 펼치기'}
            aria-controls="explorer"
            aria-expanded={leftOpen}
            onClick={() => setLeftOpen(!leftOpen)}
          >
            {leftOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
          </button>
          <button
            className="tab path"
            aria-pressed={mode === 'code'}
            onClick={() => view('code')}
            title={doc?.path}
          >
            <FileCode2 />
            <span className="clip">{doc?.path || '코드'}</span>
          </button>
          {markdown && mode === 'code' && (
            <button
              className="tab"
              title={preview ? 'Markdown 원문 보기' : 'Markdown 프리뷰 보기'}
              onClick={() => {
                select(null)
                setPreview(!preview)
              }}
            >
              {preview ? <CodeXml /> : <Eye />}
              {preview ? '원문' : '프리뷰'}
            </button>
          )}
          <button
            className="icon push"
            title={doc?.hash ? '현재 커밋 질문 이력' : doc ? '현재 파일 질문 이력' : '저장소 질문 이력'}
            onClick={() => switchPanel(doc ? 'file' : 'history')}
          >
            <HistoryIcon />
          </button>
          {map && (
            <button className="tab" aria-pressed={mode === 'map'} onClick={() => view('map')}>
              <Waypoints />
              구조도
            </button>
          )}
          {diagram && (
            <button className="tab" aria-pressed={mode === 'diagram'} onClick={() => view('diagram')}>
              <Network />
              그림
            </button>
          )}
          <button
            className="icon panel-toggle"
            title={rightOpen ? '대화 패널 접기' : '대화 패널 펼치기'}
            aria-controls="chat"
            aria-expanded={rightOpen}
            onClick={() => setRightOpen(!rightOpen)}
          >
            {rightOpen ? <PanelRightClose /> : <PanelRightOpen />}
          </button>
        </div>
        <div className="page" hidden={mode !== 'code'}>
          {doc && markdown && preview ? (
            <article
              className="document"
              tabIndex={0}
              ref={settings.vim ? bindPreviewKeys : undefined}
              key={doc.path}
              aria-label="Markdown 프리뷰"
            >
              <RichText text={doc.content} {...actions} file={doc.path} />
            </article>
          ) : doc ? (
            <Suspense fallback={<p className="hint">코드 읽는 중…</p>}>
              <Viewer
                settings={settings}
                doc={doc}
                onSelect={select}
                locked={questions.locked}
                send={questions.send}
                wiki={wiki}
              />
            </Suspense>
          ) : (
            <div className="blank">
              <FileCode2 />
              <h3>{loading ? '불러오는 중…' : error || '읽을 파일을 선택하세요'}</h3>
              {!loading && !error && <p>파일을 열기 전에도 저장소 전체에 대해 질문할 수 있어요.</p>}
            </div>
          )}
        </div>
        {mode === 'diagram' && <Diagram source={diagram} large />}
        {mode === 'map' && map && (
          <GuideMap guide={map} index={guide === map ? index : 0} select={(i) => topic(map, i)} />
        )}
      </section>
      <section id="chat" className="chat" hidden={!rightOpen}>
        <div className="bar">
          <button
            className="tab"
            title="에이전트 대화"
            aria-pressed={panel === 'chat'}
            onClick={() => switchPanel('chat')}
          >
            <MessagesSquare />
            대화
          </button>
          <button
            className="tab"
            aria-pressed={panel === 'history' || panel === 'file'}
            onClick={() => switchPanel('history')}
          >
            <HistoryIcon />
            질문 이력
          </button>
          <button className="tab" aria-pressed={panel === 'wiki'} onClick={() => switchPanel('wiki')}>
            <BookOpen />
            코드 위키
          </button>
          <button
            className="icon push"
            title="새 대화"
            disabled={questions.chat.busy || !!questions.history.refreshing}
            onClick={() => {
              switchPanel('chat')
              questions.chat.reset()
            }}
          >
            <Plus />
          </button>
        </div>
        {questions.history.error && (
          <button className="notice" role="alert" onClick={questions.history.clearError}>
            {questions.history.error} ×
          </button>
        )}
        {panel !== 'chat' && (
          <History
            key={panel}
            panel={panel}
            switchPanel={switchPanel}
            repo={repo}
            doc={doc}
            history={questions.history}
            locked={questions.locked}
            openSource={open}
            {...actions}
          />
        )}
        <div className="conversation" hidden={panel !== 'chat'}>
          <Chat
            visible={rightOpen && panel === 'chat'}
            wiki={wiki}
            questions={questions}
            repo={repo}
            doc={doc}
            selection={selection}
            current={current}
            {...actions}
            mapAnswer={(g) => {
              setMap(g)
              view('map')
            }}
          >
            {guide && current && (
              <article className="walkthrough" key={index}>
                <div className="eyebrow">
                  <BookOpen />
                  {guide.title}
                  <button className="icon push" title="설명 닫기" onClick={() => show(null)}>
                    <X />
                  </button>
                </div>
                <div className="step">
                  <h3>{current.title}</h3>
                  <div className="pager">
                    <button
                      aria-label="이전 단계"
                      disabled={!index}
                      onClick={() => topic(guide, index - 1)}
                    >
                      <ChevronLeft />
                    </button>
                    {index + 1} / {guide.steps.length}
                    <button
                      aria-label="다음 단계"
                      disabled={index === guide.steps.length - 1}
                      onClick={() => topic(guide, index + 1)}
                    >
                      <ChevronRight />
                    </button>
                  </div>
                </div>
                {current.file && (
                  <button className="ref clip" onClick={() => topic(guide, index)}>
                    {locationOf(current)}
                  </button>
                )}
                <RichText text={current.body} {...actions} />
                <button
                  className="link"
                  onClick={() => {
                    setMap(guide)
                    view('map')
                  }}
                >
                  <Waypoints />
                  전체 구조도 보기
                </button>
              </article>
            )}
          </Chat>
        </div>
      </section>
    </PanelLayout>
  )
}

function useQuestions(
  repo: string,
  doc: Document | null,
  current: Step | undefined,
  showChat: () => void,
) {
  const chat = useChat(repo)
  const history = useHistory(repo, chat)
  const lastQuestion = useRef('')
  const follow = useRef(true)
  const locked =
    !!history.refreshing ||
    !chat.connected ||
    chat.busy ||
    !!chat.problem ||
    chat.session?.status === 'lost'
  function send(question: string, selection: Selection | null, detached = false, wiki?: string) {
    if (locked || !question.trim()) return false
    follow.current = true
    showChat()
    history.track(question.trim(), detached ? null : doc, selection, wiki)
    lastQuestion.current = question
    void chat.ask(
      prompt(
        question.trim(),
        detached ? undefined : context(doc, selection),
        detached || wiki ? undefined : current,
      ),
    )
    return true
  }
  return { chat, history, locked, follow, lastQuestion, send }
}

const QuestionMessage = memo(function QuestionMessage({ sent }: { sent: string }) {
  const { question, label, excerpt, truncated } = readPrompt(sent)
  return (
    <div className="user">
      {label && (
        <details className="sent-code">
          <summary title={label}>{label}</summary>
          <pre>{excerpt}</pre>
          {truncated && <small>앞 16,000자만 첨부됨</small>}
        </details>
      )}
      {question.endsWith(wikiTemplate) ? (
        <details>
          <summary>{question === wikiTemplate ? '코드 위키 만들기' : '코드 위키 갱신'}</summary>
          {question}
        </details>
      ) : (
        question
      )}
    </div>
  )
})

function Chat({
  visible,
  wiki,
  questions,
  repo,
  doc,
  selection,
  current,
  children,
  mapAnswer,
  ...actions
}: Actions & {
  visible: boolean
  wiki: (selection: Selection) => boolean
  questions: ReturnType<typeof useQuestions>
  repo: string
  doc: Document | null
  selection: Selection | null
  current?: Step
  children: React.ReactNode
  mapAnswer: (g: Guide) => void
}) {
  const { chat, locked, follow, lastQuestion } = questions
  const [draft, write] = useState('')
  const [detached, detach] = useState(false)
  useEffect(() => {
    if (chat.problem && !questions.history.refreshing && lastQuestion.current)
      write((old) => old || lastQuestion.current)
  }, [chat.problem])

  const input = useRef<HTMLTextAreaElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  useEffect(() => {
    detach(false)
  }, [doc, selection, current])
  useEffect(() => {
    thread.current?.scrollTo({ top: 0 })
    follow.current = true
  }, [current])
  const code = detached ? undefined : context(doc, selection)
  const rows = chat.rows
  useEffect(() => {
    if (visible && follow.current && thread.current && (rows.length || chat.pending))
      thread.current.scrollTop = thread.current.scrollHeight
  }, [chat.session, chat.pending, visible])
  function send() {
    if (questions.send(draft, selection, detached)) write('')
  }
  function pick(i: number) {
    write(presets[i].text)
    input.current?.focus()
  }
  const state = chat.connected ? '연결됨' : chat.connection === 'disconnected' ? '연결 실패' : '연결 중…'
  return (
    <>
      <div
        className="thread"
        ref={thread}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70
        }}
      >
        {children}
        {!current && !rows.length && !chat.pending && (
          <section className="welcome">
            <h2>무엇이 궁금하세요?</h2>
            <p>질문을 선택한 뒤 내용을 바꿔도 좋아요.</p>
            {presets.map((p, i) => {
              const Icon = icons[i]
              return (
                <button key={i} className="preset" onClick={() => pick(i)}>
                  <span>
                    <Icon />
                  </span>
                  <div>
                    <b>{p.title}</b>
                    <small>{p.detail}</small>
                  </div>
                  <ArrowUpRight className="push" />
                </button>
              )
            })}
          </section>
        )}
        {chat.session?.historyIncomplete && (
          <p className="hint">일부 대화 기록을 불러오지 못했습니다.</p>
        )}
        {rows.map((r, i) =>
          r.role === 'user' ? (
            <div key={r.key}>
              {r.fresh && <p className="hint">여기부터 이전 맥락 없이 새 대화를 시작했습니다.</p>}
              <QuestionMessage sent={r.text} />
            </div>
          ) : (
            <article className="answer" key={r.key}>
              <b>Codex{r.modelId && ' · ' + r.modelId}</b>
              <RichText text={r.text} streaming={chat.busy && i === rows.length - 1} {...actions} />
              {(!chat.busy || i < rows.length - 1) && r.text.trim() && (
                <button className="link" onClick={() => mapAnswer(fromAnswer(r.text))}>
                  <Waypoints />
                  답변을 구조도로 보기
                </button>
              )}
            </article>
          ),
        )}
        {chat.pending && <QuestionMessage sent={chat.pending} />}
        {chat.busy && <p className="thinking">코드를 살펴보는 중…</p>}
        {chat.session?.status === 'closed' && (
          <p className="hint">대화가 종료되었습니다. 다음 질문은 새 세션에서 시작합니다.</p>
        )}
      </div>
      {(chat.problem || !chat.connected) && (
        <div className="notice" role="status">
          <span>{chat.problem || 'Agentic Workbench ' + state}</span>
          <button onClick={chat.reset} title="다시 연결">
            <RotateCcw />
          </button>
        </div>
      )}
      <div className="compose">
        {(current || !!rows.length) && (
          <div className="chips">
            {presets.map((p, i) => (
              <button key={i} onClick={() => pick(i)}>
                {p.title}
              </button>
            ))}
          </div>
        )}
        <div className="input">
          {code || (current && !detached) ? (
            <div className="attach">
              <FileCode2 />
              <span className="clip" title={code?.label}>
                {code?.label ?? current?.title}
              </span>
              {current && code && <small title={current.title}>+ 설명</small>}
              {code?.truncated && <small>앞 16,000자</small>}
              <button title="첨부 빼기" onClick={() => detach(true)}>
                <X />
              </button>
            </div>
          ) : (
            <button className="scope" onClick={() => detach(false)}>
              <FolderOpen />
              {basename(repo)}
              {detached ? ' · 첨부 복원' : ''}
            </button>
          )}
          <textarea
            aria-label="질문"
            ref={input}
            rows={draft.length > 60 ? 5 : 2}
            value={draft}
            onChange={(e) => write(e.target.value)}
            placeholder="코드에 대해 질문하세요…"
            onKeyDown={(e) => submitOnEnter(e, send)}
          />
          {chat.changingModel && (
            <p className="model-hint">
              {chat.modelId
                ? '다음 질문부터 모델이 바뀝니다. 대화 재개를 지원하지 않으면 새 대화가 시작됩니다.'
                : '다음 질문부터 기본 모델로 새 대화를 시작합니다.'}
            </p>
          )}
          <div className="foot">
            {selection?.text.trim() && !doc?.hash && !detached ? (
              <button className="wiki-action" disabled={locked} onClick={() => wiki(selection)}>
                <BookOpen />
                위키 만들기
              </button>
            ) : (
              <span className="newline-hint">Shift + Enter 줄바꿈</span>
            )}
            <ModelPicker
              chat={chat}
              status={state}
              disabled={chat.busy || !!questions.history.refreshing || !chat.connected}
            />
            {chat.busy ? (
              <button className="send" title="응답 중단" onClick={chat.stop}>
                <Square />
              </button>
            ) : (
              <button
                className="send"
                title="질문 보내기"
                disabled={locked || !draft.trim()}
                onClick={send}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
