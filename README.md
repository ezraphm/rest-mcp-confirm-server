# REST MCP server with write confirmation

An MCP server that lets an AI assistant work with a REST API through four tools. Reading runs right away. Creating or updating a record takes two calls: the first returns a preview and a one-time `confirm_token`, and nothing is saved until the second call sends that token back with the same input.

| Tool | Type | What it does |
|---|---|---|
| `list_records` | read | Lists all records. |
| `get_record` | read | Gets one record by id. |
| `create_record` | write | First call previews the new record and returns a `confirm_token`. Second call with the token creates it. |
| `update_record` | write | First call shows each field's current value next to the new one and returns a `confirm_token`. Second call with the token applies the change. |

## How confirmation works

- A preview does not call any write endpoint on the API.
- The `confirm_token` is tied to the tool and the exact input shown in the preview. If the input changes, the token is rejected.
- A token works once. A second use is rejected.
- A token expires after 5 minutes.
- For updates, if the record changed after the preview, the confirmed call stops and asks for a new preview, so it never overwrites a change the preview did not show.

Example preview from `update_record`:

```
Changes to record rec_1:
  status: "draft" -> "published"

Nothing has been changed. To apply this, call update_record again with the same id and fields and confirm_token "cfm_...". The token works once and expires at ...
```

## Setup

```bash
npm ci
npm run build
```

Needs Node.js 18 or newer.

| Variable | Purpose |
|---|---|
| `API_BASE_URL` | Base URL of the REST API. Required. |
| `API_TOKEN` | Sent as `Authorization: Bearer <token>` if set. |

The server expects these endpoints:

- `GET /records` returns an array of records
- `GET /records/:id` returns one record
- `POST /records` creates a record
- `PATCH /records/:id` updates a record

Each record has an `id`.

## Connect an MCP client

The server talks over stdio. Example client config:

```json
{
  "mcpServers": {
    "records": {
      "command": "node",
      "args": ["/path/to/rest-mcp-confirm-server/dist/src/index.js"],
      "env": {
        "API_BASE_URL": "https://api.example.com"
      }
    }
  }
}
```

Keep `API_TOKEN` in the client's environment settings, not in the repository.

## Tests

```bash
npm test
```

The tests start a small in-memory REST API and connect a real MCP client to the server. They check all four tools, that previews write nothing, that writes only happen with a valid token, that a token cannot be reused, that changed input or an expired token is rejected, and that an update stops if the record changed after the preview.

## Files

- `src/index.ts`: MCP server and the four tools
- `src/confirm.ts`: one-time confirmation tokens and preview text
- `src/client.ts`: REST client
- `test/mock-api.ts`: in-memory REST API for tests
- `test/server.test.ts`: tests
