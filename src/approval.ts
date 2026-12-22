import type { Approval, Request } from './core.js';

export class ApprovalError extends Error {
  readonly code: 'CONSUME_REJECTED' | 'RESERVATION_CONFLICT' | 'DEADLINE_EXCEEDED';

  constructor(code: ApprovalError['code']) {
    super(code);
    this.name = 'ApprovalError';
    this.code = code;
  }
}

interface StoredTicket {
  request: Request;
  approval: Approval;
  revoked: boolean;
}

function cloneRequest(request: Request): Request {
  return { ...request };
}

function sameRequest(left: Request, right: Request): boolean {
  return (
    left.task === right.task &&
    left.app === right.app &&
    left.instance === right.instance &&
    left.window === right.window &&
    left.document === right.document &&
    left.revision === right.revision &&
    left.target === right.target &&
    left.operation === right.operation &&
    left.action === right.action &&
    left.expected === right.expected
  );
}

function requestKey(request: Request): string {
  return JSON.stringify([
    request.task,
    request.app,
    request.instance,
    request.window,
    request.document,
    request.revision,
    request.target,
    request.operation,
    request.action,
    request.expected,
  ]);
}

export class ApprovalLedger {
  private readonly tickets = new WeakMap<Approval, StoredTicket>();
  private readonly byRequest = new Map<string, Set<StoredTicket>>();
  private readonly reservations = new Set<string>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(request: Request, expires: number): Approval {
    if (!Number.isSafeInteger(expires) || expires < 0) throw new TypeError('Invalid expiry');
    const approval: Approval = { request: cloneRequest(request), expires, allow: true, spent: false };
    const stored: StoredTicket = { request: cloneRequest(request), approval, revoked: false };
    this.tickets.set(approval, stored);
    const key = requestKey(request);
    const group = this.byRequest.get(key) ?? new Set<StoredTicket>();
    group.add(stored);
    this.byRequest.set(key, group);
    return approval;
  }

  consume(request: Request, approval: Approval): Approval {
    const stored = this.tickets.get(approval);
    if (
      stored === undefined ||
      stored.revoked ||
      stored.approval.spent ||
      !stored.approval.allow ||
      stored.approval.expires <= this.now() ||
      !sameRequest(stored.request, request) ||
      !sameRequest(approval.request, request)
    ) {
      throw new ApprovalError('CONSUME_REJECTED');
    }
    stored.approval.spent = true;
    return stored.approval;
  }

  revoke(request: Request): number {
    const group = this.byRequest.get(requestKey(request));
    if (group === undefined) return 0;
    let count = 0;
    for (const stored of group) {
      if (!stored.approval.spent && !stored.revoked) {
        stored.revoked = true;
        stored.approval.allow = false;
        count += 1;
      }
    }
    return count;
  }

  reserve(request: Request): () => void {
    const key = requestKey(request);
    if (this.reservations.has(key)) throw new ApprovalError('RESERVATION_CONFLICT');
    this.reservations.add(key);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.reservations.delete(key);
      }
    };
  }

  cancel(request: Request): number {
    const revoked = this.revoke(request);
    this.reservations.delete(requestKey(request));
    return revoked;
  }

  reconcileRestart(instance: string): number {
    let count = 0;
    for (const group of this.byRequest.values()) {
      for (const stored of group) {
        if (stored.request.instance === instance && !stored.approval.spent && !stored.revoked) {
          stored.revoked = true;
          stored.approval.allow = false;
          count += 1;
        }
      }
    }
    for (const key of [...this.reservations]) {
      const request = JSON.parse(key) as unknown[];
      if (request[2] === instance) this.reservations.delete(key);
    }
    return count;
  }

  get reserved(): number {
    return this.reservations.size;
  }
}

export async function withDeadline<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new TypeError('Invalid deadline');
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ApprovalError('DEADLINE_EXCEEDED')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
