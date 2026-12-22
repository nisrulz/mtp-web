import {
  createAbortError,
  UploadDeadlineError,
  uploadTimeLeft,
} from '../internal/timeouts.js';
import {
  decodeUint32List,
  normalizeBytes,
  readUint16,
  readUint32,
} from '../protocol/binary.js';
import { CODE, OBJECT_FORMAT } from '../protocol/codes.js';
import { CONTAINER_HEADER_BYTES } from '../protocol/containers.js';
import { encodeObjectInfo } from '../protocol/datasets.js';
import { MtpResponseError } from '../protocol/response-error.js';
import { writeDataContainer, writeDataContainerIterable } from './data-out.js';

/** @typedef {import('../protocol/response-error.js').MtpResponse} MtpResponse */
/** @typedef {import('../mtp.d.ts').UploadOptions} UploadOptions */
/**
 * @typedef {import('./data-out.js').DataOutput & Pick<
 *   import('../mtp-session.js').default,
 *   'uploadDeadlineMs'|'transferDeadlineMs'|'readTimeoutMs'|'transactionID'|
 *   'transportHealthy'|'buildContainerPacket'|'_command'|'_executeDirect'|
 *   '_executeForDataDirect'|'_getFileNameDirect'|'_log'|'_readResponse'
 * >} UploadSession
 */

const MAX_UPLOAD_PAYLOAD_BYTES = 0xffffffff - CONTAINER_HEADER_BYTES;
const MAX_FILENAME_LENGTH = 254;
const MAX_UPLOAD_NAME_ATTEMPTS = 10;
const ANSWER_TIMEOUT_STEP_BYTES = 4 * 1024 * 1024;
const ANSWER_TIMEOUT_STEP_MS = 1000;

function uploadAnswerTimeoutMs(readTimeoutMs, size) {
  return (
    readTimeoutMs +
    Math.ceil(size / ANSWER_TIMEOUT_STEP_BYTES) * ANSWER_TIMEOUT_STEP_MS
  );
}

function isAsyncIterable(value) {
  return value != null && typeof value[Symbol.asyncIterator] === 'function';
}

function readUploadSize(size) {
  if (!Number.isInteger(size) || size < 0) {
    throw new RangeError('size must be a non-negative integer.');
  }
  return size;
}

function normalizeUploadSource(data, size) {
  if (isAsyncIterable(data)) {
    if (size == null) {
      throw new TypeError('size is required for an AsyncIterable upload.');
    }
    return { size: readUploadSize(size), iterable: data };
  }

  const bytes = normalizeBytes(data);
  const totalSize = size == null ? bytes.byteLength : readUploadSize(size);

  if (totalSize !== bytes.byteLength) {
    throw new RangeError('size must equal the data length.');
  }

  return { size: totalSize, bytes };
}

function validateUploadOptions({ onProgress, signal }) {
  if (onProgress != null && typeof onProgress !== 'function') {
    throw new TypeError('onProgress must be a function.');
  }
  if (
    signal != null &&
    (typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' ||
      typeof signal.removeEventListener !== 'function')
  ) {
    throw new TypeError('signal must be an AbortSignal.');
  }
}

function createProgressReporter(session, onProgress) {
  if (onProgress == null) {
    return undefined;
  }
  return sent => {
    try {
      onProgress(sent);
    } catch (error) {
      session._log('warn', 'upload progress callback failed', { error });
    }
  };
}

function isGeneralError(error) {
  return (
    error instanceof MtpResponseError &&
    error.codeValue === CODE.GENERAL_ERROR.value
  );
}

function splitFilename(filename) {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) {
    return { base: filename, extension: '' };
  }
  return {
    base: filename.slice(0, dot),
    extension: filename.slice(dot),
  };
}

function numberedFilename(filename, number) {
  const { base, extension } = splitFilename(filename);
  const suffix = ` (${number})`;
  const baseLength = Math.max(
    0,
    MAX_FILENAME_LENGTH - extension.length - suffix.length,
  );
  return `${base.slice(0, baseLength)}${suffix}${extension}`;
}

