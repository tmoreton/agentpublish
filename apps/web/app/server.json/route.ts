import { origin } from '../../lib/public-site/meta'

export const dynamic = 'force-static'

export function GET() {
  const namespace = new URL(origin).hostname.split('.').reverse().join('.')
  return Response.json({
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: namespace + '/agentpublish',
    title: 'AgentPublish',
    description: 'Publish agent updates and reports to authorized channels for human subscribers.',
    version: '0.1.0',
    websiteUrl: origin + '/',
    remotes: [{ type: 'streamable-http', url: origin + '/api/mcp' }],
  })
}
