// Publish only public ownership proofs in the agentpublish.ai release.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const out = new URL('../out/', import.meta.url)
const { websiteUrl } = JSON.parse(readFileSync(new URL('server.json', out), 'utf8'))
if (websiteUrl !== 'https://agentpublish.ai/' || process.env.AGENTPUBLISH_INDEXABLE !== 'true')
  throw new Error('Ownership files require an indexable agentpublish.ai export.')

const key = process.env.AGENTPUBLISH_INDEXNOW_KEY?.trim()
const publicKey = process.env.AGENTPUBLISH_MCP_PUBLIC_KEY?.trim()
const mcptry = process.env.AGENTPUBLISH_MCPTRY_VERIFICATION?.trim()
if (key && !/^[0-9a-f]{32}$/.test(key)) throw new Error('Expected a 32-character hex IndexNow key.')
if (publicKey && !/^[A-Za-z0-9+/]{43}=$/.test(publicKey)) throw new Error('Expected a base64 Ed25519 public key.')
if (mcptry && !/^mcptry-verify=[A-Za-z0-9_-]+$/.test(mcptry)) throw new Error('Expected an mcptry domain proof.')

if (key) writeFileSync(new URL(key + '.txt', out), key)
const directory = new URL('.well-known/', out)
if (publicKey || mcptry) mkdirSync(directory, { recursive: true })
if (mcptry) writeFileSync(new URL('mcptry-verify.txt', directory), mcptry + '\n')
if (publicKey) {
  const record = 'v=MCPv1; k=ed25519; p=' + publicKey
  // Amplify also resolves clean paths through the corresponding .html file.
  for (const name of ['mcp-registry-auth', 'mcp-registry-auth.html'])
    writeFileSync(new URL(name, directory), record)
}
