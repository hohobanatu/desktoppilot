import type { Approval, Effect, Observation, Request } from './core.js';

export interface OpaqueReference {
  id: string;
  task: string;
  target?: string;
  instance: string;
  window: string;
  document: string;
  revision: number;
  snapshot: string;
  secret: boolean;
  pid?: number;
  processStartedAt?: number;
  windowId?: string;
  documentId?: string;
  stable?: boolean;
}

export interface SnapshotNode {
  id: string;
  parent: string | null;
  role: string;
  target?: string | null;
  label?: string;
  secret: boolean;
  focused: boolean;
  required: boolean;
  changed: boolean;
  removed: boolean;
  states?: string[];
  visible?: boolean | null;
  enabled?: boolean | null;
  sensitive?: boolean | null;
  showing?: boolean | null;
  stable?: boolean;
  windowId?: string;
  documentId?: string;
  processId?: number;
  processStartedAt?: number;
}

export interface Snapshot {
  id: string;
  nodes: SnapshotNode[];
  focused: string | null;
  complete: boolean;
}

export interface ResolvedTarget {
  reference: OpaqueReference;
  reliable: boolean;
  matches: number;
}

export interface Preparation {
  request: Request;
  reference: OpaqueReference;
  observation: Observation;
  approval: Approval;
}

export interface DispatchReceipt {
  task: string;
  operation: string;
  document: string;
  instance: string;
  reference: OpaqueReference;
  effects: Effect[];
}

export interface DesktopPort {
  inspect(): Promise<Snapshot>;
  resolve(reference: OpaqueReference): Promise<ResolvedTarget>;
  prepare(
    request: Request,
    observation: Observation,
    approval: Approval,
  ): Promise<Preparation>;
  dispatch(preparation: Preparation): Promise<DispatchReceipt>;
  waitFor(receipt: DispatchReceipt, deadline: number): Promise<Observation>;
  observe(): Promise<Observation>;
  close(): Promise<void>;
}
