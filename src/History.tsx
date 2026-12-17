import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, BookOpen, RefreshCw, Search, Trash2 } from 'lucide-react'
import { liveEvents, messages, type useChat } from './useChat'
import {
  range,
  wikiDefinition,
  wikiRefreshPrompt,
  type Document,
  type Selection,
  type Reference,
} from './model'
import { RichText, type Actions } from './Visual'

type Turn = {
  id: string
  askedAt: number
  updatedAt?: number
  question: string
  path?: string
  hash?: string
  start?: number
  end?: number
  wiki?: string
  answer: string
  complete: boolean
}

export function useHistory(repo: string, chat: ReturnType<typeof useChat>) {
  const { session, problem, connected } = chat
  const [refreshing, setRefreshing] = useState('')
  const [revision, refresh] = useState(0)
  const [saving, mark] = useState('')
  const [error, fail] = useState('')
  const pending = useRef<
    { turn: Turn; refreshLines?: number; run?: string; after: number; started: boolean } | undefined
  >(undefined)
  const writes = useRef(Promise.resolve())

  function track(question: string, doc: Document | null, selection: Selection | null, wiki?: string) {
    const turn: Turn = {
      id: crypto.randomUUID(),
      askedAt: Date.now(),
      question,
      wiki,
      path: doc?.path,
      hash: doc?.hash,
      start: doc ? selection?.start : undefined,
      end: doc ? selection?.end : undefined,
      complete: false,
      answer: '',
    }
    begin(turn)
  }

  function begin(turn: Turn, refreshLines?: number) {
    pending.current = {
      turn,
      refreshLines,
      run: session?.id,
      after: session?.lastSequence ?? 0,
      started: false,
    }
  }

  function cancelRefresh(reason: string) {
    pending.current = undefined
    setRefreshing('')
    fail('위키 갱신에 실패해 기존 문서를 유지했습니다. ' + reason)
  }

  async function refreshWiki(turn: Turn) {
    if (!turn.wiki || !turn.path || refreshing || saving || !connected || chat.busy || problem) return
    setRefreshing(turn.id)
    fail('')
    try {
      const { path, start, end } = turn
      const content = await invoke<string>('source', { repo, path })
      const request = wikiRefreshPrompt({ path, content, start, end }, turn.wiki)
      begin(turn, content.split('\n').length)
      const sent = await chat.ask(request)
      if (!sent && pending.current?.turn === turn) cancelRefresh('ACP 요청을 보내지 못했습니다.')
    } catch (e) {
      cancelRefresh(String(e))
    }
  }

  useEffect(() => {
    const item = pending.current
    if (item?.refreshLines && (problem || !connected || session?.status === 'uncertain'))
      return cancelRefresh(problem || 'ACP 연결을 확인하세요.')
    if (!session) {
      mark('')
      return
    }
    if (!item) return
    if (item.started && session.status === 'busy') return
    const { turn, run, after } = item
    // Only archive prompts acknowledged by the host. A failed permission check has no userMessage.
    const events = liveEvents(session)
    const index = events.findIndex(
      ({ sequence, event }) => (session.id !== run || sequence > after) && event.type === 'userMessage',
    )
    if (index < 0) {
      if (
        item.refreshLines &&
        session.id !== run &&
        ['closed', 'failed', 'lost'].includes(session.status)
      )
        cancelRefresh('대화가 종료되었습니다.')
      return
    }
    const complete = events
      .slice(index)
      .some(({ event }) => event.type === 'lifecycle' && event.status === 'promptCompleted')
    const done = complete || ['closed', 'failed', 'lost'].includes(session.status)
    if (!done && item.started) return
    item.started = true
    if (item.refreshLines && !done) return
    if (!item.refreshLines) mark(turn.id)
    if (done) pending.current = undefined
    const answer = done
      ? (messages(session).find((r) => r.key > events[index].sequence && r.role === 'agent')?.text ?? '')
      : ''
    const heading = /^#\s+([^\n]+)/m.exec(answer)?.[1].replace(/[`*]/g, '').trim()
    const wiki = turn.wiki && heading ? heading.slice(0, 100) : turn.wiki
    // Never replace the saved wiki with a partial stream, refusal, or stale line range.
    let next = { ...turn, wiki, complete, answer }
    if (item.refreshLines) {
      const definition = wikiDefinition(answer, turn.path!, item.refreshLines)
      if (!complete || !heading || !definition)
        return cancelRefresh(
          complete
            ? '새 답변에서 위키 제목과 정의 위치를 확인할 수 없습니다.'
            : '답변이 중단되었습니다.',
        )
      next = { ...next, ...definition, updatedAt: Date.now() }
    }
    // Serialize the initial question and final answer even for an instantaneous response.
    writes.current = writes.current.then(async () => {
      try {
        await invoke('save_turn', { repo, turn: next })
        refresh((n) => n + 1)
      } catch (e) {
        fail('질문 이력을 저장하지 못했습니다. ' + String(e))
      } finally {
        if (item.refreshLines) setRefreshing('')
        if (done) mark((id) => (id === turn.id ? '' : id))
      }
    })
  }, [repo, session, problem, connected])
  return { track, saving, refreshWiki, refreshing, revision, error, clearError: () => fail('') }
}

export type Panel = 'chat' | 'history' | 'file' | 'wiki'
const timestamp = (turn: Turn) => new Date(turn.askedAt).toLocaleString('sv-SE')
const location = (turn: Turn) => (turn.path || '저장소 전체') + range(turn.start, turn.end)

