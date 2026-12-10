export const apiOrigin = () =>
  (process.env.PUBLIC_API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');

export const directMcpResource = () => apiOrigin() + '/mcp';
export const webMcpResource = () => process.env.PUBLIC_MCP_URL || directMcpResource();

export function configuredMcpResource(value: unknown): value is string {
  return value === directMcpResource() || value === webMcpResource();
}

export function metadataUrl(resource: string) {
  const url = new URL(resource);
  url.pathname = '/.well-known/oauth-protected-resource' + url.pathname;
  return url.href;
}
