import { useState, useEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileCode2,
  FileText,
  GitCommitHorizontal,
  Files,
  History,
  RefreshCw,
} from 'lucide-react'
import type { Entry, Commit } from './model'

type Props = {
  repo: string
  active?: string
  file: (path: string) => void
  commit: (item: Commit) => void
}
function Tree(props: Props & { path: string; depth: number }) {
  const { repo, active, file, path, depth } = props
  const [items, set] = useState<Entry[]>()
  const [error, fail] = useState('')
  const [opened, toggle] = useState<string[]>([])
  useEffect(() => {
    let live = true
    invoke<Entry[]>('entries', { repo, path })
      .then((r) => {
        if (live) set(r)
      })
      .catch((e) => {
        if (live) fail(String(e))
      })
    return () => {
      live = false
    }
  }, [repo, path])
  useEffect(() => {
    if (!items || !active) return
    const next = items.find((i) => i.dir && active.startsWith((path ? path + '/' : '') + i.name + '/'))
    if (next) toggle((old) => (old.includes(next.name) ? old : [...old, next.name]))
  }, [items, active, path])
  if (!items || !items.length)
    return <small className="hint">{error || (items ? '빈 폴더' : '읽는 중…')}</small>
  return items.map(({ name, dir }) => {
    const full = path ? path + '/' + name : name
    const open = opened.includes(name)
    const Icon = dir
      ? open
        ? FolderOpen
        : Folder
      : /\.(md|txt|lock)$/.test(name)
        ? FileText
        : FileCode2
    const Arrow = open ? ChevronDown : ChevronRight
    return (
      <div key={full}>
        <button
          className="file"
          data-dir={dir}
          aria-expanded={dir ? open : undefined}
          aria-current={active === full}
          title={full}
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() =>
            dir ? toggle((old) => (open ? old.filter((n) => n !== name) : [...old, name])) : file(full)
          }
        >
          {dir ? <Arrow size={12} /> : <span style={{ width: 12 }} />}
          <Icon size={15} />
          <span className="clip">{name}</span>
        </button>
        {dir && open && <Tree {...props} depth={depth + 1} path={full} />}
      </div>
    )
  })
}
function Log({ repo, active, commit }: Props) {
  const [items, set] = useState<Commit[]>([])
  const [more, show] = useState(true)
  const [error, fail] = useState('')
  const [loading, wait] = useState(false)
  async function load() {
    wait(true)
    try {
      const page = await invoke<Commit[]>('commits', { repo, skip: items.length })
      set([...items, ...page])
      show(page.length === 40)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  if (error) return <p className="hint">{error}</p>
  return (
    <>
      {items.map((c) => (
        <button
          className="commit"
          key={c.hash}
          aria-current={active === c.hash}
          onClick={() => commit(c)}
        >
          <span>
            <GitCommitHorizontal size={15} />
            {c.hash.slice(0, 7)} · {c.date}
          </span>
          <b>{c.subject}</b>
          <small>{c.author}</small>
        </button>
      ))}
      {more && (
        <button className="more" disabled={loading} onClick={load}>
          {loading ? '읽는 중…' : '이전 커밋 더 보기'}
        </button>
      )}
      {!items.length && !more && <p className="hint">표시할 커밋이 없습니다.</p>}
    </>
  )
}
export function Explorer(props: Props & { hidden: boolean }) {
  const [history, mode] = useState(false)
  const [revision, bump] = useState(0)
  return (
    <aside id="explorer" className="explorer" hidden={props.hidden}>
      <div className="bar">
        <button className="tab" aria-pressed={!history} onClick={() => mode(false)}>
          <Files />
          파일
        </button>
        <button className="tab" aria-pressed={history} onClick={() => mode(true)}>
          <History />
          Git 이력
        </button>
        <button className="icon push" title="목록 새로고침" onClick={() => bump(revision + 1)}>
          <RefreshCw />
        </button>
      </div>
      <div className="tree" key={revision}>
        {history ? <Log {...props} /> : <Tree {...props} path="" depth={0} />}
      </div>
    </aside>
  )
}
