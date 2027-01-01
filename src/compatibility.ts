import type { ValidateFunction } from 'ajv/dist/2020.js'
import { object, segment } from './schema.ts'
import type { Schema } from './schema.ts'
import { difference, finite, numeric, only, unresolved } from './domains.ts'
import type { Compile, Difference, Node } from './domains.ts'
import { example, property, zeroExample, type Route } from './probes.ts'
import type { Finding } from './core.ts'

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export const union = (a: Iterable<string>, b: Iterable<string>) => [...new Set([...a, ...b])].sort()
export type Relationship = 'equivalent' | 'widened' | 'narrowed' | 'incomparable' | 'unknown' | 'unsupported'

type Evidence = 'included' | 'unknown' | 'excluded'
function relationship(loss: Evidence, gain: Evidence): Relationship {
  if (loss === 'unknown' || gain === 'unknown') return 'unknown'
  if (loss === 'excluded') return gain === 'excluded' ? 'incomparable' : 'narrowed'
  return gain === 'excluded' ? 'widened' : 'equivalent'
}

function lengthDifference(a: Schema, b: Schema): Difference {
  const min = a.minItems ?? 0
  const max = b.maxItems ?? Infinity
  if (min < (b.minItems ?? 0)) return example(a)
  if ((a.maxItems ?? Infinity) > max) return example({ ...a, minItems: Math.max(min, max + 1) })
}

function describeLength(min = 0, max?: number) {
  return 'minimum ' + min + ', maximum ' + (max ?? 'unbounded')
}

const bounds = ['minimum', 'exclusiveMinimum', 'maximum', 'exclusiveMaximum']
function describeRange(a: Schema, b: Schema, changed: string[]) {
  const key = changed[0]!
  const x = a[key]
  const y = b[key]
  if (changed.length === 1 && typeof x === 'number' && typeof y === 'number') {
    const label = key[0]!.toUpperCase() + key.slice(1)
    return label + (y > x ? ' increased' : ' decreased') + ' from ' + x + ' to ' + y
  }
  const describe = (s: Schema) => [s.type, ...bounds.filter(k => s[k] !== undefined).map(k => k + ' ' + s[k])].join(' ')
  return 'Range changed from ' + describe(a) + ' to ' + describe(b)
}

const presence = (after: boolean) => ({ before: !after, after })

