import { createHash } from 'crypto'
import { createReadStream } from 'fs'

export async function hashFileSha512(path: string): Promise<{ size: number; sha512: string }> {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    let size = 0
    const stream = createReadStream(path)
    stream.on('data', (chunk: string | Buffer) => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += bytes.length
      hash.update(bytes)
    })
    stream.on('error', reject)
    stream.on('end', () => {
      resolve({ size, sha512: hash.digest('base64') })
    })
  })
}
