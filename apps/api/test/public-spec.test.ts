import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { publicSpec, publicSpecFile } from '../scripts/public-openapi.js'
import { createApp } from '../src/app.js'
import { LocalStore } from '../src/store.js'

test('public OpenAPI file matches publishing schemas and mounted routes', () => {
  const spec = JSON.parse(readFileSync(publicSpecFile, 'utf8'))
  assert.deepEqual(spec, JSON.parse(JSON.stringify(publicSpec)))
  const store = new LocalStore()
  try {
    const routes = new Set(createApp(store).routes.map(route =>
      route.method + ' ' + route.path.replace(/:(\w+)/g, '{$1}')))
    for (const [path, methods] of Object.entries(publicSpec.paths)) {
      for (const method of Object.keys(methods).filter(key => key !== 'parameters')) {
        assert.ok(routes.has(method.toUpperCase()+' '+path), method+' '+path+' must exist in the application')
      }
    }
  } finally {
    store.close()
  }
})