export function compareSchema(tool: string, direction: 'inputSchema' | 'outputSchema',
                              before: Schema, after: Schema, validateA: ValidateFunction,
                              validateB: ValidateFunction, compile: Compile, results: Finding[]) {
  const output = direction === 'outputSchema'
  const start = results.length
  let loss: Evidence = 'included'
  let gain: Evidence = 'included'

  function verify(delta: Difference, route: Route, forward: boolean): Evidence {
    if (!delta) return 'included'
    const built = example(forward ? before : after, route, delta)
    if (!built || built === unresolved) return 'unknown'
    const { value } = built
    return (forward ? validateA(value) && !validateB(value) : validateB(value) && !validateA(value))
      ? 'excluded' : 'unknown'
  }

  function visit(left: Node, right: Node, path: string, route: Route, field?: string) {
    if (same(left, right)) return
    const a = object(left) ? left : {}
    const b = object(right) ? right : {}
    function edit(rule: string, suffix: string, removed: Difference, added: Difference,
                  message: string, details: Partial<Finding> = {}, review = false) {
      const lost = verify(removed, route, true)
      const gained = verify(added, route, false)
      if (lost !== 'included' && loss !== 'excluded') loss = lost
      if (gained !== 'included' && gain !== 'excluded') gain = gained
      const risk = output ? gained : lost
      const severity = review && risk !== 'included' ? 'potentially-breaking'
        : risk === 'excluded' ? 'breaking'
        : lost === 'unknown' || gained === 'unknown' ? 'review'
        : lost === gained ? 'informational' : 'non-breaking'
      const finding: Finding = { tool, rule, path: path + suffix, severity, message, ...details }
      if (severity === 'review') finding.message += ' Full impact is uncertain. Check interacting constraints.'
      if (!output && lost === 'excluded' && rule === 'range-changed' && removed && removed !== unresolved && removed.value === 0) {
        const args = zeroExample(route)
        if (object(args) && validateA(args) && !validateB(args)) finding.counterexample = args
      }
      results.push(finding)
    }

    const changed = union(Object.keys(a), Object.keys(b)).filter(k => !same(a[k], b[k]))
    if (!changed.length && left !== false && right !== false) return
    const suffix = changed.length === 1 ? segment(changed[0]!) : ''
    const simple = !finite(a) && !finite(b) && left !== false && right !== false
    if (simple && a.type === 'array' && b.type === 'array') {
      const lengths = changed.filter(k => k === 'minItems' || k === 'maxItems')
      if (lengths.length) {
        const describe = (s: Schema) => describeLength(s.minItems, s.maxItems)
        edit('items-count-changed', lengths.length === 1 ? segment(lengths[0]!) : '',
          lengthDifference(a, b), lengthDifference(b, a),
          'Array length changed from ' + describe(a) + ' to ' + describe(b) + '. Check batch sizes.')
      }
      if (a.maxItems !== 0 && b.maxItems !== 0) {
        visit(a.items ?? true, b.items ?? true, path + '/items', [...route, null])
      }
      return
    }
    if (simple && a.type === 'object' && b.type === 'object') {
      if ([a, b].some(s => s.minProperties !== undefined || s.maxProperties !== undefined)) {
        edit('constraint-changed', suffix, unresolved, unresolved, 'Property counts may force or exclude fields.')
        return
      }
      const openA = a.additionalProperties !== false
      const openB = b.additionalProperties !== false
      const fields = union(Object.keys(a.properties ?? {}), Object.keys(b.properties ?? {}))
      const oldRequired = new Set(a.required)
      const newRequired = new Set(b.required)
      if (openA !== openB) {
        const names = new Set([...fields, ...oldRequired, ...newRequired])
        let extra = 'extra'
        while (names.has(extra)) extra += '_'
        const probe = example(openA ? a : b, [extra], { value: null })
        edit('additional-properties', '/additionalProperties', openA ? probe : undefined, openB ? probe : undefined,
          openB ? 'Extra fields are now allowed. Check strict readers.' : 'Extra fields are blocked. Check undeclared fields.',
          presence(openB), true)
      }
      for (const name of union(oldRequired, newRequired)) {
        if (oldRequired.has(name) === newRequired.has(name)) continue
        const required = newRequired.has(name)
        const prop = property(b, name)
        const introduced = required && !Object.hasOwn(a.properties ?? {}, name) && Object.hasOwn(b.properties ?? {}, name)
        const newlyAllowed = introduced && !openA && prop !== false ? example(b) : undefined
        let message = 'The explicit requirement was removed.'
        if (output) message = required ? 'Results must include this field.' : 'Results may omit this field. Restore it or update readers.'
        else if (required) message = route.length
          ? 'Supply this field whenever the parent is present or keep it optional.'
          : 'Supply this field on every call or keep it optional during migration.'
        if (required && prop === false) message = 'No value can satisfy this field. Allow a value or remove the requirement.'
        edit(required ? 'required-added' : 'required-removed', '/required',
          required ? example(a) : undefined, required ? newlyAllowed : example(b), message,
          { field: name, ...presence(required), ...(required && object(prop) && typeof prop.type === 'string' && { expectedType: prop.type }) })
      }
      for (const name of fields) {
        const hasA = Object.hasOwn(a.properties ?? {}, name)
        const hasB = Object.hasOwn(b.properties ?? {}, name)
        const sub = '/properties' + segment(name)
        const x = property(a, name)
        const y = property(b, name)
        if (hasA && hasB) {
          visit(x, y, path + sub, [...route, name], name)
          continue
        }
        if (!hasA && newRequired.has(name) && !oldRequired.has(name)) continue
        const removed = difference(x, y, compile)
        const added = difference(y, x, compile)
        edit(hasB ? 'property-added' : 'property-removed', sub,
          removed && example(a, [name], removed), added && example(b, [name], added),
          hasB ? openA ? 'Existing extra values must now satisfy this field. Check their types.'
            : 'A closed object now declares this field. Check strict readers.'
            : openB ? 'The declaration was removed. Extra values are allowed.' : 'This field is now blocked. Check senders.',
          { field: name, ...presence(hasB) }, hasB ? openA : openB)
      }
      return
    }
    if (simple && !numeric(a) && !numeric(b) && !only(a, ['type']) && !only(b, ['type']) &&
        !(a.type === 'string' && b.type === 'string')) {
      edit('constraint-changed', suffix, unresolved, unresolved, 'Inspect the changed constraints.')
      return
    }
    const removed = difference(left, right, compile)
    const added = difference(right, left, compile)
    if (!removed && !added) return
    const advice = output
      ? added ? 'Check existing readers or preserve the old output guarantee.' : 'Results still fit the old contract.'
      : removed ? 'Update affected callers or keep accepting previous values.' : 'Previous inputs remain valid for this rule.'
    if (finite(a) || finite(b)) {
      const rule = a.enum && b.enum && !added ? 'enum-narrowed' : a.enum && b.enum && !removed ? 'enum-expanded' : 'choices-changed'
      edit(rule, suffix, removed, added, 'Scalar choices changed. ' + (output ? 'Check readers for new values.'
        : rule === 'enum-expanded' ? 'All previous choices remain available.' : 'Check callers for excluded values.'), field === undefined ? {} : { field })
    } else if (numeric(a) && numeric(b) && changed.some(k => bounds.includes(k))) {
      edit('range-changed', suffix, removed, added, describeRange(a, b, changed) + '. ' + advice)
    } else if (a.type === 'string' && b.type === 'string' && a.pattern === b.pattern) {
      const describe = (s: Schema) => describeLength(s.minLength, s.maxLength)
      edit('length-changed', suffix, removed, added, 'Length in code points changed from ' + describe(a) + ' to ' + describe(b) + '. ' + advice)
    } else if (only(a, ['type']) && only(b, ['type'])) {
      const describe = (s: Node) => s === false ? 'none' : s === true || !s.type ? 'any' : [s.type].flat().join(' or ')
      edit('type-changed', suffix, removed, added, 'Types changed from ' + describe(left) + ' to ' + describe(right) + '. ' + advice)
    } else {
      edit('constraint-changed', suffix, removed, added, 'Check the changed constraints and affected values.')
    }
  }
  visit(before, after, '/' + direction, [])
  const result = relationship(loss, gain)
  if (result === 'unknown' && !results.slice(start).some(f => f.severity === 'review' || f.severity === 'potentially-breaking')) {
    results.push({ tool, path: '/' + direction, rule: 'incomplete-relationship', severity: 'review',
      message: 'A break is established. Check whether the contracts also differ in the other direction.' })
  }
  return result
}
