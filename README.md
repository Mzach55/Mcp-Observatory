# MCP Observatory

Which saved calls would a new version of an MCP server reject? Compare two tool catalogs and check the same inputs against both. Everything runs locally. No server process, model, credentials or telemetry are involved in the comparison.

## Try a breaking change

Use Node.js 24.12+ and npm. Run these commands from the checkout.

```sh
npm ci
node src/cli.ts diff examples/v1.json examples/v2.json examples/calls.json
```

The example intentionally exits with **1**. Notebook v2 adds a required string field called `workspace` to `read_note`. Calls 1 and 2 pass v1 and fail v2 at `/workspace`. The search still passes. The last call targets a tool that was already missing.

```text
2 of 4 checked calls newly rejected

BREAKING "read_note" required-added "/inputSchema/required" "workspace" string
  Supply this field on every call or keep it optional during migration.
```

Run `npm run dev -- --host 127.0.0.1` and open the printed URL to explore the fictional examples. Expand **Compare schemas**, select the second read, then choose **Add workspace**. The demo checks an edited copy containing `"workspace": "demo"`. A valid request can still ask for a nonexistent note. Only the server could tell you whether that lookup succeeded.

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

Report version 1 contains `summary`, `findings` and `calls`. Match the one-based call index to the input array. Findings use JSON Pointer paths relative to a tool. Validation errors use paths relative to arguments and report the first failing keyword. A missing tool counts as a checked lookup. An unsupported input schema leaves the call unchecked. Only a valid baseline followed by rejection counts as a regression.

| Exit | Meaning |
| --- | --- |
| 0 | Completed with no breaking rule, newly rejected call or review item. Baseline issues can still exist. |
| 1 | Breaking rule or newly rejected call. A breaking rule alone suffices even without examples. |
| 2 | Review required, including potentially breaking findings, or invalid input. Takes precedence over 1. A completed review emits a report. Invalid input emits a diagnostic on stderr. |

## Scope and limits

- **Static policy.** Match exact names. Removal, adding a requirement and removing a declared property from a closed contract are breaking rules for simple schemas. Interacting property-count bounds warrant review. A rename appears as removal and addition. A newly typed optional property on an open object can reject previously valid values. Documentation changes are informational. For simple top-level scalar enums present on both sides, reordering has no effect, a strict subset is breaking and a strict superset is non-breaking. Substitutions, type changes, other interacting constraints and output edits require review.
- **Example evidence.** Ajv checks supported inputs against [JSON Schema 2020-12](https://modelcontextprotocol.io/specification/2026-07-28/basic), the default MCP dialect. This covers object properties, required names, boolean additional-property policy, types, scalar const and enum, numeric and length bounds, array items and the notebook's fixed nonblank pattern. Other dialects, references, composition, arbitrary patterns and unknown keywords trigger review. Output values are never checked.
- **Interpretation.** Rules assume usable baseline contracts. The engine does not prove satisfiability, general schema containment, server behavior or agent success. An unchecked case, an application error and a JSON-RPC error are distinct. Execution errors are outside this report.
- **Privacy.** Use synthetic or sanitized local files. Reports omit argument values but include tool names, consumer IDs, field paths and call indices. Treat these as potentially sensitive. The CLI accepts explicit paths to regular files. Choose trusted local storage because OS links and mounted drives can redirect paths. The demo accepts no file or server input.
- **Bounds.** Each UTF-8 file is limited to 1 MiB, 20,000 JSON values and 24 nesting levels. Each catalog allows 128 tools. Each schema allows 1,024 values and 128 entries per container. Keys and tool names are limited to 128 UTF-16 units, strings to 8,192, numbers to JavaScript precision and safe integer magnitude. Maximum 1,000 calls and 2 MiB rendered output. Use unique JSON keys. These checks reduce resource use and do not provide process isolation.

## Develop

```sh
npm test
npm run build
npm run test:browser
```

The default browser check uses installed Chrome. It starts a temporary loopback preview on a free port and checks the production build against the CLI. Both demos run in light and dark themes with keyboard checks at 1440, 820, 390 and 320 pixels. Chrome screenshots go to ignored `artifacts/`. The preview stops on exit.

### Check a Mac with WebKit

Use [macOS 14 or later](https://playwright.dev/docs/intro#system-requirements), Node.js 24.12+ and npm. Open Terminal in a fresh copy of the source folder containing `package.json`. Leave `node_modules` and `dist` on the original computer. No global Playwright installation or Chrome is required.

```sh
npm ci && PLAYWRIGHT_BROWSERS_PATH=0 npm run verify:webkit
```

The command installs locked dependencies, runs the Node tests and production build, downloads the matching [Playwright WebKit](https://playwright.dev/docs/browsers#webkit) build locally under `node_modules` and tests both demos. The initial setup requires internet access. Playwright runs its own WebKit build. Test Safari separately for Safari-specific behavior.

A successful Mac run prints `darwin arm64` or `darwin x64`, the Node and WebKit versions, and four passing widths ending with `webkit 320 passed`. The tests check all three Dispatch examples for the expected review exit code 2. A passing verification command itself exits 0. Screenshots go to `artifacts/webkit/`.

To repeat just the WebKit checks after setup and a build, run `PLAYWRIGHT_BROWSERS_PATH=0 npm run test:browser -- webkit`. Reinstalling dependencies with `npm ci` removes the local browser. On Windows, set `$env:PLAYWRIGHT_BROWSERS_PATH = '0'` in PowerShell before running `npm run verify:webkit` for the same local installation.

One strict TypeScript package serves both entry points. [Schema handling](src/schema.ts) bounds and validates snapshots. [Comparison](src/core.ts) has no I/O, SDK, UI or clock dependencies. [The CLI](src/cli.ts) handles files, rendering and exit codes. [The React demo](web/main.tsx) imports only the fixed [examples](examples/) and the same comparison engine. The dispatch catalogs are hand-authored. The two notebook catalogs came from official TypeScript SDK v2 discovery over in-memory transports. Both used MCP 2025-11-25. The version change belongs to the notebook.

For a new rule, add a failing test with one changed contract, a control and a concrete counterexample. Keep unsupported relationships visible. This is a local development preview. No distribution license has been selected.
