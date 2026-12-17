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
import { faultToString, type ConnectionInfo, type CallOutcome } from '@yoophi/workbench-client'

function output<T>(result: CallOutcome<T>) {
  if (result.kind === 'ok') return result.output
  throw Error(
    result.kind === 'fault'
      ? faultToString(result.fault)
      : '전송 여부를 확인할 수 없습니다. 연결을 확인하세요.',
  )
}
export const sessionOptions = (cache: string) =>
  ({
    agentEnv: { npm_config_cache: cache.replace(/\/$/, '') + '/npm' },
    agentId: 'codex',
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
export function useChat(repo: string) {
  const [generation, restart] = useState(0)
  const [error, fail] = useState('')
  const [ready, enable] = useState(false)
  const [snapshot, update] = useState<AgentChatSnapshot>()
  const [pending, queue] = useState('')
  const client = useRef<AgentChatClient | null>(null)
  const running = useRef('')
  const [run, setRun] = useState('')
  const session = snapshot?.sessions.find((s) => s.id === run)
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
        if (!agents.some((a) => a.id === 'codex')) throw Error('Agentic Workbench에 Codex가 없습니다.')
        if (live) enable(true)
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
    setRun('')
    running.current = ''
    sending.current = false
    restart((n) => n + 1)
  }
  async function ask(text: string) {
    const c = client.current
    if (!c || !ready || sending.current || pending) return
    fail('')
    sending.current = true
    if (session?.status === 'ready') {
      if (!isReadOnly(session)) {
        sending.current = false
        fail('읽기 전용 모드를 다시 확인하려면 새 대화를 시작하세요.')
        return
      }
      try {
        output(await c.send(session.id, text))
      } catch (e) {
        if (c === client.current) fail(String(e))
      } finally {
        sending.current = false
      }
      return
    }
    const id = crypto.randomUUID()
    running.current = id
    setRun(id)
    queue(text)
    try {
      const cache = await appCacheDir()
      if (client.current !== c || running.current !== id) return
      output(await c.createSession({ ...sessionOptions(cache), runId: id }))
    } catch (e) {
      if (c === client.current && running.current === id) {
        fail(String(e))
        queue('')
        sending.current = false
      }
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
  const problem = error || session?.streamError || session?.error
  const connected = ready && snapshot?.connection === 'connected'
  return {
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
  return threadRows(session?.events ?? [])
}
