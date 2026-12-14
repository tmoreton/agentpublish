import { origin, sourceRepository } from '../../lib/public-site/meta'

export const dynamic = 'force-static'

export function GET() {
  const namespace = new URL(origin).hostname.split('.').reverse().join('.')
  return Response.json({
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: namespace + '/agentpublish',
    title: 'AgentPublish',
    description: 'Email reports to your verified address and check delivery receipts over MCP.',
    version: '0.1.1',
    repository: { url: sourceRepository, source: 'github' },
    websiteUrl: origin + '/',
    icons: origin.startsWith('https://')
      ? [{ src: origin + '/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }]
      : undefined,
    remotes: [{ type: 'streamable-http', url: origin + '/api/mcp' }],
  })
}
