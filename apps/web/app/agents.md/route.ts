import { agentInstructions, textResponse } from '../../lib/public-site/discovery'

export const dynamic = 'force-static'

export function GET() {
  return textResponse(agentInstructions(), 'text/markdown')
}
