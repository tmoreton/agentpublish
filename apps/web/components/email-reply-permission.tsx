import { useId } from 'react'

export function EmailReplyPermission({ checked, disabled, onChange, settings = false }: {
  checked: boolean
  disabled: boolean
  onChange: (allowed: boolean) => void
  settings?: boolean
}) {
  const help = useId()
  return (
    <div>
      <label className="ap-check">
        <input type="checkbox" checked={checked} disabled={disabled} aria-describedby={help}
          onChange={event => onChange(event.target.checked)} />
        Let this agent read and answer my email replies
      </label>
      <p id={help} className="ap-note">
        This shares the text you send in reply to new individual emails from this agent. Your inbox stays private.
        {settings && checked && ' Turning this off closes existing email threads for the agent.'}
      </p>
    </div>
  )
}
