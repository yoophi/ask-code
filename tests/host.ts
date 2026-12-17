import type { Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

export async function startHost(page: Page, catalog: string) {
  const host = spawn('vendor/agentic-workspace/target/debug/examples/http_test_host', [], {
    env: {
      ...process.env,
      ACP_AGENT_CATALOG_PATH: catalog,
      HOST_USE_ACP_ENGINE: '1',
      HOST_ALLOWED_ORIGINS: 'http://localhost:1426',
      HOST_JOURNAL_CAPACITY: '1000',
    },
  })
  host.stderr.on('data', () => {})

  const [handshake] = await once(createInterface({ input: host.stdout }), 'line')
  const { baseUrl, tokens, workDir } = JSON.parse(handshake)
  const connection = {
    baseUrl,
    token: tokens.windowA,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    incarnation: 'inc-1',
  }
  const prompts: string[] = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.postData()) {
      const body = req.postDataJSON()
      if (body.operation === 'run.sendPrompt') prompts.push(body.input.prompt)
    }
  })
  return { connection, workDir, prompts, stop: () => host.stdin.end() }
}
