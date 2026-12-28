// Thin client for a REST API that stores records at /records.
// Set API_BASE_URL and, if the API needs it, API_TOKEN.

export interface RecordData {
  id: string;
  [key: string]: unknown;
}

export type RecordInput = { [key: string]: unknown };

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export class RestClient {
  private baseUrl: string;
  private token?: string;

  constructor(baseUrl = process.env.API_BASE_URL, token = process.env.API_TOKEN) {
    if (!baseUrl) throw new Error('API_BASE_URL is not set');
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token || undefined;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.token) headers.authorization = 'Bearer ' + this.token;
    const res = await fetch(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const detail = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : res.statusText;
      throw new ApiError(method + ' ' + path + ' failed (' + res.status + '): ' + detail, res.status);
    }
    return data as T;
  }

  listRecords(): Promise<RecordData[]> {
    return this.request<RecordData[]>('GET', '/records');
  }

  getRecord(id: string): Promise<RecordData> {
    return this.request<RecordData>('GET', '/records/' + encodeURIComponent(id));
  }

  createRecord(input: RecordInput): Promise<RecordData> {
    return this.request<RecordData>('POST', '/records', input);
  }

  updateRecord(id: string, patch: RecordInput): Promise<RecordData> {
    return this.request<RecordData>('PATCH', '/records/' + encodeURIComponent(id), patch);
  }
}
