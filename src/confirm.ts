import { randomBytes } from 'node:crypto';

// Holds write actions that are waiting for confirmation.
// A token is tied to one action and its exact input, can be used once,
// and expires after a short time.

export interface PendingCreate {
  kind: 'create';
  input: Record<string, unknown>;
}

export interface PendingUpdate {
  kind: 'update';
  id: string;
  patch: Record<string, unknown>;
  before: Record<string, unknown>;
}

export type PendingAction = PendingCreate | PendingUpdate;

interface Entry {
  action: PendingAction;
  fingerprint: string;
  expiresAt: number;
}

export class ConfirmError extends Error {}

function fingerprint(action: PendingAction): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]))
        : v;
  // "before" is a snapshot taken at preview time, not part of the caller's input.
  const { before, ...input } = action as PendingAction & { before?: unknown };
  return JSON.stringify(sort(input));
}

export class ConfirmationStore {
  private entries = new Map<string, Entry>();

  constructor(
    private ttlMs = 5 * 60 * 1000,
    private now: () => number = Date.now,
  ) {}

  issue(action: PendingAction): { token: string; expiresAt: string } {
    this.sweep();
    const token = 'cfm_' + randomBytes(12).toString('hex');
    const expiresAt = this.now() + this.ttlMs;
    this.entries.set(token, { action, fingerprint: fingerprint(action), expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  // Returns the stored action and removes the token, so it cannot be used again.
  consume(token: string, action: PendingAction): PendingAction {
    const entry = this.entries.get(token);
    if (!entry) throw new ConfirmError('Unknown or already used confirm_token. Call the tool again without confirm_token to get a new preview.');
    this.entries.delete(token);
    if (entry.expiresAt <= this.now()) throw new ConfirmError('confirm_token has expired. Call the tool again without confirm_token to get a new preview.');
    if (entry.fingerprint !== fingerprint(action)) {
      throw new ConfirmError('The input does not match the preview for this confirm_token. Call the tool again without confirm_token to preview the new input.');
    }
    return entry.action;
  }

  get size(): number {
    this.sweep();
    return this.entries.size;
  }

  private sweep() {
    const t = this.now();
    for (const [token, entry] of this.entries) if (entry.expiresAt <= t) this.entries.delete(token);
  }
}

function show(v: unknown): string {
  return v === undefined ? '(empty)' : JSON.stringify(v);
}

export function describeCreate(input: Record<string, unknown>): string {
  const lines = Object.keys(input).map((k) => '  ' + k + ': ' + show(input[k]));
  return ['New record to create:', ...lines].join('\n');
}

export function describeUpdate(id: string, before: Record<string, unknown>, patch: Record<string, unknown>): { text: string; changes: number } {
  const lines: string[] = [];
  let changes = 0;
  for (const k of Object.keys(patch)) {
    if (JSON.stringify(before[k]) === JSON.stringify(patch[k])) {
      lines.push('  ' + k + ': ' + show(before[k]) + ' (no change)');
    } else {
      changes++;
      lines.push('  ' + k + ': ' + show(before[k]) + ' -> ' + show(patch[k]));
    }
  }
  return { text: ['Changes to record ' + id + ':', ...lines].join('\n'), changes };
}
