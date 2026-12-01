# CodeGraph MCP Proxy

Connect an MCP client to CodeGraph through one npx command. Search indexed code and call paths, check index health, rebuild or sync indexes, and inspect affected tests and circular imports from the same tool connection.

The proxy exposes the official [`@colbymchenry/codegraph`](https://github.com/colbymchenry/codegraph) tools and adds project maintenance tools when upstream does not already supply them. It starts CodeGraph when needed, shares discovery metadata between client processes, and closes its owned processes after inactivity.

## Connect your MCP client

Requires Node.js 22+ and npm/npx. Add this server to your client's MCP configuration:

```json
{
  "mcpServers": {
    "codegraph": {
      "command": "npx",
      "args": ["-y", "--prefer-online", "mcp-codegraph-proxy@latest"]
    }
  }
}
```

The upstream package supplies its platform runtime. Registry connectivity is needed to check versions and fetch uncached packages. The proxy requires no external API key or paid service.

Explore an indexed project with the official tool and its original arguments:

```js
codegraph_explore({ projectPath: "/path/to/project", query: "AuthService login" })
```

## Maintain project indexes

Check an index from a source directory, including a subdirectory of the indexed project:

```js
codegraph_status({ projectPath: "/path/to/project/application/src" })
```

Status finds the nearest initialized index and returns its `indexPath`, source root as `projectPath`, health, counts, pending changes and extraction versions. If no index is found, it reports `initialized: false`.

Initialize a new project explicitly:

```js
codegraph_init({ projectPath: "/path/to/project" })
```

Initialization runs the official `init --yes` in exactly that directory, using upstream defaults, including any project Git sync hooks required by upstream. Indexes are created only when requested.

Use the absolute `indexPath` returned by status for maintenance and analysis:

```js
codegraph_index({ indexPath: "/path/to/project/.codegraph" })
codegraph_sync({ indexPath: "/path/to/project/.codegraph" })
codegraph_affected({ indexPath: "/path/to/project/.codegraph", files: ["application/src/auth.js"], depth: 5, filter: "*.test.js", crossTier: false })
codegraph_cycles({ indexPath: "/path/to/project/.codegraph" })
```

| Tool | Purpose |
| --- | --- |
| `codegraph_index` | Rebuild the whole selected index, including after an upstream extraction change |
| `codegraph_sync` | Incrementally update changed files in the selected index |
| `codegraph_affected` | Find affected tests without running them |
| `codegraph_cycles` | Report circular imports |

These four supplementary tools require the index directory itself, rather than the database file or source directory. They validate that exact index before execution. `affected.files` is relative to the source root returned by status; deleted files are accepted. A cycle report with findings is a successful tool result even when the CLI uses exit code 1.

Results include the upstream version, CLI exit code and bounded output. Maintenance waits for this worker's active reads and coordinates updates with CodeGraph, releasing local fallback readers when needed. Independent clients retain their own upstream locking and ownership.

The native tool catalog is discovered at runtime. Native definitions and execution take precedence if upstream supplies a tool with the same name as a supplement. Native schemas retain their original arguments. Since version 0.4.0, the four supplementary tools above use `indexPath`; supplementary `init` and `status` use `projectPath`.

Custom index directory names follow upstream's `CODEGRAPH_DIR` configuration. Status and later operations must use the same configuration. An index directory must remain associated with its source root.

## Updates and idle behavior

When started through npx, each new worker resolves the current `mcp-codegraph-proxy@latest` and official `@colbymchenry/codegraph@latest`. Running processes keep their loaded versions. Later workers pick up published updates; reconnect MCP to update the adapter itself.

Discovery metadata is shared for ten minutes. Warm discovery can finish without starting CodeGraph. Backend discovery retains the worker for one minute; real operations retain it for 30 minutes after completion. Active requests prevent idle shutdown. A later request starts a new worker when needed. Failed operations are returned without automatic replay.

CodeGraph uses its shared daemon by default so multiple MCP connections can use the same project index. Upstream configuration is inherited, including an explicit `CODEGRAPH_NO_DAEMON=1`; that opt-out permits only one direct writer per indexed project.

The proxy closes its owned process trees on disconnect or idle expiry. On Windows, this can also close a shared daemon started by that connection. Current CodeGraph can continue another connected session in-process after losing its daemon. An independent daemon uses CodeGraph's own idle shutdown, normally five minutes after the last client disconnects.

Closing an idle process or closing after a completed response produces no tool warning. If a connection ends before a tool result arrives, that call returns an error asking the caller to check the index with `codegraph_status` before retrying. The MCP connection stays available for subsequent calls. The wrapper does not automatically replay the interrupted operation.

## Configuration

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `CG_PROXY_RUNNER` | automatic | `local` or `latest` worker |
| `CG_PROXY_IDLE_MS` | `1800000` | Retention after real work; 0 disables idle expiry |
| `CG_PROXY_DISCOVERY_IDLE_MS` | `60000` | Retention after backend discovery |
| `CG_PROXY_DISCOVERY_CACHE_MS` | `600000` | Discovery cache lifetime from a successful write; 0 disables cache |
| `CG_PROXY_CACHE_IGNORE_ENV` | empty | Additional comma-separated names excluded from the cache key; execution environment is preserved |
| `CG_PROXY_STARTUP_MS` | `180000` | Registry resolution and startup timeout |
| `CG_PROXY_DIAGNOSTICS` | off | Set `1` for lifecycle metadata on stderr |

Upstream configuration is inherited without forcing daemon opt-out. stdout contains MCP messages only.

For local troubleshooting, each MCP adapter startup appends its original environment to `mcp-codegraph-proxy/discovery/env-startup.jsonl` in the user's temporary directory. This file can contain credentials. Keep it local. A failed diagnostic write does not affect startup.

MIT licensed.
