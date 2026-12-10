import { portableSkill, textResponse } from '../../../../lib/public-site/discovery'

export const dynamic = 'force-static'

export function GET() {
  return textResponse(portableSkill(), 'text/markdown')
}
