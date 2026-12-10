// Exercise the exported site with the same /api rewrite configured for Amplify.
import { createReadStream } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { extname, resolve, sep } from 'node:path'

const root = resolve('out')
await access(resolve(root, 'dashboard/index.html'))
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.xml': 'application/xml',
}
createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1:3808')
    if (url.pathname.startsWith('/api/')) {
      const proxy = request(
        {
          hostname: '127.0.0.1',
          port: 4808,
          method: req.method,
          path: url.pathname.slice(4) + url.search,
          headers: { ...req.headers, host: '127.0.0.1:4808' },
        },
        (upstream) => {
          res.writeHead(upstream.statusCode, upstream.headers)
          upstream.pipe(res)
        },
      )
      proxy.on('error', () => {
        res.writeHead(502)
        res.end()
      })
      req.pipe(proxy)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end()
      return
    }
    let path = resolve(root, '.' + decodeURIComponent(url.pathname))
    if (path !== root && !path.startsWith(root + sep)) {
      res.writeHead(404)
      res.end()
      return
    }
    if ((await stat(path)).isDirectory()) path = resolve(path, 'index.html')
    const info = await stat(path)
    res.writeHead(200, {
      'Content-Type': types[extname(path)] || 'application/octet-stream',
      'Content-Length': info.size,
    })
    if (req.method === 'HEAD') res.end()
    else
      createReadStream(path)
        .on('error', () => res.destroy())
        .pipe(res)
  } catch {
    res.writeHead(404)
    res.end()
  }
}).listen(3808, '127.0.0.1')
