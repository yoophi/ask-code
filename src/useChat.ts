import { threadRows } from '@yoophi/workbench-agent-chat'
import { useState, useEffect, useRef } from 'react'
import { appCacheDir } from '@tauri-apps/api/path'
import { invoke } from '@tauri-apps/api/core'
import {
  createAgentChatClient,
  type AgentChatClient,
  type AgentChatSnapshot,
  type ChatSession,
} from '@yoophi/workbench-agent-client'
import {
  faultToString,
  type ConnectionInfo,
  type CallOutcome,
  type AgentDescriptor,
} from '@yoophi/workbench-client'

function output<T>(result: CallOutcome<T>) {
  if (result.kind === 'ok') return result.output
  throw Error(
    result.kind === 'fault'
      ? faultToString(result.fault)
      : '전송 여부를 확인할 수 없습니다. 연결을 확인하세요.',
  )
}
type Models = NonNullable<AgentDescriptor['models']>
const preference = 'ask-code.codex-model'
function savedModel() {
  try {
    return localStorage.getItem(preference) ?? ''
  } catch {
    return ''
  }
}

export const sessionOptions = (cache: string, modelId = '', resumeSessionId?: string) =>
  ({
    agentEnv: { npm_config_cache: cache.replace(/\/$/, '') + '/npm' },
    agentId: 'codex',
    modelId: modelId || undefined,
    // Loading a session may restore its previous model. Use a fresh session for provider defaults.
    ...(modelId && resumeSessionId
      ? { resumeSessionId, resumePolicy: 'resumeIfAvailable' as const }
      : {}),
    permissionMode: 'readOnly',
    autoAllow: false,
    label: 'Ask Code',
  }) as const
// Workbench can fall back to the provider default. Only send after it reports the applied mode.
export function isReadOnly(session: ChatSession) {
  return session.events.some(
    ({ event }) =>
      event.type === 'diagnostic' &&
      event.message === 'permission mode ReadOnly applied as agent mode read-only',
  )
}
export function modelApplied(session: ChatSession) {
  return session.events.some(
    ({ event }) =>
      event.type === 'diagnostic' &&
      /^model applied via config option (model|modelId)$/.test(event.message),
  )
}

function sessionId(session: ChatSession) {
  for (const { event } of session.events) {
    if (event.type === 'lifecycle' && event.status === 'sessionCreated') return event.message
  }
}

// session/load may replay old questions and answers before Workbench announces sessionCreated.
export function liveEvents(session: ChatSession) {
  const start = session.events.findIndex(
    ({ event }) => event.type === 'lifecycle' && event.status === 'sessionCreated',
  )
  return start < 0 ? [] : session.events.slice(start + 1)
}

type Active = { id: string; modelId: string; resumeId?: string }
function displayRows(session: ChatSession | undefined, active: Active, hasPast: boolean) {
  if (!session) return []
  const fresh =
    hasPast &&
    (!active.resumeId ||
      sessionId(session) !== active.resumeId ||
      session.events.some(
        ({ event }) => event.type === 'diagnostic' && event.message.endsWith('starting a new session'),
      ))
  return messages(session).map((row, i) => ({
    ...row,
    modelId: active.modelId,
    key: session.id + ':' + row.key,
    fresh: fresh && i === 0,
  }))
}