/**
 * Run one upload with the command queue held by the caller.
 * @param {UploadSession} session
 * @param {UploadOptions} options
 */
export async function uploadFile(session, options) {
  session._log('info', 'upload started', {
    filename: options?.filename,
    storageId: options?.storageId,
    parentObjectHandle: options?.parentObjectHandle,
    declaredSize: options?.size,
  });

  try {
    const { handle, filename: finalFilename } = await uploadFileDirect(
      session,
      options,
    );
    session._log('info', 'upload complete', {
      filename: finalFilename,
      handle,
    });
    return handle;
  } catch (error) {
    session._log('error', 'upload failed', {
      filename: options?.filename,
      error,
    });
    throw error;
  }
}

/**
 * @param {UploadSession} session
 * @param {UploadOptions} options
 */
async function uploadFileDirect(session, options) {
  const uploadDeadline = Date.now() + session.uploadDeadlineMs;
  const {
    storageId,
    parentObjectHandle,
    filename,
    data,
    size,
    onProgress,
    signal,
    format = OBJECT_FORMAT.UNDEFINED,
    dateCreated,
    dateModified,
  } = options;
  if (typeof filename !== 'string' || filename.length === 0) {
    throw new TypeError('filename must be a non-empty string.');
  }
  validateUploadOptions({ onProgress, signal });
  const reportProgress = createProgressReporter(session, onProgress);

  const storage = readUint32(storageId, 'storageId');
  const parent = readUint32(parentObjectHandle, 'parentObjectHandle');
  const objectFormat = readUint16(format, 'format');
  const source = normalizeUploadSource(data, size);
  if (source.size > MAX_UPLOAD_PAYLOAD_BYTES) {
    throw new RangeError(
      `Upload size must be at most ${MAX_UPLOAD_PAYLOAD_BYTES} bytes.`,
    );
  }

  session._log('debug', 'upload source ready', {
    size: source.size,
    streaming: Boolean(source.iterable),
  });

  const { response, filename: uploadFilename } = await sendObjectInfoForUpload(
    session,
    {
      storage,
      parent,
      format: objectFormat,
      size: source.size,
      filename,
      dateCreated,
      dateModified,
      signal,
      uploadDeadline,
    },
  );

  if (signal?.aborted) {
    throw createAbortError();
  }

  await sendObject(session, source, {
    signal,
    onProgress: reportProgress,
    uploadDeadline,
  });

  const handle = response.parameters?.[2];
  if (handle) {
    return { handle, filename: uploadFilename };
  }

  return {
    handle: await findUploadedHandleByName(session, {
      storageId: storage,
      parentObjectHandle: parent,
      filename: uploadFilename,
      uploadDeadline,
    }),
    filename: uploadFilename,
  };
}

/**
 * Send SendObjectInfo. If the device rejects a duplicate name with
 * GeneralError, retry as `name (2).ext`, `name (3).ext`, and so on.
 * @param {UploadSession} session
 * @param {object} options
 * @param {number} options.storage
 * @param {number} options.parent
 * @param {number} options.format
 * @param {number} options.size
 * @param {string} options.filename
 * @param {string} [options.dateCreated]
 * @param {string} [options.dateModified]
 * @param {AbortSignal} [options.signal]
 * @param {number} options.uploadDeadline
 * @returns {Promise<{response: MtpResponse, filename: string}>}
 */
