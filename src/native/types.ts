import type { Observation } from '../core.js';

export type FocusStatus = 'safe' | 'no_focus' | 'unknown' | 'unsupported';

export interface FocusEvidence {
  status: FocusStatus;
  detail: string;
  windowId?: string;
  widgetId?: string;
}

export interface NativeIdentity {
  app: string;
  instance: string;
  pid: number;
  processStartedAt: number;
  window: string;
  windowId: string;
  document: string;
  documentId: string;
  revision: number;
}

export interface NativeTargetEvidence {
  id: string;
  visible: boolean | null;
  enabled: boolean | null;
  sensitive: boolean | null;
  showing: boolean | null;
  secret: boolean;
  matches: number;
}

export interface NativeCapabilities {
  desktop: boolean;
  focusedObjectApi: boolean;
  processIdApi: boolean;
  stateSets: boolean;
  stateConstants: boolean;
  eventListeners: boolean;
}

export interface NativeObservation {
  observation: Observation | null;
  focus: FocusEvidence;
  identity: NativeIdentity | null;
  target: NativeTargetEvidence | null;
  capabilities: NativeCapabilities;
  issues: string[];
}

export interface FixtureIdentity {
  instance: string;
  pid: number;
  processStartedAt: number;
}