export function useChat(repo: string) {
  const [generation, restart] = useState(0)
  const [error, fail] = useState('')
  const [ready, enable] = useState(false)
  const [snapshot, update] = useState<AgentChatSnapshot>()
  const [pending, queue] = useState('')
  const client = useRef<AgentChatClient | null>(null)
  const running = useRef('')
  const [models, setModels] = useState<Models>([])
  const [modelId, setModelId] = useState(savedModel)
  const [past, setPast] = useState<ReturnType<typeof displayRows>>([])
  const [active, setActive] = useState<Active>({ id: '', modelId: '' })
  const run = active.id
  const [modelError, setModelError] = useState('')
  const session = snapshot?.sessions.find((s) => s.id === run)
  function chooseModel(id: string) {
    if (id !== active.modelId && session?.status === 'failed' && !sessionId(session)) {
      // A provider may reject the requested model during setup. Allow another selection.
      setActive({ id: '', modelId: '' })
      fail('')
    }
    setModelId(id)
    setModelError('')
    try {
      if (id) localStorage.setItem(preference, id)
      else localStorage.removeItem(preference)
    } catch {
      // The selection still applies to this window.
    }
  }
  const sending = useRef(false)
  useEffect(() => {
    const c = createAgentChatClient({
      workspace: repo,
      connectionProvider: () => invoke<ConnectionInfo>('agent_connection'),
    })
    let live = true
    client.current = c
    const off = c.subscribe(update)
    async function connect() {
      try {
        output(await c.connect())
        if (!live) return
        const agents = output(await c.listAgents())
        const codex = agents.find((a) => a.id === 'codex')
        if (!codex) throw Error('Agentic Workbench에 Codex가 없습니다.')
        const listed = (codex.models ?? []).filter((m) => m.id && m.id !== 'providerDefault')
        const options =
          listed.length || !codex.command.includes('codex-acp')
            ? listed
            : await invoke<Models>('cached_codex_models').catch(() => [])
        if (live) {
          setModels(options)
          enable(true)
        }
      } catch (e) {
        if (live) fail(String(e))
      }
    }
    void connect()
    return () => {
      live = false
      off()
      client.current = null
      running.current = ''
      void c
        .closeWorkspace()
        .catch(() => {})
        .finally(() => c.dispose())
    }
  }, [repo, generation])
  function reset() {
    enable(false)
    fail('')
    update(undefined)
    queue('')
    setActive({ id: '', modelId: '' })
    setPast([])
    setModelError('')
    running.current = ''
    sending.current = false
    restart((n) => n + 1)
  }
  async function ask(text: string) {
    const c = client.current
    if (!c || !ready || sending.current || pending) return false
    fail('')
    sending.current = true
    if (session?.status === 'ready' && active.modelId === modelId) {
      if (!isReadOnly(session)) {
        sending.current = false
        fail('읽기 전용 모드를 다시 확인하려면 새 대화를 시작하세요.')
        return false
      }
      try {
        output(await c.send(session.id, text))
        return true
      } catch (e) {
        if (c === client.current) fail(String(e))
        return false
      } finally {
        sending.current = false
      }
    }
    const id = crypto.randomUUID()
    running.current = id
    const switching = session?.status === 'ready'
    const resumeId = switching && modelId ? sessionId(session) : undefined
    if (session) setPast((rows) => rows.concat(displayRows(session, active, rows.length > 0)))
    setActive({ id, modelId, resumeId })
    queue(text)
    try {
      if (switching) output(await c.closeSession(session.id))
      const cache = await appCacheDir()
      if (client.current !== c || running.current !== id) return false
      output(await c.createSession({ ...sessionOptions(cache, modelId, resumeId), runId: id }))
      return running.current === id
    } catch (e) {
      if (c === client.current && running.current === id) {
        fail(String(e))
        queue('')
        sending.current = false
      }
      return false
    }
  }
  useEffect(() => {
    const c = client.current
    if (!pending || !session || !c || session.id !== running.current) return
    if (['failed', 'closed', 'uncertain', 'lost'].includes(session.status)) {
      queue('')
      sending.current = false
      return
    }
    if (session.status !== 'ready' || session.streamError) return
    if (!isReadOnly(session)) {
      fail('Codex 읽기 전용 모드를 확인할 수 없어 질문을 보내지 않았습니다.')
      void stop()
      return
    }
    if (active.modelId && !modelApplied(session)) {
      setModelError(
        '선택한 모델을 적용하지 못해 질문을 보내지 않았습니다. 다른 모델이나 기본값을 선택하세요.',
      )
      void stop()
      return
    }
    queue('')
    c.send(session.id, pending)
      .then(output)
      .catch((e) => {
        if (client.current === c) fail(String(e))
      })
      .finally(() => {
        sending.current = false
      })
  }, [pending, session])
  async function stop() {
    const c = client.current
    if (!run || !c) return
    running.current = ''
    queue('')
    try {
      output(await c.closeSession(run))
    } catch (e) {
      if (c === client.current) fail(String(e))
    } finally {
      sending.current = false
    }
  }
  // Never offer privilege escalation in a code reader.
  useEffect(() => {
    const c = client.current
    if (!session || !c) return
    for (const p of session.permissions) {
      if (p.responding || p.outcome) continue
      const reject =
        p.options.find((o) => /^reject[_-]?once$/i.test(o.kind)) ??
        p.options.find((o) => /^reject/i.test(o.kind))
      if (reject)
        void c
          .respondPermission(session.id, p.id, reject.optionId)
          .then(output)
          .catch((e) => {
            if (c === client.current) fail(String(e))
          })
      else {
        void stop()
        fail('추가 권한을 요청해 세션을 중단했습니다.')
        break
      }
    }
  }, [session?.permissions])
  const busy = !!pending || ['creating', 'busy', 'closing'].includes(session?.status ?? '')
  const problem = modelError || error || session?.streamError || session?.error
  const connected = ready && snapshot?.connection === 'connected'
  return {
    models,
    modelId,
    chooseModel,
    changingModel: session?.status === 'ready' && active.modelId !== modelId,
    rows: [...past, ...displayRows(session, active, past.length > 0)],
    session,
    connected,
    problem,
    busy,
    ask,
    stop,
    reset,
    pending,
    connection: snapshot?.connection,
  }
}

export function messages(session?: ChatSession) {
  return threadRows(session ? liveEvents(session) : [])
}
