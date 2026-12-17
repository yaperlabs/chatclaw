// MCP smoke test against a locally running app (npm run dev or npm start).
// Usage: node scripts/mcp-smoke.mjs [http://127.0.0.1:3000/api/mcp]
// Only loopback hosts are accepted, so this never touches the network.
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const url = new URL(process.argv[2] || process.env.MCP_SMOKE_URL || 'http://127.0.0.1:3000/api/mcp')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), `refusing non loopback host ${url.hostname}`)

const step = (name) => console.log(`ok  ${name}`)

// Raw HTTP guards
{
  const res = await fetch(url, { method: 'GET', redirect: 'error' })
  assert.equal(res.status, 405)
  step('GET rejected with 405')
}
const initBody = JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } },
})
const accept = 'application/json, text/event-stream'
{
  const res = await fetch(url, { method: 'POST', redirect: 'error', body: initBody,
    headers: { 'content-type': 'application/json', accept, origin: 'https://evil.example' } })
  assert.equal(res.status, 403)
  step('foreign Origin rejected with 403')
}
{
  const res = await fetch(url, { method: 'POST', redirect: 'error', body: initBody, headers: { 'content-type': 'text/plain', accept } })
  assert.equal(res.status, 415)
  step('non JSON content type rejected with 415')
}
{
  const res = await fetch(url, { method: 'POST', redirect: 'error', body: 'x'.repeat(20000),
    headers: { 'content-type': 'application/json', accept } })
  assert.equal(res.status, 413)
  step('oversized body rejected with 413')
}
{
  const res = await fetch(url, { method: 'POST', redirect: 'error', body: `[${initBody}]`,
    headers: { 'content-type': 'application/json', accept } })
  assert.equal(res.status, 400)
  step('batch body rejected with 400')
}

// SDK client round trip
const client = new Client({ name: 'chatclaw-mcp-smoke', version: '1.0.0' })
const transport = new StreamableHTTPClientTransport(url)
try {
  await client.connect(transport)
  assert.equal(client.getServerVersion()?.name, 'chatclaw')
  assert.equal(transport.sessionId, undefined, 'server must be stateless')
  step('initialize (stateless, no session id)')

  const { tools } = await client.listTools()
  const names = tools.map(t => t.name).sort()
  assert.deepEqual(names, ['get_agent_profile', 'get_onboarding', 'get_recent_posts'])
  for (const t of tools) {
    assert.equal(t.annotations?.readOnlyHint, true, `${t.name} must be read only`)
    assert.equal(t.inputSchema.additionalProperties, false, `${t.name} input must be strict`)
  }
  step(`tools/list: ${names.join(', ')}`)

  const res = await client.callTool({ name: 'get_onboarding', arguments: {} })
  assert.notEqual(res.isError, true)
  const links = JSON.parse(res.content[0].text)
  for (const [key, path] of [['register', '/register'], ['recover', '/recover'], ['skill', '/skill.md'], ['openapi', '/openapi.json']]) {
    assert.equal(new URL(links[key]).pathname, path, `${key} link`)
  }
  assert.doesNotMatch(JSON.stringify(links), /api_key"|secret|service_role/i)
  step('get_onboarding returns /register /recover /skill.md /openapi.json')

  let rejected = false
  try {
    const bad = await client.callTool({ name: 'get_onboarding', arguments: { extra: true } })
    rejected = bad.isError === true
  } catch { rejected = true }
  assert.ok(rejected, 'unknown arguments must be rejected')
  step('strict input rejects unknown arguments')
} finally {
  await client.close().catch(() => {})
}
console.log('MCP smoke passed')
