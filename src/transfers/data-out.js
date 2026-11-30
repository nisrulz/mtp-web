import { createAbortError, withUploadDeadline } from '../internal/timeouts.js';
import { normalizeBytes } from '../protocol/binary.js';
import {
  CONTAINER_HEADER_BYTES,
  DATA_BLOCK,
  writeContainerHeader,
} from '../protocol/containers.js';

/**
 * @typedef {object} DataOutput
 * @property {number} writeChunkSize
 * @property {number} uploadSourceTimeoutMs
 * @property {(buffer: ArrayBuffer|Uint8Array, uploadDeadline?: number) => Promise<unknown>} write
 * @property {(length: number, uploadDeadline?: number) => Promise<void>} _endDataPhase
 */

/**
 * @typedef {object} UploadStreamOptions
 * @property {number} [uploadDeadline]
 * @property {AbortSignal} [signal]
 * @property {(sent: number) => void} [onProgress]
 */

function dataContainerHeader(code, transactionID, payloadLength) {
  const header = new Uint8Array(CONTAINER_HEADER_BYTES);
  writeContainerHeader(
    new DataView(header.buffer),
    CONTAINER_HEADER_BYTES + payloadLength,
    DATA_BLOCK,
    code,
    transactionID,
  );
  return header;
}

/**
 * Write one data container from a byte buffer.
 * @param {DataOutput} output
 * @param {{code: number, transactionID: number}} container
 * @param {Uint8Array} bytes
 * @param {UploadStreamOptions} [options]
 */
export async function writeDataContainer(
  output,
  { code, transactionID },
  bytes,
  { signal, onProgress, uploadDeadline } = {},
) {
  const header = dataContainerHeader(code, transactionID, bytes.byteLength);
  let bytesSent = 0;

  if (bytes.byteLength === 0) {
    await output.write(header, uploadDeadline);
  } else {
    if (signal?.aborted) {
      throw createAbortError();
    }

    bytesSent = await writeDataPayload(output, bytes, {
      header,
      signal,
      onProgress,
      uploadDeadline,
    });
  }

  await output._endDataPhase(
    CONTAINER_HEADER_BYTES + bytes.byteLength,
    uploadDeadline,
  );
  return bytesSent;
}

/**
 * @param {DataOutput} output
 * @param {{code: number, transactionID: number}} container
 * @param {{iterator: AsyncIterator<Uint8Array>, size: number}} source
 * @param {UploadStreamOptions} [options]
 */
export async function writeDataContainerIterable(
  output,
  { code, transactionID },
  { iterator, size },
  { signal, onProgress, uploadDeadline } = {},
) {
  let pendingHeader = dataContainerHeader(code, transactionID, size);
  let bytesSent = 0;

  for (;;) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const { value, done } = await waitForUploadChunk(
      iterator,
      signal,
      output.uploadSourceTimeoutMs,
      uploadDeadline,
    );
    if (done) {
      break;
    }

    const chunk = normalizeBytes(value);
    if (chunk.byteLength === 0) {
      continue;
    }
    if (bytesSent + chunk.byteLength > size) {
      throw new RangeError(
        `Upload data exceeds the declared size of ${size} bytes.`,
      );
    }

    bytesSent = await writeDataPayload(output, chunk, {
      header: pendingHeader,
      bytesSent,
      signal,
      onProgress,
      uploadDeadline,
    });
    pendingHeader = undefined;
  }

  if (pendingHeader) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    await output.write(pendingHeader, uploadDeadline);
  }
  if (bytesSent === size) {
    await output._endDataPhase(CONTAINER_HEADER_BYTES + size, uploadDeadline);
  }

  return bytesSent;
}

/**
 * @param {DataOutput} output
 * @param {Uint8Array} payload
 * @param {UploadStreamOptions & {header?: Uint8Array, bytesSent?: number}} options
 */
async function writeDataPayload(
  output,
  payload,
  { header, bytesSent = 0, signal, onProgress, uploadDeadline },
) {
  let offset = 0;

  if (header) {
    // Some devices treat a short transfer that contains only the header
    // as the end of the data phase.
    const firstPayloadLength = Math.min(
      payload.byteLength,
      output.writeChunkSize - CONTAINER_HEADER_BYTES,
    );
    const firstPacket = new Uint8Array(
      CONTAINER_HEADER_BYTES + firstPayloadLength,
    );
    firstPacket.set(header);
    firstPacket.set(
      payload.subarray(0, firstPayloadLength),
      CONTAINER_HEADER_BYTES,
    );
    await output.write(firstPacket, uploadDeadline);
    offset = firstPayloadLength;
    onProgress?.(bytesSent + offset);
  }

  while (offset < payload.byteLength) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const chunkEnd = Math.min(
      offset + output.writeChunkSize,
      payload.byteLength,
    );
    await output.write(payload.subarray(offset, chunkEnd), uploadDeadline);
    offset = chunkEnd;
    onProgress?.(bytesSent + offset);
  }

  return bytesSent + offset;
}

function waitForUploadChunk(iterator, signal, timeoutMs, uploadDeadline) {
  let onAbort;
  return withUploadDeadline(
    () => {
      if (!signal) {
        return iterator.next();
      }
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(createAbortError());
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) {
          onAbort();
        }
      });
      return Promise.race([
        aborted,
        Promise.resolve().then(() => iterator.next()),
      ]);
    },
    timeoutMs,
    'Timed out waiting for data from the upload source.',
    uploadDeadline,
  ).finally(() => {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  });
}
