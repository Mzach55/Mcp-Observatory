import {
  isCallToolResult, isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse, isSpecType,
} from '@modelcontextprotocol/client'
import { name, normalize, object, type ObjectValue } from './schema.ts'

function only(value: object, fields: string[]) {
  return Object.keys(value).every(key => fields.includes(key))
}

function inputRequired(result: ObjectValue) {
  const { inputRequests, requestState } = result
  if (!only(result, ['resultType', 'inputRequests', 'requestState', '_meta']) ||
      (requestState !== undefined && typeof requestState !== 'string')) return false
  if (inputRequests === undefined) return requestState !== undefined
  if (!object(inputRequests)) return false
  const inputs = Object.values(inputRequests)
  return (inputs.length > 0 || requestState !== undefined) && inputs.every(item =>
    object(item) && name(item.method) && (item.params === undefined || object(item.params)))
}

// The host pairs the messages within one session. Only a status leaves this boundary.
export function executionOutcome(request: unknown, response: unknown) {
  try {
    const sent = normalize(request, 'Request')
    if (!isJSONRPCRequest(sent) || sent.method !== 'tools/call' || !isSpecType.CallToolRequestParams(sent.params) ||
        !name(sent.params.name) || !only(sent.params, ['name', 'arguments', '_meta'])) return 'unsupported'
    if (response === undefined) return 'no-response'

    const reply = normalize(response, 'Response')
    if (isJSONRPCErrorResponse(reply)) return reply.id === sent.id ? 'protocol-error' : 'unmatched'
    if (!isJSONRPCResultResponse(reply)) return 'unsupported'
    if (reply.id !== sent.id) return 'unmatched'
    const { result } = reply
    if (result.resultType === 'input_required') return inputRequired(result) ? 'input-required' : 'unsupported'
    // Only legacy exchanges without per-request versioning may omit the discriminator.
    if (result.resultType === undefined && sent.params._meta?.['io.modelcontextprotocol/protocolVersion'] !== undefined) return 'unsupported'
    if (result.resultType !== undefined && result.resultType !== 'complete') return 'unsupported'
    if (!only(result, ['resultType', 'content', 'structuredContent', 'isError', '_meta']) ||
        !isCallToolResult(result)) return 'unsupported'
    return result.isError ? 'tool-error' : 'reported-success'
  } catch {
    // Input limits and validation errors must not expose message data.
    return 'unsupported'
  }
}
