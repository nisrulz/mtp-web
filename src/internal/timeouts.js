/** Wait for an interval in milliseconds. */
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Settle a promise by the given timeout. */
export function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () =>
        reject(typeof message === 'string' ? new Error(message) : message()),
      ms,
    );
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A total upload deadline expired. */
export class UploadDeadlineError extends Error {
  constructor() {
    super('MTP upload deadline exceeded.');
  }
}

/** Get the remaining time or reject an expired upload. */
export function uploadTimeLeft(deadline = Infinity) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new UploadDeadlineError();
  }
  return remaining;
}

/** Bound an operation by both its own timeout and the upload deadline. */
export async function withUploadDeadline(start, timeoutMs, message, deadline) {
  if (deadline === Infinity) {
    return withTimeout(Promise.resolve().then(start), timeoutMs, message);
  }
  const remaining = uploadTimeLeft(deadline);
  const result = await withTimeout(
    Promise.resolve().then(start),
    Math.min(remaining, timeoutMs),
    remaining <= timeoutMs ? () => new UploadDeadlineError() : message,
  );
  uploadTimeLeft(deadline);
  return result;
}

/** Create an AbortError in runtimes with or without DOMException. */
export function createAbortError() {
  if (typeof DOMException === 'function') {
    return new DOMException('The upload was aborted.', 'AbortError');
  }

  const error = new Error('The upload was aborted.');
  error.name = 'AbortError';
  return error;
}
