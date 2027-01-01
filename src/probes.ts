import { finite, numeric, range, unresolved } from './domains.ts'
import type { Difference, Node } from './domains.ts'
import type { Schema } from './schema.ts'

// null denotes an array item. Strings are literal property names, including "0".
export type Route = (string | null)[]

export function property(s: Schema, key: string): Node {
  return s.properties && Object.hasOwn(s.properties, key) ? s.properties[key]! : s.additionalProperties ?? true
}

// Fill required siblings only. Bound total work even when nested minItems multiply.
export function example(schema: Node, route: Route = [], leaf?: Difference): Difference {
  let budget = 128
  function build(node: Node, depth: number): unknown {
    if (--budget < 0) return unresolved
    if (depth === route.length && leaf) return leaf === unresolved ? unresolved : leaf.value
    if (node === false) return unresolved
    if (node === true) return null
    const values = finite(node)
    if (values) return values.length ? values[0] : unresolved
    const key = route[depth]
    if (node.type === 'object') {
      const names = new Set(node.required)
      if (typeof key === 'string') names.add(key)
      const entries = []
      for (const name of names) {
        const value = build(property(node, name), key === name ? depth + 1 : Infinity)
        if (value === unresolved) return unresolved
        entries.push([name, value])
      }
      return Object.fromEntries(entries)
    }
    if (node.type === 'array') {
      const length = Math.max(node.minItems ?? 0, key === null ? 1 : 0)
      if (length > 8) return unresolved
      const items = []
      for (let i = 0; i < length; i++) {
        const value = build(node.items ?? true, i === 0 ? depth + 1 : Infinity)
        if (value === unresolved) return unresolved
        items.push(value)
      }
      return items
    }
    if (numeric(node)) {
      const { low, high, openLow, openHigh } = range(node)
      return Math.min(high - Number(openHigh), Math.max(0, low + Number(openLow)))
    }
    if (node.type === 'string') {
      const length = Math.max(node.minLength ?? 0, node.pattern ? 1 : 0)
      return length <= 128 ? 'x'.repeat(length) : unresolved
    }
    return node.type === 'boolean' ? false : null
  }
  const value = build(schema, 0)
  return value === unresolved ? unresolved : { value }
}

// Only publish a fixed zero and its enclosing path. Never serialize generated siblings or schema literals.
export function zeroExample(route: Route) {
  return route.reduceRight<unknown>((value, key) => key === null ? [value] : { [key]: value }, 0)
}
