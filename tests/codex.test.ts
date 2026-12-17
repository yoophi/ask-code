import { homedir } from 'node:os'
import { expect, it } from 'vitest'
import { startHost } from '@yoophi/workbench-client/test-host'
import { createAgentChatClient } from '@yoophi/workbench-agent-client'
import { sessionOptions, isReadOnly } from '../src/useChat'

// Explicit opt-in. Opens an idle Codex session in an empty work directory, never sends a prompt.
it.runIf(process.env.ASK_CODE_CHECK_CODEX === '1')(
  'establishes a read-only Codex session',
  async () => {
    const host = await startHost({ HOST_USE_ACP_ENGINE: '1', HOST_JOURNAL_CAPACITY: '500' })
    const client = createAgentChatClient({
      workspace: host.workDir,
      connectionProvider: async () => ({
        baseUrl: host.baseUrl,
        token: host.tokens.windowA,
        incarnation: 'inc-1',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }),
    })
    try {
      expect((await client.connect()).kind).toBe('ok')
      expect(
        (await client.createSession(sessionOptions(homedir() + '/Library/Caches/com.yoophi.ask-code')))
          .kind,
      ).toBe('ok')
      const until = Date.now() + 90000
      while (Date.now() < until && client.getSnapshot().sessions[0].status === 'creating')
        await new Promise((resolve) => setTimeout(resolve, 200))
      const session = client.getSnapshot().sessions[0]
      expect(session.status, session.error).toBe('ready')
      expect(isReadOnly(session)).toBe(true)
      expect(session.messages.length).toBe(0)
    } finally {
      await client.closeWorkspace().catch(() => {})
      client.dispose()
      await host.stop()
    }
  },
  120000,
)
