import { expect } from '@playwright/test'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

interface LocalMessage {
  to: string
  subject: string
  text: string
  html?: string
}

export async function findMail(email: string, matches: (message: LocalMessage) => boolean) {
  const directory = join(process.env.AGENTPUBLISH_E2E_DIRECTORY!, 'mail')
  let result: LocalMessage | undefined
  await expect.poll(async () => {
    const files = await readdir(directory).catch((e) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    for (const name of files.filter((name) => name.endsWith('.json'))) {
      const body = await readFile(join(directory, name), 'utf8')
      try {
        const mail = JSON.parse(body) as LocalMessage
        if (mail.to === email && matches(mail)) {
          result = mail
          return true
        }
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e
      }
    }
    return false
  }, { timeout: 25_000 }).toBe(true)
  return result!
}
