import { firstReportPrompt } from '../lib/public-site/agent-connection'
import { CopyButton } from './ui'

export function FirstReport({ email }: { email: string }) {
  const prompt = firstReportPrompt(email)
  return (
    <div className="ap-first-report">
      <p>Paste this prompt into your agent’s chat to get reports at <strong><bdi>{email}</bdi></strong>.</p>
      <CopyButton value={prompt} label="Copy setup prompt" />
      <details className="ap-setup-options">
        <summary>View prompt</summary>
        <p>{prompt}</p>
      </details>
    </div>
  )
}