async function sendObjectInfoForUpload(
  session,
  {
    storage,
    parent,
    format,
    size,
    filename,
    dateCreated,
    dateModified,
    signal,
    uploadDeadline,
  },
) {
  let uploadFilename = filename;

  for (let attempt = 1; attempt <= MAX_UPLOAD_NAME_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const info = encodeObjectInfo({
      storageId: storage,
      parent,
      format,
      size,
      filename: uploadFilename,
      dateCreated,
      dateModified,
    });

    try {
      const { response } = await session._executeDirect(
        session._command(CODE.SEND_OBJECT_INFO, [storage, parent]),
        { sendData: info, uploadDeadline },
      );
      return { response, filename: uploadFilename };
    } catch (error) {
      if (!isGeneralError(error) || attempt === MAX_UPLOAD_NAME_ATTEMPTS) {
        if (attempt === 1 || error instanceof UploadDeadlineError) {
          throw error;
        }
        throw new Error(
          `Upload failed for "${filename}" after ${attempt} name attempts. ` +
            `The folder may already contain that name. ${error.message}`,
          { cause: error },
        );
      }

      uploadFilename = numberedFilename(filename, attempt + 1);
      session._log('info', 'upload name already exists; retrying', {
        filename: uploadFilename,
        attempt: attempt + 1,
      });
    }
  }

  throw new Error(`Upload failed for "${filename}".`);
}

/**
 * @param {UploadSession} session
 * @param {{size: number, bytes?: Uint8Array, iterable?: AsyncIterable<Uint8Array>}} source
 * @param {import('./data-out.js').UploadStreamOptions} [options]
 */
async function sendObject(
  session,
  source,
  { signal, onProgress, uploadDeadline } = {},
) {
  const transactionID = session.transactionID;

  session._log('debug', 'command', {
    code: CODE.SEND_OBJECT.name,
    transactionID,
    parameters: [],
    expectsData: false,
    sendDataBytes: source.size,
  });

  let sent;
  let iterator;
  let dataPhaseStarted = false;
  try {
    uploadTimeLeft(uploadDeadline);
    await session.write(
      session.buildContainerPacket(session._command(CODE.SEND_OBJECT)),
      uploadDeadline,
    );
    dataPhaseStarted = true;

    iterator = source.iterable?.[Symbol.asyncIterator]();
    const container = { code: CODE.SEND_OBJECT.value, transactionID };
    const options = { signal, onProgress, uploadDeadline };
    sent = source.bytes
      ? await writeDataContainer(session, container, source.bytes, options)
      : await writeDataContainerIterable(
          session,
          container,
          { iterator, size: source.size },
          options,
        );
  } catch (error) {
    if (dataPhaseStarted) {
      session.transportHealthy = false;
    }
    // An iterator can still be waiting for next() when the upload ends.
    Promise.resolve()
      .then(() => iterator?.return?.())
      .catch(() => {});
    throw error;
  }

  if (sent !== source.size) {
    session.transportHealthy = false;
    throw new Error(
      `Upload ended after ${sent} bytes; expected ${source.size} bytes.`,
    );
  }

  // The response timeout starts after the last byte, not before the upload.
  // Devices store large files before they answer, so scale the wait by size.
  const answerTimeoutMs = uploadAnswerTimeoutMs(
    session.readTimeoutMs,
    source.size,
  );
  const response = await session._readResponse(
    transactionID,
    Date.now() + Math.max(session.transferDeadlineMs, answerTimeoutMs),
    CODE.SEND_OBJECT.value,
    uploadDeadline,
    answerTimeoutMs,
  );
  session._log('debug', 'response', {
    code: response.code,
    codeValue: response.codeValue,
    transactionID: response.transactionID,
  });
  if (response.codeValue !== CODE.OK.value) {
    throw new MtpResponseError(response, CODE.SEND_OBJECT.value);
  }

  return response;
}

/**
 * @param {UploadSession} session
 * @param {{storageId: number, parentObjectHandle: number, filename: string, uploadDeadline: number}} options
 */
async function findUploadedHandleByName(
  session,
  { storageId, parentObjectHandle, filename, uploadDeadline },
) {
  const payload = await session._executeForDataDirect(
    CODE.GET_OBJECT_HANDLES,
    [storageId, 0, parentObjectHandle],
    uploadDeadline,
  );

  for (const handle of decodeUint32List(payload)) {
    if (
      (await session._getFileNameDirect(handle, uploadDeadline)) === filename
    ) {
      return handle;
    }
  }

  throw new Error(
    `Uploaded object "${filename}" was not found in the parent folder.`,
  );
}
