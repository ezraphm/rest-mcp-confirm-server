#!/usr/bin/env node
// MCP server that exposes a REST API with four tools.
// Reads run right away. Writes return a preview and a one-time confirm_token first,
// and only run when called again with that token and the same input.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { RestClient, type RecordInput } from './client.js';
import { ConfirmationStore, ConfirmError, describeCreate, describeUpdate, type PendingAction } from './confirm.js';

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

function text(value: unknown, isError = false): ToolResult {
  const body = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return isError ? { content: [{ type: 'text', text: body }], isError: true } : { content: [{ type: 'text', text: body }] };
}

const fields = z.record(z.string(), z.unknown());

export function createServer(client: RestClient, confirmations = new ConfirmationStore()) {
  const server = new McpServer({ name: 'rest-mcp-confirm-server', version: '1.0.0' });

  server.registerTool(
    'list_records',
    {
      title: 'List records',
      description: 'List all records. Read-only.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const records = await client.listRecords();
        return text({ count: records.length, records });
      } catch (err) {
        return text(String((err as Error).message), true);
      }
    },
  );

  server.registerTool(
    'get_record',
    {
      title: 'Get record',
      description: 'Get one record by id. Read-only.',
      inputSchema: { id: z.string().describe('Record id') },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      try {
        return text(await client.getRecord(id));
      } catch (err) {
        return text(String((err as Error).message), true);
      }
    },
  );

  server.registerTool(
    'create_record',
    {
      title: 'Create record',
      description:
        'Create a record. Without confirm_token this only returns a preview and a one-time confirm_token, and nothing is saved. ' +
        'Call again with the same fields and the confirm_token to create the record.',
      inputSchema: {
        fields: fields.describe('Fields for the new record'),
        confirm_token: z.string().optional().describe('Token from the preview. Leave empty to preview.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ fields: input, confirm_token }) => {
      const action: PendingAction = { kind: 'create', input: input as RecordInput };
      try {
        if (!confirm_token) {
          const { token, expiresAt } = confirmations.issue(action);
          return text(
            describeCreate(input) +
              '\n\nNothing has been saved. To create this record, call create_record again with the same fields and confirm_token "' +
              token +
              '". The token works once and expires at ' +
              expiresAt +
              '.',
          );
        }
        confirmations.consume(confirm_token, action);
        const created = await client.createRecord(input as RecordInput);
        return text({ status: 'created', record: created });
      } catch (err) {
        return text(String((err as Error).message), true);
      }
    },
  );

  server.registerTool(
    'update_record',
    {
      title: 'Update record',
      description:
        'Update fields on a record. Without confirm_token this only returns the current values next to the new ones and a one-time confirm_token, and nothing is changed. ' +
        'Call again with the same id, fields and confirm_token to apply the change.',
      inputSchema: {
        id: z.string().describe('Record id'),
        fields: fields.describe('Fields to change'),
        confirm_token: z.string().optional().describe('Token from the preview. Leave empty to preview.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id, fields: patch, confirm_token }) => {
      try {
        if (!confirm_token) {
          const before = await client.getRecord(id);
          const { text: diff, changes } = describeUpdate(id, before, patch);
          if (changes === 0) return text(diff + '\n\nNothing would change, so no confirm_token was issued.');
          const { token, expiresAt } = confirmations.issue({ kind: 'update', id, patch, before });
          return text(
            diff +
              '\n\nNothing has been changed. To apply this, call update_record again with the same id and fields and confirm_token "' +
              token +
              '". The token works once and expires at ' +
              expiresAt +
              '.',
          );
        }
        // Check the token against the input it was issued for.
        const stored = confirmations.consume(confirm_token, { kind: 'update', id, patch, before: {} });
        if (stored.kind !== 'update') return text('This confirm_token was issued for a different action.', true);
        // If the record changed after the preview, the preview is out of date.
        const current = await client.getRecord(id);
        const stale = Object.keys(patch).some((k) => JSON.stringify(current[k]) !== JSON.stringify(stored.before[k]));
        if (stale) return text('The record changed after the preview. Call update_record again without confirm_token to see the current values.', true);
        const updated = await client.updateRecord(id, patch);
        return text({ status: 'updated', record: updated });
      } catch (err) {
        if (err instanceof ConfirmError) return text(err.message, true);
        return text(String((err as Error).message), true);
      }
    },
  );

  return server;
}

async function main() {
  const client = new RestClient();
  const server = createServer(client);
  await server.connect(new StdioServerTransport());
}

const isEntry = process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href;
if (isEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
