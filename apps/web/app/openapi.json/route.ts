import definition from '../../lib/public-site/openapi.json'
import { origin } from '../../lib/public-site/meta'

export const dynamic = 'force-static'

export function GET() {
  return Response.json({
    ...definition,
    servers: definition.servers.map(server => ({ ...server, url: new URL(server.url, origin).href })),
    externalDocs: { url: new URL(definition.externalDocs.url, origin).href },
  })
}
