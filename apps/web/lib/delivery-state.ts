const states: Record<string, { label: string; description: string }> = {
  queued: { label: 'Queued', description: 'AgentPublish accepted this request and queued it for delivery.' },
  processing: { label: 'Processing', description: 'AgentPublish is processing delivery. Refresh for the latest receipt.' },
  scheduled: { label: 'Scheduled for delivery', description: 'The email is waiting for the recipient’s delivery schedule.' },
  awaiting_outcome: { label: 'Awaiting delivery update', description: 'AgentPublish is waiting for a delivery update.' },
  submitted: { label: 'Sent to provider', description: 'The provider accepted the email and has yet to confirm delivery.' },
  delivered: { label: 'Delivered', description: 'The provider confirmed delivery to the receiving mail server.' },
  simulated: { label: 'Simulated delivery', description: 'The local mail simulator recorded this email.' },
  failed: { label: 'Delivery failed', description: 'The email delivery attempt failed. Check the receipt for updates.' },
  quota: { label: 'Delivery failed', description: 'The workspace reached its delivery limit.' },
  suppressed: { label: 'Delivery failed', description: 'Delivery to this destination was blocked. Check the inbox settings or contact support.' },
  bounced: { label: 'Delivery failed', description: 'The receiving mail server rejected the email.' },
  expired: { label: 'Receipt expired', description: 'The retention period for this delivery receipt has ended.' },
}

export function deliveryState(status: string) {
  return states[status] ?? { label: status.replaceAll('_', ' '), description: 'Check the delivery detail for updates.' }
}
