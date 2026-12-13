export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message)
  }
}
type Options = {
  method?: string
  body?: unknown
  workspace?: string
  secret?: string
  signal?: AbortSignal
}
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' })
  if (options.body !== undefined) headers.set('Content-Type', 'application/json')
  if (options.workspace) headers.set('X-Workspace-Id', options.workspace)
  if (options.secret) headers.set('Authorization', 'Bearer ' + options.secret)
  const response = await fetch('/api' + path, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    credentials: options.secret ? 'omit' : 'same-origin',
    cache: 'no-store',
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  })
  const result = await response.json().catch(() => undefined)
  if (!response.ok) {
    const message = result?.error?.message ?? result?.message
    throw new ApiError(
      typeof message === 'string'
        ? message
        : 'The request could not be completed (' + response.status + ').',
      response.status,
      result?.error?.code,
    )
  }
  return result as T
}
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.'
export const timeLabel = (value?: string) =>
  value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(value))
    : '—'
export const postUrl = (id: string) => '/post/?id=' + encodeURIComponent(id)
export const channelUrl = (id: string) => '/channel/?id=' + encodeURIComponent(id)
export const personalAgentUrl = (id: string) => '/dashboard/?view=agents&agent=' + encodeURIComponent(id)
export function localPath(value: string | null) {
  if (!value) return '/dashboard/'
  try {
    const url = new URL(value, location.origin)
    if (url.origin === location.origin && url.pathname === '/connect/approve/' && !url.hash &&
        /^\?request=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(url.search))
      return url.pathname + url.search
    return url.origin === location.origin &&
      ['/dashboard/', '/post/', '/invite/', '/channel/'].includes(url.pathname)
      ? url.pathname + url.search + url.hash
      : '/dashboard/'
  } catch {
    return '/dashboard/'
  }
}
export function safeExternal(value: string) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}