export function History({
  repo,
  doc,
  panel,
  switchPanel,
  history,
  locked,
  openSource,
  ...actions
}: Actions & {
  repo: string
  doc: Document | null
  panel: Exclude<Panel, 'chat'>
  switchPanel: (p: Panel) => void
  history: ReturnType<typeof useHistory>
  locked: boolean
  openSource: (ref: Reference, hash?: string) => void
}) {
  const [items, set] = useState<Turn[]>()
  const [query, search] = useState('')
  const [selected, show] = useState('')
  const [confirm, ask] = useState(false)
  const [error, fail] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    let live = true
    invoke<Turn[]>('list_turns', { repo })
      .then((result) => {
        if (live) set(result)
      })
      .catch((e) => {
        if (live) fail(String(e))
      })
    return () => {
      live = false
    }
  }, [repo, history.revision, revision])
  const current = items?.find((t) => t.id === selected)
  const updating = current && history.refreshing === current.id
  const needle = query.trim().toLowerCase()
  const results = items?.filter((t) => {
    if (panel === 'wiki' && !t.wiki) return false
    if (panel === 'file' && (!doc || (doc.hash ? t.hash !== doc.hash : t.hash || t.path !== doc.path)))
      return false
    return (
      !needle ||
      [timestamp(t), location(t), t.wiki, t.question, t.answer].some((v) =>
        v?.toLowerCase().includes(needle),
      )
    )
  })
  async function remove(turn: Turn) {
    try {
      await invoke('delete_turn', { repo, id: turn.id, askedAt: turn.askedAt })
      show('')
      ask(false)
      set((items) => items?.filter((t) => t.id !== turn.id))
      reload((n) => n + 1)
    } catch (e) {
      fail(String(e))
    }
  }

  return (
    <section className="archive">
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {current ? (
        <>
          <div className="archive-tools">
            <button
              className="link"
              onClick={() => {
                show('')
                ask(false)
              }}
            >
              <ArrowLeft />
              목록
            </button>
            {current.wiki && current.path && !current.hash ? (
              <button
                className="link"
                title="최신 코드로 위키 갱신"
                disabled={locked || !!history.saving || confirm}
                onClick={() => void history.refreshWiki(current)}
              >
                <RefreshCw />
                {updating ? '갱신 중…' : '갱신'}
              </button>
            ) : (
              <small>{timestamp(current)}</small>
            )}
            <button
              className="icon push"
              title="기록 삭제"
              disabled={updating || history.saving === current.id}
              onClick={() => ask(true)}
            >
              <Trash2 />
            </button>
          </div>
          {confirm && (
            <div className="confirm">
              <p>
                {current.wiki ? '위키 문서와 질문 이력' : '이 질문과 답변'}을 영구 삭제할까요? 현재
                대화는 유지됩니다.
              </p>
              <button onClick={() => ask(false)}>취소</button>
              <button className="danger" onClick={() => remove(current)}>
                영구 삭제
              </button>
            </div>
          )}
          <article className="thread saved-answer">
            {current.wiki && (
              <small className="wiki-date">
                생성 {timestamp(current)}
                {current.updatedAt && <> · 갱신 {new Date(current.updatedAt).toLocaleString('sv-SE')}</>}
              </small>
            )}
            {(!current.wiki || !/^#\s/.test(current.answer.trim())) && (
              <h3>{current.wiki || current.question}</h3>
            )}
            {current.path && (
              <button
                className="ref"
                onClick={() =>
                  openSource(
                    { path: current.path!, start: current.start, end: current.end },
                    current.hash,
                  )
                }
              >
                {location(current)}
              </button>
            )}
            {current.wiki && (
              <details>
                <summary>생성 질문</summary>
                {current.question}
              </details>
            )}
            {!current.complete && (
              <p className="hint">
                {history.saving === current.id
                  ? '대화에서 답변을 생성하고 있습니다.'
                  : '답변이 완료되기 전에 중단되었습니다.'}
              </p>
            )}
            <RichText text={current.answer} {...actions} />
          </article>
        </>
      ) : (
        <>
          <div className="archive-tools">
            {panel === 'wiki' ? (
              <b>코드 위키</b>
            ) : (
              <>
                <button aria-pressed={panel === 'history'} onClick={() => switchPanel('history')}>
                  저장소 전체
                </button>
                <button
                  aria-pressed={panel === 'file'}
                  disabled={!doc}
                  onClick={() => switchPanel('file')}
                >
                  {doc?.hash ? '현재 커밋' : '현재 파일'}
                </button>
              </>
            )}
            <small className="push">{results?.length ?? 0}건</small>
          </div>
          <label className="search">
            <Search size={15} />
            <input
              type="search"
              aria-label="이력 검색"
              placeholder="질문, 답변, 파일명, 날짜 검색"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <div className="thread archive-list">
            {!items && !error && <p className="hint">기록을 읽는 중…</p>}
            {results?.length === 0 && (
              <p className="hint">
                {needle
                  ? '검색 결과가 없습니다.'
                  : panel === 'wiki'
                    ? '코드에서 함수나 클래스를 선택하고 ‘위키 만들기’를 눌러 보세요.'
                    : '저장된 질문이 없습니다.'}
              </p>
            )}
            {results?.map((t) => (
              <button key={t.id} onClick={() => show(t.id)}>
                <small>
                  {t.wiki && <BookOpen />}
                  {timestamp(t)}
                  {t.id === history.refreshing ? ' · 갱신 중' : t.updatedAt ? ' · 갱신됨' : ''}
                  {!t.complete && (history.saving === t.id ? ' · 작성 중' : ' · 미완료')}
                </small>
                <b>{t.wiki || t.question}</b>
                <span className="clip">{location(t)}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
