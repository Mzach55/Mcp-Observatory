import { InputError } from './schema.ts'

export const fileLimit = 1024 * 1024

export function decodeJson(bytes: Uint8Array, label: string): unknown {
  if (bytes.byteLength > fileLimit) throw new InputError(label + ' exceeds 1 MiB')
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new InputError(label + ' must be a readable UTF-8 JSON file')
  }
}

export function escapeControls(text: string, multiline = false) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
    c => multiline && c === '\n' ? c : '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

export function renderReport(text: string) {
  const output = escapeControls(text, true)
  if (new TextEncoder().encode(output).byteLength > 2 * fileLimit) throw new InputError('Report exceeds 2 MiB')
  return output
}
