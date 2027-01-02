# MCP Observatory

Which saved calls would a new version of an MCP server reject? Compare two tool catalogs and check the same inputs against both. Everything runs locally. The comparison uses no MCP server connection, model, credentials or telemetry.

## Compare local files

Use Node.js 24.12+ and npm. From a fresh checkout run

```sh
npm ci
npm run dev -- --host 127.0.0.1
```

Open the printed URL. **Compare** accepts two [catalogs and an optional saved-call file](#bring-your-own-snapshots). Choose or drop one UTF-8 JSON file per slot, up to 1 MiB each. To try it without preparing files, choose **Load Dispatch example**.

1. Choose **Compare catalogs**. Search for `quote_rate` and expand **Compare values** at the enum change. The candidate dropped `rush`. **Inspect schemas** shows the tool’s declared schemas, including unchanged fields. Previews longer than 16,000 characters are truncated.
2. Choose **View tool calls**, then **storefront**. Call #1 failed the candidate’s enum at `/service`. Switch to **All tools** to see the other rejected call. Baseline issues and unchecked calls have separate outcomes.
3. Choose **Change files**. Replace just the candidate with [revised.json](examples/dispatch/revised.json) and compare again. Both recorded failures disappear. Two findings still need review.
4. **Export JSON** saves the complete version 1 report, even when filters are active. It matches the CLI’s `--json` output for the same inputs.

The browser keeps selections in memory until you clear them, leave Compare or reload. A worker reads and checks the files locally. You can cancel it. If the 15-second time limit expires, try smaller catalogs or run the CLI. A cancelled or failed comparison produces no partial report. Use trusted, sanitized data and read the [privacy limits](#scope-and-limits) before sharing a screen or report.

## Capture a local tool catalog

If you already have files, go straight to [Compare](#compare-local-files) or [diff](#bring-your-own-snapshots). Only the separate snapshot command connects to an MCP endpoint.

Use a **trusted server you control** that is already listening on IPv4 loopback. The commands below assume its MCP endpoint is `http://127.0.0.1:8000/mcp`. Substitute your own port and path. Create the Git-ignored `artifacts` directory first if needed. Run the first command before the change. After updating the server, capture the second version with the same settings and permissions.

```sh
node src/snapshot.ts --url http://127.0.0.1:8000/mcp --out artifacts/before.json --context reader
node src/snapshot.ts --url http://127.0.0.1:8000/mcp --out artifacts/after.json --context reader
node src/cli.ts diff artifacts/before.json artifacts/after.json
```

Open the two files in Compare or add a sanitized calls file to the diff. A successful snapshot exits **0**. Failure exits **2**. Choose a new local `.json` path in a trusted directory on a filesystem that supports hard links. The command writes a temporary file alongside the destination and links it into place only after validation. An existing file always wins.

Use the optional `--context` label to record which permissions or configuration you intended to compare. For example, a tool visible to an admin may disappear for a reader even on the same release. Use a non-sensitive ID of 1–64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. The label is case-sensitive, appears in the file and may remain in shell history. The client never sends it to the server.

When either tool catalog has a label, Compare and diff show an advisory check. The version 1 report adds `contextCheck` with a message and a status of `matching`, `different` or `unknown` (missing or invalid label). Reports omit the label values. Matching labels cannot verify permissions. The check leaves contract findings, call results and exit codes unchanged.

- **Connection.** This first version uses the [TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/v2/) and [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http). It sends one `server/discover` request, then only the selected listing method. The default is `tools/list`. A request for further client input stops the capture. No tool calls, subprocesses, redirects or authentication. Supply the exact `http://127.0.0.1` address with an explicit port and a simple path. Credentials, query strings, fragments, hostnames and remote addresses are rejected. Servers using the older `initialize` handshake need an offline catalog.
- **Completeness.** The client follows [opaque cursors](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination) until the listing finishes. Empty strings are valid cursors. A page error, duplicate tool, catalog validation error or limit violation fails the capture. Allow up to 128 pages, 128 entries, 2 MiB of response bodies in total, 1 MiB of output and 15 seconds for discovery. Press Ctrl+C to cancel. A multi-page listing can still span server changes. Capture while the server is stable.
- **Privacy.** Snapshots preserve the server's tool definitions, including descriptions, schema literals and tool metadata. They can contain sensitive data. Store them outside version control and review them before sharing. The top-level `capture` object records the protocol version, transport, page count and optional context label. It omits endpoint, cursor, timestamps and server instructions. Only `tools` participates in compatibility comparison. Unsupported schema relationships still require review.

### List other server capabilities

Choose one inventory per run with `--kind`. The server must advertise the corresponding capability.

| Kind | Only listing requested | Output array | Exact identity |
| --- | --- | --- | --- |
| `tools` (default) | `tools/list` | `tools` | Tool name |
| `prompts` | `prompts/list` | `prompts` | Prompt name |
| `resources` | `resources/list` | `resources` | Resource URI |
| `templates` | `resources/templates/list` | `resourceTemplates` | URI template |

```sh
node src/snapshot.ts --kind prompts --url http://127.0.0.1:8000/mcp --out artifacts/prompts.json
node src/snapshot.ts --kind resources --url http://127.0.0.1:8000/mcp --out artifacts/resources.json
node src/snapshot.ts --kind templates --url http://127.0.0.1:8000/mcp --out artifacts/templates.json
```

Only tool catalogs work with Compare and diff. [Prompt](https://modelcontextprotocol.io/specification/2026-07-28/server/prompts) inventories include argument declarations. [Resource and template](https://modelcontextprotocol.io/specification/2026-07-28/server/resources) inventories keep locators and selected metadata such as MIME type. The command never renders a prompt, reads a resource or expands a template. These three inventories omit arbitrary extensions, icons, bodies and `_meta`. Names, paths and descriptions can still be sensitive.

As a local policy, duplicate identifiers or duplicate argument names stop capture. The accepted subset starts with a literal `scheme://` and excludes `data:` and `blob:`, user credentials, literal queries and fragments. Common [URI template expressions](https://www.rfc-editor.org/rfc/rfc6570.html) like `notes://local/{id}{?format}` are supported. Locator checks are limited and cannot guarantee that a path or template contains no secrets.

Run `node --test test/discovery.test.ts test/snapshot.test.ts test/sdk.test.ts` to exercise discovery without supplying an endpoint. The tests use their own temporary loopback fixtures, including the official server SDK with JSON and event-stream responses.

## Try a breaking change

```sh
node src/cli.ts diff examples/v1.json examples/v2.json examples/calls.json
```

The example intentionally exits with **1**. Notebook v2 adds a required string field called `workspace` to `read_note`. Calls 1 and 2 pass v1 and fail v2 at `/workspace`. The search still passes. The last call targets a tool that was already missing.

```text
2 of 4 checked calls newly rejected
"read_note"  input incomparable

BREAKING "read_note" required-added "/inputSchema/required" "workspace" string
  Supply this field on every call or keep it optional during migration.
```

Choose **Notebook** in the browser or open `/#notebook`. Expand **Compare schemas**, select the second read, then choose **Add workspace**. The demo checks an edited copy containing `"workspace": "demo"`. A valid request can still ask for a nonexistent note. Only the server could tell you whether that lookup succeeded.

## Which integration needs a fix?

Choose **Dispatch** in the demo or open `/#dispatch` on the local server. The [dispatch fixtures](examples/dispatch/) compare three saved catalogs using the same five calls. Two integrations use the same rate and tracking tools.

```sh
node src/cli.ts diff examples/dispatch/baseline.json examples/dispatch/candidate.json
node src/cli.ts diff examples/dispatch/baseline.json examples/dispatch/candidate.json examples/dispatch/calls.json
node src/cli.ts diff examples/dispatch/baseline.json examples/dispatch/revised.json examples/dispatch/calls.json --json
```

The first run finds a narrower service enum and a new restriction on extra tracking fields. Adding the calls identifies the affected consumer.

| Consumer | Calls | Candidate | Revision |
| --- | --- | --- | --- |
| `storefront` | #1 and #2 | Service choice rejected and extra field blocked | Both valid |
| `night-audit` | #3 and #4 | Both valid | Both valid |
| `night-audit` | #5 | Limit already below the baseline minimum | Still invalid |

**All three commands intentionally exit 2.** The revision restores the service choice and permits a string `reference`. No saved call regresses against the revision, but a different extra field or a non-string reference could still fail. Inspect `summary.review` and `findings` before approving a rollout.

## Find a break without saved calls

The separate batch example in Dispatch raises the minimum integer quantity on each line from 0 to 5.

```sh
node src/cli.ts diff examples/batches/baseline.json examples/batches/candidate.json
```

The CLI exits **1** and points to `/inputSchema/properties/lines/items/properties/quantity/minimum`. The engine generates these arguments and checks both complete input schemas locally.

```json
{"lines":[{"quantity":0}]}
```

The baseline accepts this batch and the candidate rejects it. The example adds **zero** to the saved call count. It identifies no consumer. Reverse the files to see a widening and exit **0**.

## Bring your own snapshots

```sh
node src/cli.ts diff baseline.json candidate.json
node src/cli.ts diff baseline.json candidate.json calls.json --json
```

Each catalog is a complete [tools/list result](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) containing a `tools` array, or the array itself. Extract the result from the JSON-RPC envelope and combine all pages first. Use unique, case-sensitive names and object-shaped input schemas. Compare snapshots taken with the same permissions and configuration.

The optional third file is an ordered JSON array of sanitized call parameters. Supply an explicit empty object for a call with no arguments. The optional top-level `consumer` is a public label in both report formats. Choose an opaque, non-sensitive ID of 1–64 ASCII letters, digits, underscores, hyphens or dots, starting with a letter or digit.

```json
[
  { "consumer": "reader", "name": "read_note", "arguments": { "id": "release" } }
]
```

If any calls are labeled, `summary.affectedConsumers` lists the distinct, case-sensitive labels of newly rejected calls in sorted order. Unlabeled regressions still count toward `summary.affected`. An empty list says nothing about unchecked or unlabeled consumers.

Report version 1 retains `summary`, `findings` and `calls` and adds `relationships`. Each matched tool has an `input` relationship and, if declared on either side, an `output` relationship. Consumers should tolerate new fields and rule IDs. Match the one-based call index to the input array. Findings use JSON Pointer paths relative to a tool. Validation errors use paths relative to arguments and report the first failing keyword. A missing tool counts as a checked lookup. An unsupported input schema leaves the call unchecked. Only a valid baseline followed by rejection counts as a regression.

| Exit | Meaning |
| --- | --- |
| 0 | Completed with no breaking rule, newly rejected call or review item. Baseline issues can still exist. |
| 1 | Breaking rule or newly rejected call. A breaking rule alone suffices even without examples. |
| 2 | Review required, including potentially breaking findings, or invalid input. Takes precedence over 1. A completed review emits a report. Invalid input emits a diagnostic on stderr. |

## Read the result

A relationship compares **whole sets of valid values**. A finding describes an edit at a schema pointer. A call describes one saved example. The three can tell different stories.

| Candidate relative to baseline | Meaning | Input policy | Structured output policy |
| --- | --- | --- | --- |
| `equivalent` | Both sets include each other | Compatible | Compatible |
| `widened` | All old values remain, new ones are possible | Compatible | Can break readers |
| `narrowed` | Only old values remain, some are excluded | Can break callers | Compatible |
| `incomparable` | Each side has values the other rejects | Can break callers | Can break readers |
| `unknown` | Insufficient evidence for both directions | Review | Review |
| `unsupported` | Outside the validation vocabulary | Review, calls unchecked | Review, inputs checked separately |

For inputs, check baseline ⊆ candidate. For [structured results](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), check candidate ⊆ baseline under the assumption that old readers accept every result the old schema allowed. Output schemas can describe arrays and scalar values too. An impossible output schema can satisfy containment vacuously, so also verify that the server can produce a valid result. Introduction or removal requires review. No real output is captured. Neither direction establishes behavior, tool success, protocol correctness or actual reader assumptions.

Notebook is **incomparable**. A request without workspace fails v2. A request with the required literal `"demo"` fails v1 because v1 forbids extra fields. Dispatch keeps the existing review policy for closing objects and typing formerly unrestricted extra fields, even when the set relationship is known. A recovered saved call does not resolve those policy findings.

## Separate execution from input compatibility

A server can accept a request and still fail to complete it. If your Node test already has a single `tools/call` exchange in memory, pass the paired JSON messages to [executionOutcome](src/execution.ts). The helper returns only a status string. It never sends requests, retries calls, logs data or saves a trace.

```js
import { executionOutcome } from './src/execution.ts'

const request = {
  jsonrpc: '2.0', id: 7, method: 'tools/call',
  params: { name: 'search_notes', arguments: { query: 'Friday' } },
}
const reply = {
  jsonrpc: '2.0', id: 7,
  result: { resultType: 'complete', content: [], isError: true },
}
console.log(executionOutcome(request, reply)) // tool-error
```

The synthetic request passes both Notebook schemas. The [tool result](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) above reports an execution failure. A complete tool result with a false or absent `isError` reports `reported-success`. A JSON-RPC error with the matching ID gives `protocol-error`. None of these outcomes changes the offline diff or verifies the returned data.

Pair messages from the same session. The helper checks ID type and value but cannot detect ID reuse across sessions. It reports `unmatched` for an uncorrelated reply, `input-required` for a [nonterminal result](https://modelcontextprotocol.io/specification/2026-07-28/basic) carrying state or input requests, and `no-response` for an undefined reply. A lost response can follow a completed operation. Never assume retrying is safe.

This first version recognizes ordinary single exchanges. Task and follow-up parameters, extra result fields, mixed result types and messages outside the JSON value limits return `unsupported`. A missing `resultType` is accepted only for tool results without per-request version metadata. The helper checks the input request envelope and never processes the requested interaction.

Run `node --test test/execution.test.ts` for the full synthetic example. Keep the original messages private. The host application still owns them.

## Scope and limits

- **Structural rules.** Exact tool names, added and removed tools, informational title and description edits. Recurse through explicitly typed objects and homogeneous arrays, including required fields, boolean additional-property policies, item schemas and length bounds. A nested requirement applies when its parent is present. A typed optional field on an open object may reject existing extra values. Object property-count interactions remain conservative.
- **Value rules.** Compare type sets including simple unions, integer versus number, inclusive and exclusive intervals, Unicode code-point lengths, and scalar enum and const choices filtered through Ajv. Integer-valued numbers count as integers. Comparisons use parsed JavaScript numbers, so decimal rounding can erase distinctions. Avoid precision-sensitive data. Reordering properties, required fields, union types or enum choices does not change results.
- **Evidence.** Inclusion uses sufficient rules or exhaustive finite scalar validation. A search can refute inclusion only with a value checked against both complete schemas. A failed search leaves uncertainty. Search uses fixed samples and boundaries, a small required-field filler and bounded arrays. The optional input finding field `counterexample` contains synthetic arguments only for a verified zero at a changed numeric range with no extra siblings needed. The report omits enum and const literals. No synthetic example is executed or counted as a call.
- **Validation boundary.** Ajv uses the [MCP default JSON Schema 2020-12 dialect](https://modelcontextprotocol.io/specification/2026-07-28/basic). The only allowed pattern is the notebook’s fixed `\S`. Other dialects, references, composition, conditionals, formats, arbitrary patterns, schema-valued additional properties, unevaluated keywords, tuples, contains, uniqueness, multipleOf and unknown keywords require review. No reference resolution. Some supported combinations can be validated on calls but have unknown relationships. This is a bounded checker with no general satisfiability guarantee.
- **Privacy.** Use synthetic or sanitized local files. Reports omit recorded argument values but include tool names, consumer IDs, field paths, types, bounds, call indices and sometimes a generated example. Treat these as potentially sensitive. The CLI accepts explicit paths to regular files. Choose trusted local storage because OS links and mounted drives can redirect paths. The browser shows filenames locally. Opening a schema preview can reveal literal values and descriptions. Filenames, schema previews and raw calls are excluded from JSON downloads. Compare and diff neither upload files nor invoke tools.
- **Bounds.** Each UTF-8 file is limited to 1 MiB, 20,000 JSON values and 24 nesting levels. Each catalog allows 128 tools. Each schema allows 1,024 values and 128 entries per container. Keys and tool names are limited to 128 UTF-16 units, strings to 8,192, numbers to JavaScript precision and safe integer magnitude. Maximum 1,000 calls, 2,048 findings, 1,024 distinct compiled schemas per comparison and 2 MiB of rendered CLI output or browser report JSON. Use unique JSON keys. These checks reduce resource use and do not provide process isolation. Use trusted snapshots and review [Ajv’s security guidance](https://ajv.js.org/security.html) before accepting untrusted schemas.

## Develop

```sh
npm test
npm run build
npm run test:browser
```

The default browser check uses installed Chrome. It starts a temporary loopback preview on a free port and checks the production build against the CLI. The checks exercise file selection, drag and drop, cancellation, malformed input, filtering and an actual JSON download. Compare and both demos run in light and dark themes with keyboard checks at 1440, 820, 390 and 320 pixels. Chrome screenshots go to ignored `artifacts/`. The preview stops on exit.

### Check a Mac with WebKit

Use [macOS 14 or later](https://playwright.dev/docs/intro#system-requirements), Node.js 24.12+ and npm. Open Terminal in a fresh copy of the source folder containing `package.json`. Leave `node_modules` and `dist` on the original computer. No global Playwright installation or Chrome is required.

```sh
npm ci && PLAYWRIGHT_BROWSERS_PATH=0 npm run verify:webkit
```

The command installs locked dependencies, runs the Node tests and production build, downloads the matching [Playwright WebKit](https://playwright.dev/docs/browsers#webkit) build locally under `node_modules` and tests Compare and both demos. The initial setup requires internet access. Playwright runs its own WebKit build. Test Safari separately for Safari-specific behavior.

A successful Mac run prints `darwin arm64` or `darwin x64`, the Node and WebKit versions, and four passing widths ending with `webkit 320 passed`. The tests check all three Dispatch examples for the expected review exit code 2. A passing verification command itself exits 0. Screenshots go to `artifacts/webkit/`.

To repeat just the WebKit checks after setup and a build, run `PLAYWRIGHT_BROWSERS_PATH=0 npm run test:browser -- webkit`. Reinstalling dependencies with `npm ci` removes the local browser. On Windows, set `$env:PLAYWRIGHT_BROWSERS_PATH = '0'` in PowerShell before running `npm run verify:webkit` for the same local installation.

One strict TypeScript package serves the browser and both CLI commands. [Discovery](src/discovery.ts) assembles pages. Only [the snapshot command](src/snapshot.ts) uses the [SDK connection](src/connection.ts). [Schema handling](src/schema.ts) bounds and validates snapshots. [Comparison](src/core.ts) combines [recursive rules](src/compatibility.ts), [value sets](src/domains.ts) and [probe construction](src/probes.ts) without I/O, SDK, UI or clock dependencies. [The CLI](src/cli.ts) handles files, rendering and exit codes. [The browser](web/main.tsx) keeps the fixed [examples](examples/) and runs local imports in a [disposable worker](web/worker.ts). The [importer](web/import.ts) and CLI share [JSON decoding and output limits](src/json.ts). [The report view](web/Report.tsx) filters evidence without rerunning the engine. The dispatch catalogs are hand-authored. The two notebook catalogs came from official TypeScript SDK v2 discovery over in-memory transports. Both used MCP 2025-11-25. The version change belongs to the notebook.

For a new rule, add a failing test with one changed contract, a control and a concrete counterexample. Keep unsupported relationships visible. This is a local development preview. No distribution license has been selected.
