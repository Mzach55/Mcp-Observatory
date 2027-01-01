import { InputError } from '../src/schema.ts'
import { loadComparison, type Sources } from './import.ts'

self.onmessage = async ({ data }: MessageEvent<Sources>) => {
  try {
    self.postMessage(await loadComparison(data))
  } catch (error) {
    self.postMessage({ error: error instanceof InputError ? error.message : 'Could not analyze these files safely.' })
  }
}
