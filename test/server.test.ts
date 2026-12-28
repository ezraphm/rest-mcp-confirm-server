import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/index.js';
import { RestClient } from '../src/client.js';
import { ConfirmationStore } from '../src/confirm.js';
import { startMockApi } from './mock-api.js';

type ToolReply = { text: string; isError: boolean };

async function setup(ttlMs?: number) {
  const api = await startMockApi(
    [
      { id: 'rec_1', title: 'Homepage copy', status: 'draft', owner: 'Mai' },
      { id: 'rec_2', title: 'Pricing page', status: 'published', owner: 'Long' },
    ],
    'test-api-token',
  );
  const client = new RestClient(api.url, 'test-api-token');
  const confirmations = ttlMs ? new ConfirmationStore(ttlMs) : new ConfirmationStore();
  const server = createServer(client, confirmations);
  const mcp = new Client({ name: 'test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolReply> => {
    const res = (await mcp.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
    return { text: res.content.map((c) => c.text).join('\n'), isError: Boolean(res.isError) };
  };
  const close = async () => {
    await mcp.close();
    await api.close();
  };
  return { api, mcp, call, close };
}

const tokenFrom = (reply: string) => {
  const m = reply.match(/confirm_token "(cfm_[0-9a-f]+)"/);
  assert.ok(m, 'reply should contain a confirm_token, got: ' + reply);
  return m![1];
};

test('lists the four tools', async () => {
  const t = await setup();
  const { tools } = await t.mcp.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), ['create_record', 'get_record', 'list_records', 'update_record']);
  await t.close();
});

test('list_records returns all records', async () => {
  const t = await setup();
  const r = await t.call('list_records');
  const body = JSON.parse(r.text);
  assert.equal(r.isError, false);
  assert.equal(body.count, 2);
  assert.equal(body.records[0].title, 'Homepage copy');
  assert.equal(t.api.writes.length, 0);
  await t.close();
});

test('get_record returns one record, and reports a missing id', async () => {
  const t = await setup();
  const ok = await t.call('get_record', { id: 'rec_2' });
  assert.equal(JSON.parse(ok.text).title, 'Pricing page');
  const missing = await t.call('get_record', { id: 'rec_99' });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /not found/);
  await t.close();
});

test('create_record previews first and saves nothing', async () => {
  const t = await setup();
  const preview = await t.call('create_record', { fields: { title: 'Blog post', status: 'draft' } });
  console.log('\ncreate preview:\n' + preview.text + '\n');
  assert.equal(preview.isError, false);
  assert.match(preview.text, /New record to create:/);
  assert.match(preview.text, /title: "Blog post"/);
  tokenFrom(preview.text);
  assert.equal(t.api.writes.length, 0, 'preview must not write');
  assert.equal(t.api.records.size, 2);
  await t.close();
});

test('create_record with the confirm_token creates the record once', async () => {
  const t = await setup();
  const fields = { title: 'Blog post', status: 'draft' };
  const token = tokenFrom((await t.call('create_record', { fields })).text);

  const done = await t.call('create_record', { fields, confirm_token: token });
  assert.equal(done.isError, false);
  const created = JSON.parse(done.text);
  assert.equal(created.status, 'created');
  assert.equal(created.record.title, 'Blog post');
  assert.equal(t.api.writes.length, 1);
  assert.equal(t.api.records.size, 3);

  const again = await t.call('create_record', { fields, confirm_token: token });
  assert.equal(again.isError, true);
  assert.match(again.text, /already used/);
  assert.equal(t.api.writes.length, 1, 'reused token must not write');
  await t.close();
});

test('create_record rejects a made-up token and changed input', async () => {
  const t = await setup();
  const fake = await t.call('create_record', { fields: { title: 'X' }, confirm_token: 'cfm_0000' });
  assert.equal(fake.isError, true);

  const token = tokenFrom((await t.call('create_record', { fields: { title: 'X' } })).text);
  const changed = await t.call('create_record', { fields: { title: 'Something else' }, confirm_token: token });
  assert.equal(changed.isError, true);
  assert.match(changed.text, /does not match the preview/);
  assert.equal(t.api.writes.length, 0);
  await t.close();
});

test('create_record rejects an expired token', async () => {
  const t = await setup(30);
  const fields = { title: 'Late' };
  const token = tokenFrom((await t.call('create_record', { fields })).text);
  await new Promise((r) => setTimeout(r, 60));
  const late = await t.call('create_record', { fields, confirm_token: token });
  assert.equal(late.isError, true);
  assert.match(late.text, /expired/);
  assert.equal(t.api.writes.length, 0);
  await t.close();
});

test('update_record shows before and after, and changes nothing', async () => {
  const t = await setup();
  const preview = await t.call('update_record', { id: 'rec_1', fields: { status: 'published' } });
  console.log('\nupdate preview:\n' + preview.text + '\n');
  assert.match(preview.text, /Changes to record rec_1:/);
  assert.match(preview.text, /status: "draft" -> "published"/);
  tokenFrom(preview.text);
  assert.equal(t.api.writes.length, 0);
  assert.equal(t.api.records.get('rec_1')!.status, 'draft');
  await t.close();
});

test('update_record with the confirm_token applies the change once', async () => {
  const t = await setup();
  const args = { id: 'rec_1', fields: { status: 'published' } };
  const token = tokenFrom((await t.call('update_record', args)).text);

  const done = await t.call('update_record', { ...args, confirm_token: token });
  assert.equal(done.isError, false);
  assert.equal(JSON.parse(done.text).record.status, 'published');
  assert.equal(t.api.records.get('rec_1')!.status, 'published');
  assert.equal(t.api.writes.length, 1);

  const again = await t.call('update_record', { ...args, confirm_token: token });
  assert.equal(again.isError, true);
  assert.match(again.text, /already used/);
  assert.equal(t.api.writes.length, 1);
  await t.close();
});

test('a create token cannot be used to confirm an update', async () => {
  const t = await setup();
  const token = tokenFrom((await t.call('create_record', { fields: { id: 'rec_1', status: 'archived' } })).text);
  const misuse = await t.call('update_record', { id: 'rec_1', fields: { id: 'rec_1', status: 'archived' }, confirm_token: token });
  assert.equal(misuse.isError, true);
  assert.equal(t.api.writes.length, 0);
  await t.close();
});

test('update_record stops if the record changed after the preview', async () => {
  const t = await setup();
  const args = { id: 'rec_2', fields: { owner: 'An' } };
  const token = tokenFrom((await t.call('update_record', args)).text);
  t.api.records.set('rec_2', { ...t.api.records.get('rec_2')!, owner: 'Someone else' });
  const done = await t.call('update_record', { ...args, confirm_token: token });
  assert.equal(done.isError, true);
  assert.match(done.text, /changed after the preview/);
  assert.equal(t.api.writes.length, 0);
  await t.close();
});

test('the API token is required by the mock API', async () => {
  const api = await startMockApi([], 'secret');
  const noToken = new RestClient(api.url, '');
  await assert.rejects(() => noToken.listRecords(), /401/);
  await api.close();
});
