import { withTimeout } from '../internal/timeouts.js';
import {
  MAX_EVENT_CONTAINER_BYTES,
  parseInterruptEvent,
} from '../protocol/containers.js';

const EVENT_CONNECTION_CHANGED =
  'The MTP device connection changed while waiting for an event.';

/** @typedef {PromiseSettledResult<ReturnType<typeof parseInterruptEvent>>} InterruptReadResult */
/**
 * @typedef {object} PendingInterruptRead
 * @property {InterruptReadResult|null} result
 * @property {((result: InterruptReadResult) => void)|null} notify
 */

/** Manage the single outstanding USB interrupt read for a connection. */
export class InterruptEvents {
  /** @type {PendingInterruptRead|null} */
  #pendingRead = null;
  #transferIn;
  #getMaxContainerLength;

  /**
   * @param {object} options
   * @param {(endpointNumber: number, byteLength: number) => Promise<USBInTransferResult>} options.transferIn
   * @param {() => number} options.getMaxContainerLength
   */
  constructor({ transferIn, getMaxContainerLength }) {
    this.#transferIn = transferIn;
    this.#getMaxContainerLength = getMaxContainerLength;
  }

  /**
   * Wait for one event from the interrupt endpoint.
   * @param {number} endpointNumber
   * @param {number} timeoutMs
   */
  async wait(endpointNumber, timeoutMs) {
    const pending = this.#pendingRead ?? this.#startRead(endpointNumber);
    if (pending.notify) {
      throw new Error('This connection is already waiting for an MTP event.');
    }

    try {
      const result =
        pending.result ??
        (await withTimeout(
          new Promise(resolve => {
            pending.notify = resolve;
          }),
          timeoutMs,
          'Timed out waiting for an MTP event.',
        ));

      if (this.#pendingRead !== pending) {
        throw new Error(EVENT_CONNECTION_CHANGED);
      }
      this.#pendingRead = null;
      if (result.status === 'rejected') {
        throw result.reason;
      }
      return result.value;
    } finally {
      // The USB read stays pending after a timeout. Release only this waiter.
      pending.notify = null;
    }
  }

  /** @param {number} endpointNumber */
  #startRead(endpointNumber) {
    /** @type {PendingInterruptRead} */
    const pending = { result: null, notify: null };
    this.#pendingRead = pending;
    /** @param {InterruptReadResult} result */
    const complete = result => {
      if (this.#pendingRead === pending) {
        pending.result = result;
        pending.notify?.(result);
      }
    };

    const transfer = async () => {
      const result = await this.#transferIn(
        endpointNumber,
        MAX_EVENT_CONTAINER_BYTES,
      );
      if (result?.status && result.status !== 'ok') {
        throw new Error(
          `USB event transfer failed with status "${result.status}".`,
        );
      }
      return parseInterruptEvent(result?.data, this.#getMaxContainerLength());
    };
    transfer().then(
      value => complete({ status: 'fulfilled', value }),
      reason => complete({ status: 'rejected', reason }),
    );
    return pending;
  }

  /** Release any waiter and ignore its pending USB read. */
  discard() {
    const pending = this.#pendingRead;
    this.#pendingRead = null;
    pending?.notify?.({
      status: 'rejected',
      reason: new Error(EVENT_CONNECTION_CHANGED),
    });
  }
}
