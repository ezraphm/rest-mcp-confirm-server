// In-memory REST API used by the tests.
// GET /records, GET /records/:id, POST /records, PATCH /records/:id
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockRecord {
  id: string;
  [key: string]: unknown;
}

export async function startMockApi(seed: MockRecord[] = [], token?: string) {
  const records = new Map<string, MockRecord>(seed.map((r) => [r.id, { ...r }]));
  let next = seed.length + 1;
  const writes: { method: string; path: string; body: unknown }[] = [];

  const server = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (token && req.headers.authorization !== 'Bearer ' + token) return send(401, { error: 'missing or wrong token' });

    const url = new URL(req.url || '/', 'http://localhost');
    const match = url.pathname.match(/^\/records(?:\/([^/]+))?$/);
    if (!match) return send(404, { error: 'not found' });
    const id = match[1] ? decodeURIComponent(match[1]) : undefined;

    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      if (req.method === 'GET' && !id) return send(200, [...records.values()]);
      if (req.method === 'GET' && id) {
        const rec = records.get(id);
        return rec ? send(200, rec) : send(404, { error: 'record ' + id + ' not found' });
      }
      if (req.method === 'POST' && !id) {
        writes.push({ method: 'POST', path: url.pathname, body });
        const rec = { ...body, id: 'rec_' + next++ };
        records.set(rec.id, rec);
        return send(201, rec);
      }
      if (req.method === 'PATCH' && id) {
        const rec = records.get(id);
        if (!rec) return send(404, { error: 'record ' + id + ' not found' });
        writes.push({ method: 'PATCH', path: url.pathname, body });
        const updated = { ...rec, ...body, id };
        records.set(id, updated);
        return send(200, updated);
      }
      send(405, { error: 'method not allowed' });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: 'http://127.0.0.1:' + port,
    writes,
    records,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
