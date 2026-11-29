import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    const basePath = path.join(FRONTEND_ROOT, specifier.slice(2))
    for (const candidate of [`${basePath}.ts`, `${basePath}.tsx`, path.join(basePath, 'index.ts')]) {
      if (fs.existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context)
      }
    }
  }
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('/lib/api.ts')) {
    let source = fs.readFileSync(fileURLToPath(url), 'utf8')
    // Node v22 strip-only TS mode rejects TS parameter properties; transform in-memory for testing without altering repo source.
    source = source.replace(
      /constructor\(\s*public status: number,\s*public code: string,\s*message: string,?\s*\)\s*\{\s*super\(message\)\s*\}/,
      'status: number\n  code: string\n  constructor(status: number, code: string, message: string) {\n    super(message)\n    this.status = status\n    this.code = code\n  }',
    )
    return { format: 'module-typescript', shortCircuit: true, source }
  }
  return nextLoad(url, context)
}
