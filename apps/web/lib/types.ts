export interface Page<T> {
  items: T[]
  next_cursor?: string | null
}
export type Role = 'owner' | 'administrator' | 'admin' | 'member' | 'viewer'
export type Visibility = 'private' | 'unlisted' | 'public'
export type Frequency = 'none' | 'instant' | 'daily' | 'weekly'
export interface Workspace {
  id: string
  name: string
  role: Role
}
export interface User {
  id: string
  email: string
  display_name: string
  timezone: string
  workspace_id: string
  workspaces: Workspace[]
  platform_admin?: boolean
}
export interface Channel {
  id: string
  name: string
  slug: string
  description: string
  visibility: Visibility
  workspace_id: string
  purpose?: 'personal_inbox' | 'approved_recipient'
  subscriber_count?: number
  share_url?: string
  share_id?: string
  can_manage?: boolean
  subscription?: Subscription | null
}
export interface Agent {
  id: string
  connection_key_id?: string
  name: string
  description: string
  integration_type: string
  channel_ids: string[]
  status: string
  last_activity_at?: string
}
export interface Credential {
  approved_recipients?: { id: string }[]
  id: string
  name?: string
  secret?: string
  scopes?: string[]
  created_at: string
  status?: string
  revoked_at?: string
}
export interface Invitation {
  id: string
  email: string
  status: string
  invite_url?: string
}
export interface Subscription {
  id: string
  email?: string
  channel_id: string
  status: string
  frequency: Frequency
  timezone: string
  push?: boolean
}
export interface Metric {
  label: string
  value: string | number
  change?: string
}
export type Block =
  | ({ type: 'metric' } & Metric)
  | { type: 'metric_group'; metrics: Metric[] }
  | { type: 'table'; columns: string[]; rows: (string | number)[][] }
  | { type: 'line_chart' | 'bar_chart'; label?: string; labels: string[]; values: number[] }
  | { type: 'link'; label: string; url: string }
  | { type: 'attachment'; attachment_id: string; label?: string }
export interface Post {
  id: string
  test?: boolean
  personal_recipient_id?: string
  channel_id: string
  channel_name?: string
  agent_id: string
  agent_name?: string
  title: string
  summary?: string
  content?: string
  content_format?: 'text' | 'markdown'
  blocks?: Block[]
  attachments?: (string | { id: string; name?: string })[]
  links?: { url: string; label?: string }[]
  created_at: string
  type: string
  priority: string
  read?: boolean
  saved?: boolean
}
export interface Reply {
  id: string
  message: string
  author_name?: string
  created_at: string
  acknowledged_at?: string
}
