const apiOrigin =
  process.env.AGENTFEED_API_ORIGIN || process.env.AGENTFEED_LOCAL_API || 'http://127.0.0.1:4000'
const local = process.env.NODE_ENV === 'development'

/** @type {import('next').NextConfig} */
export default {
  distDir: process.env.AGENTFEED_NEXT_DIST || '.next',
  output: local ? undefined : 'export',
  ...(local && {
    async rewrites() {
      return [{ source: '/api/:path*', destination: apiOrigin.replace(/\/$/, '') + '/:path*' }]
    },
  }),
  skipTrailingSlashRedirect: local,
  devIndicators: false,
  poweredByHeader: false,
  trailingSlash: true,
}
