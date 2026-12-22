export {
  DP_SCHEMA,
  InvalidInputError,
  evaluate,
} from './core.js';
export type {
  Action,
  Approval,
  Decision,
  Effect,
  EffectSource,
  EvaluationResult,
  Input,
  Modal,
  Observation,
  Reason,
  Request,
} from './core.js';
export type {
  DesktopPort,
  DispatchReceipt,
  OpaqueReference,
  Preparation,
  ResolvedTarget,
  Snapshot,
  SnapshotNode,
} from './port.js';
export { ReplayPort } from './replay.js';
export type { ReplayStep } from './replay.js';
export { SnapshotCompactor, compactFull } from './snapshot.js';
export type {
  CompactFailure,
  CompactItem,
  CompactResult,
  CompactSuccess,
} from './snapshot.js';
export { ApprovalError, ApprovalLedger, normalizeTimeout, withDeadline } from './approval.js';
export { NativeActionError, NativeLinuxPort } from './native/adapter.js';
export type { NativeTransport } from './native/adapter.js';
export { AtSpiTransport, NativeBridgeError } from './native/at-spi.js';
export {
  NativeIsolationError,
  checkNativeIsolation,
  probeNativePrerequisites,
} from './native/isolation.js';
export type { NativeIsolationReport, NativePrerequisites } from './native/isolation.js';
export type {
  FocusStatus,
  NativeCapabilities,
  NativeIdentity,
  NativeObservation,
  NativeTargetEvidence,
} from './native/types.js';
export {
  InvalidTransportResponseError,
  nativeObservationFromUnknown,
  observationFromUnknown,
  resolvedTargetFromUnknown,
  snapshotFromUnknown,
} from './native/validation.js';
