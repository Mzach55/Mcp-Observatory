import type { Schema, validators } from './schema.ts'

export type Node = Schema | boolean
export type Compile = ReturnType<typeof validators>['compile']

// A missing difference means proven inclusion. A failed search cannot establish that.
export const unresolved = Symbol('unresolved')
export type Difference = { value: unknown } | typeof unresolved | undefined

export function finite(s: Schema) {
  return s.enum ?? (Object.hasOwn(s, 'const') ? [s.const] : undefined)
}

function types(s: Schema) {
  const values = new Set(Array.isArray(s.type) ? s.type : [s.type])
  if (values.has('number')) values.add('integer')
  return values
}

export function range(s: Schema) {
  let low = Math.max(s.minimum ?? -Infinity, s.exclusiveMinimum ?? -Infinity)
  let high = Math.min(s.maximum ?? Infinity, s.exclusiveMaximum ?? Infinity)
  let openLow = low === s.exclusiveMinimum
  let openHigh = high === s.exclusiveMaximum
  if (s.type === 'integer') {
    low = openLow ? Math.floor(low) + 1 : Math.ceil(low)
    high = openHigh ? Math.ceil(high) - 1 : Math.floor(high)
    openLow = openHigh = false
  }
  return { low, high, openLow, openHigh }
}

function inside(a: Schema, b: Schema) {
  const x = range(a)
  const y = range(b)
  if (b.type === 'integer' && a.type !== 'integer' &&
      !(x.low === x.high && Number.isInteger(x.low))) return false
  return (x.low > y.low || (x.low === y.low && (x.openLow || !y.openLow))) &&
    (x.high < y.high || (x.high === y.high && (x.openHigh || !y.openHigh)))
}

export const numeric = (s: Schema) => s.type === 'integer' || s.type === 'number'
export const only = (s: Schema, keys: string[]) =>
  Object.keys(s).every(key => keys.includes(key))

function subset(a: Schema, b: Schema) {
  if (only(b, [])) return true
  if (only(b, ['type'])) {
    const target = types(b)
    if ([...types(a)].every(type => target.has(type))) return true
  }
  if (finite(b)) return false
  if (numeric(a) && numeric(b)) return inside(a, b)
  if (a.type === 'string' && b.type === 'string') {
    return (a.minLength ?? 0) >= (b.minLength ?? 0) &&
      (a.maxLength ?? Infinity) <= (b.maxLength ?? Infinity) &&
      (b.pattern === undefined || a.pattern === b.pattern)
  }
  return false
}

function* samples(s: Schema) {
  yield* [0, 1, -1, 0.5, null, false, true, '', 'x', [], [0], {}]
  if (numeric(s)) {
    const { low, high } = range(s)
    for (const n of [low, high, low + 1, high - 1, (low + high) / 2, low + 0.5, high - 0.5]) {
      if (Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) yield n
    }
  }
  for (const n of [s.minLength, s.maxLength]) {
    if (n !== undefined && n <= 128) {
      yield 'x'.repeat(n)
      yield 'x'.repeat(n + 1)
    }
  }
}

// Exhaust only finite scalar sets. For other domains the samples can only refute inclusion.
export function difference(a: Node, b: Node, compile: Compile): Difference {
  if (a === false || b === true) return
  const source = a === true ? {} : a
  if (b !== false && subset(source, b)) return
  const values = finite(source)
  const accepts = compile(a)
  const target = compile(b)
  for (const value of values ?? [...samples(source), ...samples(b || {})]) {
    if (accepts(value) && !target(value)) return { value }
  }
  if (!values) return unresolved
}
