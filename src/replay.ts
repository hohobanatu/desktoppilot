import type { Approval, Effect, Observation, Request } from './core.js';
import type {
  DesktopPort,
  DispatchReceipt,
  OpaqueReference,
  Preparation,
  ResolvedTarget,
  Snapshot,
} from './port.js';

export interface ReplayStep {
  at: number;
  observation: Observation;
  snapshot?: Snapshot;
  effects?: Effect[];
  dispatchError?: boolean;
}

function syntheticSnapshot(observation: Observation): Snapshot {
  return {
    id: `replay-${observation.instance}-${observation.revision}`,
    focused: 'save',
    complete: observation.complete,
    nodes: [
      {
        id: 'save',
        parent: null,
        role: 'button',
        secret: observation.secret,
        focused: observation.focused,
        required: true,
        changed: false,
        removed: false,
      },
    ],
  };
}

export class ReplayPort implements DesktopPort {
  private readonly steps: ReplayStep[];
  private currentIndex = 0;
  private dispatched = false;
  private dispatchIndex = -1;
  private actions = 0;
  private closed = false;

  constructor(steps: readonly ReplayStep[]) {
    if (steps.length === 0) throw new TypeError('Replay requires at least one step');
    this.steps = steps
      .map((step, index) => ({ step, index }))
      .sort((left, right) => left.step.at - right.step.at || left.index - right.index)
      .map(({ step }) => step);
  }

  get actionCount(): number {
    return this.actions;
  }

  get effects(): Effect[] {
    return this.dispatchIndex >= 0 && this.currentIndex > this.dispatchIndex
      ? this.currentStep.effects ?? []
      : [];
  }

  get currentStep(): ReplayStep {
    return this.steps[this.currentIndex] ?? this.steps[0]!;
  }

  async inspect(): Promise<Snapshot> {
    this.assertOpen();
    return this.currentStep.snapshot ?? syntheticSnapshot(this.currentStep.observation);
  }

  async resolve(reference: OpaqueReference): Promise<ResolvedTarget> {
    this.assertOpen();
    const observation = this.currentStep.observation;
    const reliable =
      reference.instance === observation.instance &&
      reference.window === observation.window &&
      reference.document === observation.document &&
      reference.revision === observation.revision;
    return { reference, reliable, matches: reliable ? observation.matches : 0 };
  }

  async prepare(
    request: Request,
    _observation: Observation,
    approval: Approval,
  ): Promise<Preparation> {
    this.assertOpen();
    const fresh = await this.observe();
    const snapshot = await this.inspect();
    const reference: OpaqueReference = {
      id: `${request.target}-${snapshot.id}`,
      task: request.task,
      target: request.target,
      instance: request.instance,
      window: request.window,
      document: request.document,
      revision: request.revision,
      snapshot: snapshot.id,
      secret: fresh.secret,
    };
    return { request, reference, observation: fresh, approval };
  }

  async dispatch(preparation: Preparation): Promise<DispatchReceipt> {
    this.assertOpen();
    if (this.dispatched) throw new Error('Replay dispatch is at-most-once');
    if (this.currentStep.dispatchError === true) throw new Error('Replay dispatch failed');
    this.dispatched = true;
    this.dispatchIndex = this.currentIndex;
    this.actions += 1;
    return {
      task: preparation.request.task,
      operation: preparation.request.operation,
      document: preparation.request.document,
      instance: preparation.request.instance,
      reference: preparation.reference,
      effects: [],
    };
  }

  async waitFor(_receipt: DispatchReceipt, deadline: number): Promise<Observation> {
    this.assertOpen();
    if (!this.dispatched) throw new Error('Cannot wait before dispatch');
    let selected = 0;
    for (let index = 0; index < this.steps.length; index += 1) {
      if (this.steps[index]!.at <= deadline) selected = index;
      else break;
    }
    this.currentIndex = selected;
    return this.currentStep.observation;
  }

  async observe(): Promise<Observation> {
    this.assertOpen();
    return { ...this.currentStep.observation };
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Replay port is closed');
  }
}
