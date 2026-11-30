import {
  decodeMtpString,
  decodeUint16List,
  decodeUint32List,
  encodeUint32List,
  normalizeBytes,
  readUint16,
  readUint32,
} from './protocol/binary.js';
import {
  CODE,
  MTP_DATATYPE,
  OBJECT_FORMAT,
  OBJECT_PROPERTY,
  findName,
} from './protocol/codes.js';
import {
  buildContainerPacket,
  parseContainerPacket,
  parseInterruptEvent,
  writeContainerHeader,
  COMMAND_BLOCK,
  CONTAINER_HEADER_BYTES,
  DATA_BLOCK,
  EVENT_BLOCK,
  MAX_EVENT_CONTAINER_BYTES,
  RESPONSE_BLOCK,
} from './protocol/containers.js';
import {
  decodeDeviceInfo,
  decodeObjectInfo,
  decodeStorageInfo,
  encodeObjectInfo,
} from './protocol/datasets.js';
import {
  decodeDevicePropDesc,
  decodeObjectPropDesc,
  decodeObjectPropList,
  decodePropertyValueData,
  encodeObjectPropList,
  encodePropertyValue,
} from './protocol/properties.js';

export { decodeMtpString, encodeMtpString } from './protocol/binary.js';
export {
  DEVICE_PROPERTY,
  EVENT_CODE,
  MTP_DATATYPE,
  OBJECT_FORMAT,
  OBJECT_PROPERTY,
  OBJECT_PROTECTION,
  PROPERTY_FORM,
  PROPERTY_GET_SET,
  STORAGE_ACCESS,
} from './protocol/codes.js';
export {
  buildContainerPacket,
  parseContainerPacket,
} from './protocol/containers.js';
export {
  decodeDeviceInfo,
  decodeObjectInfo,
  encodeMtpDate,
  encodeObjectInfo,
} from './protocol/datasets.js';
export {
  decodeDevicePropDesc,
  decodeObjectPropDesc,
  decodeObjectPropList,
  decodePropertyValueData,
  encodeObjectPropList,
} from './protocol/properties.js';

let usbTransport = null;

/**
 * Set the WebUSB transport used to discover a device. The Node.js entry sets
 * the `usb` shim here. Pass `null` to clear it.
 * @param {{
 *   getDevices: () => Promise<USBDevice[]>,
 *   requestDevice: (options: {
 *     filters: Array<{vendorId: number, productId?: number}>
 *   }) => Promise<USBDevice>
 * }|null} transport
 */
export function setUsbTransport(transport) {
  usbTransport = transport ?? null;
}

/**
 * @typedef {object} NavigatorLike
 * @property {string} [userAgent]
 * @property {{requestDevice?: unknown, getDevices?: unknown}|null} [usb]
 */

const FIREFOX_USER_AGENT = /\b(?:Firefox|FxiOS)\//i;
const SAFARI_USER_AGENT = /\bSafari\//i;
const CHROMIUM_USER_AGENT = /\b(?:Chrome|Chromium|Edg|OPR)\//i;

function isFirefoxOrSafari(userAgent) {
  if (FIREFOX_USER_AGENT.test(userAgent)) {
    return true;
  }
  return (
    SAFARI_USER_AGENT.test(userAgent) && !CHROMIUM_USER_AGENT.test(userAgent)
  );
}

/**
 * Returns true when this browser can use WebUSB for MTP. Firefox and Safari do
 * not implement WebUSB, so they return false.
 * @param {NavigatorLike} [navigatorLike]
 * @returns {boolean}
 */
export function isSupported(navigatorLike = globalThis.navigator) {
  if (!navigatorLike) {
    return false;
  }

  if (isFirefoxOrSafari(navigatorLike.userAgent ?? '')) {
    return false;
  }

  const usb = navigatorLike.usb;
  return Boolean(
    usb &&
    typeof usb.requestDevice === 'function' &&
    typeof usb.getDevices === 'function',
  );
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function withTimeout(promise, ms, message) {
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

class UploadDeadlineError extends Error {
  constructor() {
    super('MTP upload deadline exceeded.');
  }
}

function uploadTimeLeft(deadline = Infinity) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new UploadDeadlineError();
  }
  return remaining;
}

async function withUploadDeadline(start, timeoutMs, message, deadline) {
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

const MAX_UPLOAD_PAYLOAD_BYTES = 0xffffffff - CONTAINER_HEADER_BYTES;
const EVENT_CONNECTION_CHANGED =
  'The MTP device connection changed while waiting for an event.';

/** @typedef {PromiseSettledResult<ReturnType<typeof parseContainerPacket>>} InterruptReadResult */
/**
 * @typedef {object} PendingInterruptRead
 * @property {InterruptReadResult|null} result
 * @property {((result: InterruptReadResult) => void)|null} notify
 */

// Give up instead of hanging forever if the device stops answering.
const DEFAULT_READ_TIMEOUT_MS = 30000;
const READ_IDLE_TIMEOUT_MESSAGE =
  'Timed out waiting for data from the MTP device.';
const TRANSFER_DEADLINE_MESSAGE = 'MTP transfer deadline exceeded.';
const DEFAULT_WRITE_TIMEOUT_MS = 30000;
const DEFAULT_UPLOAD_SOURCE_TIMEOUT_MS = 30000;
const DEFAULT_UPLOAD_DEADLINE_MS = 60 * 60 * 1000;
const DEFAULT_TRANSFER_DEADLINE_MS = 300000;
const DEFAULT_MAX_CONTAINER_LENGTH = 512 * 1024 * 1024;
const DEFAULT_MAX_EVENT_BLOCKS = 100;
const DEFAULT_DOWNLOAD_CHUNK_SIZE = 1024 * 1024;

// Setup and write operations need their own bound. A read has the transfer
// deadline, but opening, claiming or writing can hang without one.
const SETUP_TIMEOUT_MS = 15000;
const USB_CLASS_STILL_IMAGE = 0x06;
const USB_CLASS_VENDOR = 0xff;
const USB_SUBCLASS_ADB = 0x42;
const USB_SUBCLASS_STILL_IMAGE_CAPTURE = 0x01;
const USB_PROTOCOL_PTP = 0x01;
const TRANSPORT_OUT_OF_SYNC =
  'The MTP transport is out of sync after a failed transfer. ' +
  'Reconnect the device before you send another command.';

function mtpInterfaceType(alternate) {
  if (
    alternate.interfaceClass === USB_CLASS_STILL_IMAGE &&
    alternate.interfaceSubclass === USB_SUBCLASS_STILL_IMAGE_CAPTURE &&
    alternate.interfaceProtocol === USB_PROTOCOL_PTP
  ) {
    return 'still-image';
  }
  if (
    alternate.interfaceClass === USB_CLASS_VENDOR &&
    alternate.interfaceSubclass === 0xff &&
    alternate.interfaceProtocol === 0 &&
    alternate.interfaceName === 'MTP'
  ) {
    return 'android';
  }
  return null;
}

function bulkEndpointPair(alternate) {
  const endpoints = alternate.endpoints ?? [];
  const inEndpoint = endpoints.find(
    endpoint => endpoint.direction === 'in' && endpoint.type === 'bulk',
  );
  const outEndpoint = endpoints.find(
    endpoint => endpoint.direction === 'out' && endpoint.type === 'bulk',
  );
  return inEndpoint && outEndpoint ? { inEndpoint, outEndpoint } : null;
}

function operationLabel(operation) {
  return operation == null ? '' : ` for ${findName(CODE, operation)}`;
}

const LOG_LEVELS = Object.freeze({
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
});
const DEFAULT_LOG_LEVEL = 'silent';

function normalizeLogLevel(value) {
  const level = value ?? DEFAULT_LOG_LEVEL;
  if (!(level in LOG_LEVELS)) {
    throw new RangeError(
      `logLevel must be one of ${Object.keys(LOG_LEVELS).join(', ')}.`,
    );
  }
  return level;
}

function createLogger(custom) {
  if (custom) {
    return {
      debug: custom.debug?.bind(custom),
      info: custom.info?.bind(custom),
      warn: custom.warn?.bind(custom),
      error: custom.error?.bind(custom),
    };
  }
  if (typeof globalThis.console === 'undefined') {
    return {};
  }

  const target = globalThis.console;
  return {
    debug: target.debug?.bind(target) ?? target.log?.bind(target),
    info: target.info?.bind(target) ?? target.log?.bind(target),
    warn: target.warn?.bind(target),
    error: target.error?.bind(target),
  };
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) {
    return data;
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

const DEFAULT_WRITE_CHUNK_SIZE = 512;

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

function positiveInteger(value, fallback, name) {
  if (value == null) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
  return value;
}

function partial64Parameters(handle, offset, length, order) {
  const position = BigInt(offset);
  const low = Number(position & 0xffffffffn);
  const high = Number(position >> 32n);
  return order === 'hiFirst'
    ? [handle, high, low, length]
    : [handle, low, high, length];
}

/**
 * @typedef {object} MtpResponse
 * @property {string} code
 * @property {number} codeValue
 * @property {number} transactionID
 * @property {number[]} [parameters]
 */

/** Error thrown when the device answers with a non-OK response code. */
export class MtpResponseError extends Error {
  /**
   * @param {MtpResponse} response Parsed response container.
   * @param {number} [operation] Operation code that caused the response.
   */
  constructor(response, operation) {
    const operationName = operation == null ? null : findName(CODE, operation);
    const codeValue = Number(response.codeValue ?? 0);
    const codeSuffix = Number.isFinite(codeValue)
      ? ` (0x${codeValue.toString(16).padStart(4, '0')})`
      : '';
    const prefix = operationName
      ? `MTP command ${operationName} failed`
      : 'MTP command failed';

    super(`${prefix}: ${response.code ?? 'Unknown response'}${codeSuffix}`);
    this.name = 'MtpResponseError';
    this.code = response.code;
    this.codeValue = response.codeValue;
    this.transactionID = response.transactionID;
    this.operation = operationName;
  }
}

function isPartialOrderError(error) {
  return (
    error instanceof MtpResponseError &&
    (error.codeValue === CODE.PARAMETER_NOT_SUPPORTED.value ||
      error.codeValue === CODE.INVALID_PARAMETER.value)
  );
}

function isGeneralError(error) {
  return (
    error instanceof MtpResponseError &&
    error.codeValue === CODE.GENERAL_ERROR.value
  );
}

const MAX_FILENAME_LENGTH = 255;
const MAX_UPLOAD_NAME_ATTEMPTS = 10;
const ASSOCIATION_TYPE_GENERIC_FOLDER = 0x0001;

function validateObjectName(name) {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0')
  ) {
    throw new TypeError('name must be a single non-empty file or folder name.');
  }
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

function createAbortError() {
  if (typeof DOMException === 'function') {
    return new DOMException('The upload was aborted.', 'AbortError');
  }

  const error = new Error('The upload was aborted.');
  error.name = 'AbortError';
  return error;
}

/** @typedef {import('./protocol/properties.js').DevicePropDesc} DevicePropDesc */
/** @typedef {import('./protocol/properties.js').ObjectPropDesc} ObjectPropDesc */

/**
 * @typedef {object} MtpLogger
 * @property {(message: string, context?: object) => void} [debug]
 * @property {(message: string, context?: object) => void} [info]
 * @property {(message: string, context?: object) => void} [warn]
 * @property {(message: string, context?: object) => void} [error]
 */

/**
 * @typedef {object} MtpOptions
 * @property {number} [maxContainerLength] Largest accepted inbound container.
 * @property {number} [readTimeoutMs] Idle read timeout.
 * @property {number} [writeTimeoutMs] USB OUT write timeout. Default 30000.
 * @property {number} [uploadSourceTimeoutMs] Upload source idle timeout. Default 30000.
 * @property {number} [uploadDeadlineMs] Total upload deadline. Default 3600000.
 * @property {number} [transferDeadlineMs] Total read deadline.
 * @property {number} [maxEventBlocks] Consecutive event blocks allowed.
 * @property {'silent'|'error'|'warn'|'info'|'debug'} [logLevel] Log threshold.
 *   Default `silent`.
 * @property {MtpLogger} [logger] Custom log sink.
 * @property {number} [writeChunkSize] USB OUT payload chunk size. Default 512.
 * @property {boolean} [sendZeroLengthPacket] End aligned data phases with a ZLP.
 */

/**
 * @typedef {object} DownloadStreamOptions
 * @property {number} [chunkSize] Bytes per partial read. Default 1048576.
 */

/**
 * @typedef {object} UploadStreamOptions
 * @property {number} [uploadDeadline]
 * @property {AbortSignal} [signal]
 * @property {(sent: number) => void} [onProgress]
 */

export default class Mtp extends EventTarget {
  /**
   * Returns true when this browser can use WebUSB for MTP.
   * @param {NavigatorLike} [navigatorLike]
   * @returns {boolean}
   */
  static isSupported(navigatorLike = globalThis.navigator) {
    return isSupported(navigatorLike);
  }

  /**
   * @param {number} vendorId
   * @param {number} productId
   * @param {USBDevice} [device]
   * @param {MtpOptions} [options]
   */
  constructor(vendorId, productId, device, options = {}) {
    super();
    const settings = options ?? {};
    this.maxContainerLength = positiveInteger(
      settings.maxContainerLength,
      DEFAULT_MAX_CONTAINER_LENGTH,
      'maxContainerLength',
    );
    if (this.maxContainerLength < CONTAINER_HEADER_BYTES) {
      throw new RangeError('maxContainerLength must be at least 12 bytes.');
    }
    this.readTimeoutMs = positiveInteger(
      settings.readTimeoutMs,
      DEFAULT_READ_TIMEOUT_MS,
      'readTimeoutMs',
    );
    this.writeTimeoutMs = positiveInteger(
      settings.writeTimeoutMs,
      DEFAULT_WRITE_TIMEOUT_MS,
      'writeTimeoutMs',
    );
    this.uploadSourceTimeoutMs = positiveInteger(
      settings.uploadSourceTimeoutMs,
      DEFAULT_UPLOAD_SOURCE_TIMEOUT_MS,
      'uploadSourceTimeoutMs',
    );
    this.uploadDeadlineMs = positiveInteger(
      settings.uploadDeadlineMs,
      DEFAULT_UPLOAD_DEADLINE_MS,
      'uploadDeadlineMs',
    );
    this.transferDeadlineMs = positiveInteger(
      settings.transferDeadlineMs,
      DEFAULT_TRANSFER_DEADLINE_MS,
      'transferDeadlineMs',
    );
    this.maxEventBlocks = positiveInteger(
      settings.maxEventBlocks,
      DEFAULT_MAX_EVENT_BLOCKS,
      'maxEventBlocks',
    );
    this.logLevel = normalizeLogLevel(settings.logLevel);
    this.logger = createLogger(settings.logger);
    this.writeChunkSize = positiveInteger(
      settings.writeChunkSize,
      DEFAULT_WRITE_CHUNK_SIZE,
      'writeChunkSize',
    );
    if (this.writeChunkSize <= CONTAINER_HEADER_BYTES) {
      throw new RangeError('writeChunkSize must be at least 13 bytes.');
    }
    this.sendZeroLengthPacket = Boolean(settings.sendZeroLengthPacket);
    this.state = 'initializing';
    this.transactionID = 0;
    this.device = device ?? null;
    this.usbconfig = null;
    this._interruptInEndpointNumber = null;
    /** @type {PendingInterruptRead|null} */
    this._pendingInterruptRead = null;
    this.sessionOpen = false;
    this._sessionGeneration = 0;
    this.lastError = null;

    // Commands share one transaction stream and one receive buffer. Run them
    // one at a time so two callers cannot interleave transaction IDs.
    this._operationQueue = Promise.resolve();
    this._closing = false;
    this._closePromise = null;
    this._recovering = false;
    this._recoveryPromise = null;
    this.transportHealthy = true;
    this.partialOrder = null;
    this.partialState = 'unknown';

    // Incoming bytes are buffered here because a single USB transfer can
    // contain more than one MTP container (or half of one).
    this._receiveBuffer = new Uint8Array(0);
    this._bufferedByteCount = 0;

    // Attach the rejection handler immediately: consumers use the `error`
    // event, but `ready` stays awaitable for anyone who prefers promises.
    this.ready = this._initialize(vendorId, productId);
    this.ready.catch(error => this._emitError(error));
  }

  async _initialize(vendorId, productId) {
    // The Node.js entry sets the `usb` shim through setUsbTransport(). The
    // browser entry reads WebUSB from the global scope.
    if (this.device == null) {
      const transport = usbTransport ?? globalThis.navigator?.usb;

      if (!transport) {
        throw new Error('WebUSB is not available in this environment.');
      }

      const devices = await transport.getDevices();
      this.device =
        devices.find(
          candidate =>
            (vendorId == null || candidate.vendorId === vendorId) &&
            (productId == null || candidate.productId === productId),
        ) ?? null;

      if (this.device == null) {
        if (vendorId == null) {
          throw new Error(
            'No device available. Pass a USBDevice or a vendorId/productId.',
          );
        }
        const filter = { vendorId };
        if (productId != null) {
          filter.productId = productId;
        }
        this.device = await transport.requestDevice({ filters: [filter] });
      }
    }

    if (this.device == null) {
      throw new Error('No device available.');
    }

    await this._openDevice();

    this.state = 'open';
    this.dispatchEvent(new Event('ready'));
    return this;
  }

  async _openDevice() {
    this._sessionGeneration += 1;
    this._discardInterruptRead();
    this._interruptInEndpointNumber = null;
    this.usbconfig = null;

    // Chromium can report a device as opened while its interface is still
    // claimed by the previous page. Closing first makes reopening reliable.
    if (this.device.opened) {
      await withTimeout(
        this.device.close(),
        SETUP_TIMEOUT_MS,
        'Timed out while closing the MTP device.',
      );
    }
    await withTimeout(
      this.device.open(),
      SETUP_TIMEOUT_MS,
      'Timed out while opening the MTP device.',
    );

    let configuration = await this._selectConfiguration();
    let claimError = await this._claimInterfaces(
      this._findBulkInterfaces(configuration),
    );

    // A stale owner can leave the interface claimed after the device reports
    // that it is open. Reset once and try again before giving up.
    if (this.usbconfig == null && typeof this.device.reset === 'function') {
      try {
        await withTimeout(
          this.device.reset(),
          SETUP_TIMEOUT_MS,
          'Timed out while resetting the MTP device.',
        );
        if (!this.device.opened) {
          await withTimeout(
            this.device.open(),
            SETUP_TIMEOUT_MS,
            'Timed out while reopening the MTP device.',
          );
        }
        configuration = await this._selectConfiguration();
        await this._claimInterfaces(this._findBulkInterfaces(configuration));
      } catch (error) {
        claimError ??= error;
      }
    }

    if (this.usbconfig == null) {
      throw new Error(
        'Unable to claim the MTP interface. Close Photos, Image Capture, ' +
          'Android File Transfer, or ADB, then reconnect the device.',
        { cause: claimError },
      );
    }

    // Kept for backwards compatibility with anyone inspecting device.usbconfig.
    try {
      const deviceWithConfig = /** @type {USBDevice & {usbconfig?: object}} */ (
        this.device
      );
      deviceWithConfig.usbconfig = this.usbconfig;
    } catch {
      // Some WebUSB implementations expose non-extensible device objects.
    }
  }

  /**
   * Reopen the USB transport and start a new MTP session after a transport
   * failure. The same USBDevice must still be connected.
   * @returns {Promise<this>}
   */
  async recover() {
    if (this._recovering) {
      throw new Error('The MTP connection is already recovering.');
    }
    if (this._closing || this.state === 'closed') {
      throw new Error('The MTP instance is closed. Create a new Mtp instance.');
    }
    if (!this.device) {
      throw new Error('The MTP device is not available. Connect it again.');
    }

    this._recovering = true;
    const recovery = this._recoverTransport();
    this._recoveryPromise = recovery;

    try {
      return await recovery;
    } finally {
      this._recovering = false;
      this._recoveryPromise = null;
    }
  }

  async _recoverTransport() {
    await this.ready.catch(() => {});
    await this._operationQueue.catch(() => {});

    if (this._closing) {
      throw new Error('The MTP instance is closing.');
    }

    this.transportHealthy = false;
    this.sessionOpen = false;
    this._clearReceiveBuffer();
    this.transactionID = 0;
    this.partialOrder = null;
    this.partialState = 'unknown';
    this.lastError = null;

    try {
      await this._openDevice();
      this.state = 'open';
      await this._openSessionDirect();
      this.transportHealthy = true;
      return this;
    } catch (error) {
      this.transportHealthy = false;
      throw new Error(
        `Could not recover the MTP connection: ${error.message}`,
        { cause: error },
      );
    }
  }

  /**
   * Reset the USB device directly. Use this after a stalled bulk transfer when
   * the device no longer accepts data. It ends the MTP session.
   */
  async resetUsbDevice() {
    if (!this.device || typeof this.device.reset !== 'function') {
      throw new Error('USB reset is not available for this device.');
    }

    this._sessionGeneration += 1;
    this._log('warn', 'resetting USB device');
    try {
      await withTimeout(
        this.device.reset(),
        SETUP_TIMEOUT_MS,
        'Timed out while resetting the USB device.',
      );
    } catch (error) {
      this._log('error', 'USB device reset failed', { error });
      throw error;
    }

    this.sessionOpen = false;
    this.transportHealthy = false;
    this._sessionGeneration += 1;
    this._clearReceiveBuffer();
    this._discardInterruptRead();
    this._log('info', 'USB device reset complete');
  }

  async _selectConfiguration() {
    const current = this.device.configuration;
    const configurations = this.device.configurations ?? [];
    const candidates = current ? [current, ...configurations] : configurations;
    const target =
      candidates.find(configuration =>
        this._hasMtpInterface(configuration, 'still-image'),
      ) ??
      candidates.find(configuration =>
        this._hasMtpInterface(configuration, 'android'),
      ) ??
      current ??
      configurations[0];

    if (target == null) {
      await withTimeout(
        this.device.selectConfiguration(
          configurations[0]?.configurationValue ?? 1,
        ),
        SETUP_TIMEOUT_MS,
        'Timed out while selecting the MTP configuration.',
      );
      return this.device.configuration;
    }

    if (
      current == null ||
      target.configurationValue !== current.configurationValue
    ) {
      await withTimeout(
        this.device.selectConfiguration(target.configurationValue),
        SETUP_TIMEOUT_MS,
        'Timed out while selecting the MTP configuration.',
      );
    }

    return this.device.configuration ?? target;
  }

  _hasMtpInterface(configuration, interfaceType) {
    return (configuration.interfaces ?? []).some(iface =>
      this._alternates(iface).some(
        alternate =>
          mtpInterfaceType(alternate) === interfaceType &&
          bulkEndpointPair(alternate) != null,
      ),
    );
  }

  _alternates(iface) {
    if (iface.alternates?.length) {
      return iface.alternates;
    }
    return iface.alternate ? [iface.alternate] : [];
  }

  /**
   * Prefer standard still-image interfaces and then named Android MTP
   * interfaces over generic bulk interfaces.
   */
  _findBulkInterfaces(configuration) {
    if (configuration == null) {
      throw new Error('The USB device has no active configuration.');
    }

    const stillImage = [];
    const androidMtp = [];
    const fallback = [];
    let sawAdb = false;

    for (const iface of configuration.interfaces ?? []) {
      for (const alternate of this._alternates(iface)) {
        const endpoints = bulkEndpointPair(alternate);
        if (!endpoints) {
          continue;
        }

        const isAdb =
          alternate.interfaceClass === USB_CLASS_VENDOR &&
          alternate.interfaceSubclass === USB_SUBCLASS_ADB;
        if (isAdb) {
          sawAdb = true;
          continue;
        }

        const { inEndpoint, outEndpoint } = endpoints;
        const interruptIn = alternate.endpoints?.find(
          endpoint =>
            endpoint.direction === 'in' && endpoint.type === 'interrupt',
        );
        const candidate = {
          interfaceNumber: iface.interfaceNumber,
          alternateSetting: alternate.alternateSetting ?? 0,
          outEPnum: outEndpoint.endpointNumber,
          inEPnum: inEndpoint.endpointNumber,
          outPacketSize: outEndpoint.packetSize || 512,
          inPacketSize: inEndpoint.packetSize || 512,
          interruptInEndpointNumber: interruptIn?.endpointNumber,
        };

        const interfaceType = mtpInterfaceType(alternate);
        if (interfaceType === 'still-image') {
          stillImage.push(candidate);
        } else if (interfaceType === 'android') {
          androidMtp.push(candidate);
        } else {
          fallback.push(candidate);
        }
      }
    }

    if (stillImage.length > 0) {
      return stillImage;
    }

    if (androidMtp.length > 0) {
      return androidMtp;
    }

    if (fallback.length > 0) {
      this._log('warn', 'using vendor-specific interface', {
        interfaceNumber: fallback[0].interfaceNumber,
      });
      return fallback;
    }

    if (sawAdb) {
      throw new Error(
        'Only the Android Debug Bridge (ADB) interface is available. ' +
          'Disable USB debugging or close ADB, then reconnect the device.',
      );
    }

    throw new Error(
      'Could not find a usable USB interface with bulk IN/OUT endpoints.',
    );
  }

  async _claimInterfaces(candidates) {
    let lastError = null;

    for (const candidate of candidates) {
      try {
        await withTimeout(
          this.device.claimInterface(candidate.interfaceNumber),
          SETUP_TIMEOUT_MS,
          'Timed out while claiming the MTP interface.',
        );

        if (candidate.alternateSetting !== 0) {
          await withTimeout(
            this.device.selectAlternateInterface(
              candidate.interfaceNumber,
              candidate.alternateSetting,
            ),
            SETUP_TIMEOUT_MS,
            'Timed out while selecting the MTP alternate interface.',
          );
        }

        const { interruptInEndpointNumber, ...usbconfig } = candidate;
        this.usbconfig = usbconfig;
        this._interruptInEndpointNumber = interruptInEndpointNumber ?? null;
        return null;
      } catch (error) {
        lastError = error;
        await withTimeout(
          Promise.resolve().then(() =>
            this.device.releaseInterface(candidate.interfaceNumber),
          ),
          SETUP_TIMEOUT_MS,
          'Timed out while releasing the MTP interface.',
        ).catch(() => {});
      }
    }

    return lastError;
  }

  _emitError(error) {
    this.lastError = error;
    const message = error?.message ?? String(error);

    let event;
    if (typeof ErrorEvent === 'function') {
      event = new ErrorEvent('error', { error, message });
    } else if (typeof CustomEvent === 'function') {
      event = new CustomEvent('error', { detail: error });
    } else {
      // Very old runtimes without CustomEvent still get the event type.
      event = new Event('error');
    }

    this.dispatchEvent(event);
  }

  getName(list, idx) {
    return findName(list, idx);
  }

  /** True until a USB or protocol failure desynchronizes the transport. */
  isTransportHealthy() {
    return this.transportHealthy;
  }

  _log(level, message, context) {
    if (LOG_LEVELS[level] > LOG_LEVELS[this.logLevel]) {
      return;
    }
    const write = this.logger[level];
    if (!write) {
      return;
    }
    try {
      const result = write(`[mtp-web] ${message}`, context);
      if (typeof result?.then === 'function') {
        Promise.resolve(result).catch(() => {});
      }
    } catch {
      // A logging failure must not interrupt a USB transaction.
    }
  }

  setLogLevel(level) {
    this.logLevel = normalizeLogLevel(level);
  }

  getLogLevel() {
    return this.logLevel;
  }

  /**
   * Build a container and advance the transaction ID.
   * @param {{type: number, code: number, payload?: number[]}} container
   */
  buildContainerPacket(container) {
    const packet = buildContainerPacket(this.transactionID, container);
    this.transactionID = (this.transactionID + 1) >>> 0;
    return packet;
  }

  parseContainerPacket(bytes, length) {
    return parseContainerPacket(bytes, length);
  }

  _appendReceivedBytes(chunk) {
    const requiredCapacity = this._bufferedByteCount + chunk.byteLength;
    if (requiredCapacity > this._receiveBuffer.byteLength) {
      let capacity = Math.max(this._receiveBuffer.byteLength, 1024);
      while (capacity < requiredCapacity) {
        capacity *= 2;
      }
      const expandedBuffer = new Uint8Array(capacity);
      expandedBuffer.set(
        this._receiveBuffer.subarray(0, this._bufferedByteCount),
      );
      this._receiveBuffer = expandedBuffer;
    }
    this._receiveBuffer.set(chunk, this._bufferedByteCount);
    this._bufferedByteCount = requiredCapacity;
  }

  _consumeReceivedBytes(byteCount) {
    const bytes = this._receiveBuffer.slice(0, byteCount);
    const remaining = this._bufferedByteCount - byteCount;

    if (remaining === 0) {
      // Release the buffer's capacity; a large read should not pin memory
      // for the rest of the session.
      this._clearReceiveBuffer();
    } else {
      this._receiveBuffer.copyWithin(0, byteCount, this._bufferedByteCount);
      this._bufferedByteCount = remaining;
    }

    return bytes;
  }

  _clearReceiveBuffer() {
    this._receiveBuffer = new Uint8Array(0);
    this._bufferedByteCount = 0;
  }

  async _fillReceiveBuffer(
    requiredByteCount,
    deadline,
    uploadDeadline = Infinity,
  ) {
    if (!this.usbconfig) {
      throw new Error('The MTP device is not ready.');
    }

    const emptyPacketWaitMs = 10;
    const uploadLimitsRead = uploadDeadline <= deadline;
    const readDeadline = Math.min(deadline, uploadDeadline);
    const commandDeadline = uploadLimitsRead ? Infinity : deadline;
    const activeUploadDeadline = uploadLimitsRead ? uploadDeadline : Infinity;
    let emptyPacketCount = 0;

    while (this._bufferedByteCount < requiredByteCount) {
      const remainingCommandTime = commandDeadline - Date.now();
      if (remainingCommandTime <= 0) {
        this.transportHealthy = false;
        this._log('error', 'usb read deadline exceeded', {
          endpoint: this.usbconfig.inEPnum,
          wanted: requiredByteCount,
          buffered: this._bufferedByteCount,
        });
        throw new Error(TRANSFER_DEADLINE_MESSAGE);
      }

      let result;
      try {
        result = await withUploadDeadline(
          () =>
            this.device.transferIn(
              this.usbconfig.inEPnum,
              this.usbconfig.inPacketSize,
            ),
          Math.min(this.readTimeoutMs, remainingCommandTime),
          remainingCommandTime <= this.readTimeoutMs
            ? TRANSFER_DEADLINE_MESSAGE
            : READ_IDLE_TIMEOUT_MESSAGE,
          activeUploadDeadline,
        );
        if (Date.now() >= commandDeadline) {
          throw new Error(TRANSFER_DEADLINE_MESSAGE);
        }
      } catch (error) {
        this.transportHealthy = false;
        this._log('error', 'usb read failed', {
          endpoint: this.usbconfig.inEPnum,
          wanted: requiredByteCount,
          error,
        });
        await this._clearHalt('in', this.usbconfig.inEPnum, error);
        throw error;
      }

      if (result?.status && result.status !== 'ok') {
        this.transportHealthy = false;
        this._log('error', 'usb read status', {
          endpoint: this.usbconfig.inEPnum,
          status: result.status,
        });
        if (result.status === 'stall') {
          await this._clearHalt('in', this.usbconfig.inEPnum);
        }
        throw new Error(`USB transfer failed with status "${result.status}".`);
      }

      if (result?.data && result.data.byteLength > 0) {
        this._log('debug', 'usb read', {
          endpoint: this.usbconfig.inEPnum,
          bytes: result.data.byteLength,
        });
        this._appendReceivedBytes(toUint8Array(result.data));
        emptyPacketCount = 0;
        continue;
      }

      // An empty packet is normal while the device is still preparing data,
      // but a device that never answers should not hang the caller forever.
      emptyPacketCount += 1;
      if (emptyPacketCount * emptyPacketWaitMs >= this.readTimeoutMs) {
        this.transportHealthy = false;
        throw new Error(READ_IDLE_TIMEOUT_MESSAGE);
      }
      await delay(
        Math.min(emptyPacketWaitMs, Math.max(0, readDeadline - Date.now())),
      );
    }
  }

  /** Read exactly one complete MTP container. */
  async read(deadline = Date.now() + this.transferDeadlineMs, uploadDeadline) {
    await this._fillReceiveBuffer(
      CONTAINER_HEADER_BYTES,
      deadline,
      uploadDeadline,
    );

    const header = new DataView(
      this._receiveBuffer.buffer,
      this._receiveBuffer.byteOffset,
      CONTAINER_HEADER_BYTES,
    );
    const containerLength = header.getUint32(0, true);

    if (containerLength < CONTAINER_HEADER_BYTES) {
      this.transportHealthy = false;
      throw new Error(`Invalid MTP container length: ${containerLength}`);
    }
    if (containerLength > this.maxContainerLength) {
      this.transportHealthy = false;
      throw new RangeError(
        `MTP container length ${containerLength} exceeds the limit of ` +
          `${this.maxContainerLength} bytes.`,
      );
    }

    await this._fillReceiveBuffer(containerLength, deadline, uploadDeadline);

    const bytes = this._consumeReceivedBytes(containerLength);
    try {
      return parseContainerPacket(
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        containerLength,
      );
    } catch (error) {
      this.transportHealthy = false;
      throw error;
    }
  }

  async _readNonEventContainer(deadline, uploadDeadline) {
    let skippedEvents = 0;

    for (;;) {
      const container = await this.read(deadline, uploadDeadline);
      if (container.typeValue !== EVENT_BLOCK) {
        return container;
      }

      skippedEvents += 1;
      if (skippedEvents > this.maxEventBlocks) {
        this.transportHealthy = false;
        throw new Error(
          `Too many event blocks from the MTP device ` +
            `(limit ${this.maxEventBlocks}).`,
        );
      }
    }
  }

  /**
   * Read until the data phase of the current operation arrives. Event blocks
   * are ignored; an error response is turned into an exception instead of
   * being silently skipped (which used to leave the stream out of sync). A
   * device may answer OK without a data phase when the dataset is empty, so an
   * OK response is returned to the caller as the whole result.
   */
  async readData(
    deadline = Date.now() + this.transferDeadlineMs,
    operationCode,
    uploadDeadline,
  ) {
    const container = await this._readDataPhase(
      deadline,
      operationCode,
      uploadDeadline,
    );
    if (
      container.typeValue === RESPONSE_BLOCK &&
      container.codeValue !== CODE.OK.value
    ) {
      throw new MtpResponseError(container, operationCode);
    }
    return container;
  }

  async _readDataPhase(deadline, operationCode, uploadDeadline) {
    const container = await this._readNonEventContainer(
      deadline,
      uploadDeadline,
    );
    if (
      container.typeValue === DATA_BLOCK ||
      container.typeValue === RESPONSE_BLOCK
    ) {
      return container;
    }

    this.transportHealthy = false;
    throw new Error(
      `Unexpected MTP container${operationLabel(operationCode)}: ${container.type}`,
    );
  }

  async _readResponse(
    transactionID,
    deadline = Date.now() + this.transferDeadlineMs,
    operationCode,
    uploadDeadline,
  ) {
    const response = await this._readNonEventContainer(
      deadline,
      uploadDeadline,
    );
    if (response.typeValue !== RESPONSE_BLOCK) {
      this.transportHealthy = false;
      throw new Error(
        `Expected a response block, received ${response.type}` +
          `${operationLabel(operationCode)}.`,
      );
    }
    if (response.transactionID !== transactionID) {
      this.transportHealthy = false;
      throw new Error(
        `Unexpected transaction ID ${response.transactionID} ` +
          `(expected ${transactionID})${operationLabel(operationCode)}.`,
      );
    }
    return response;
  }

  /**
   * Read one MTP event container. Use the interrupt endpoint when available.
   * A timeout desynchronizes the transport only when reading events on bulk IN.
   * @param {number} [timeoutMs]
   */
  async readEvent(timeoutMs = this.transferDeadlineMs) {
    const timeout = positiveInteger(
      timeoutMs,
      this.transferDeadlineMs,
      'timeoutMs',
    );

    if (this._interruptInEndpointNumber != null) {
      return this._readInterruptEvent(this._interruptInEndpointNumber, timeout);
    }

    return this._enqueue(async () => {
      const container = await this.read(Date.now() + timeout);
      if (container.typeValue !== EVENT_BLOCK) {
        this.transportHealthy = false;
        throw new Error(`Expected an MTP event, received ${container.type}.`);
      }
      return container;
    });
  }

  async _readInterruptEvent(endpointNumber, timeoutMs) {
    if (this._closing) {
      throw new Error('The MTP device is closing.');
    }
    if (!this.transportHealthy || this._recovering) {
      throw new Error(TRANSPORT_OUT_OF_SYNC);
    }

    const pending =
      this._pendingInterruptRead ?? this._startInterruptRead(endpointNumber);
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

      if (this._pendingInterruptRead !== pending) {
        throw new Error(EVENT_CONNECTION_CHANGED);
      }
      this._pendingInterruptRead = null;
      if (result.status === 'rejected') {
        throw result.reason;
      }
      return result.value;
    } finally {
      // The USB read stays pending after a timeout. Release only this waiter.
      pending.notify = null;
    }
  }

  _startInterruptRead(endpointNumber) {
    /** @type {PendingInterruptRead} */
    const pending = { result: null, notify: null };
    this._pendingInterruptRead = pending;
    const complete = result => {
      if (this._pendingInterruptRead === pending) {
        pending.result = result;
        pending.notify?.(result);
      }
    };

    const transfer = async () => {
      const result = await this.device.transferIn(
        endpointNumber,
        MAX_EVENT_CONTAINER_BYTES,
      );
      if (result?.status && result.status !== 'ok') {
        throw new Error(
          `USB event transfer failed with status "${result.status}".`,
        );
      }
      return parseInterruptEvent(result?.data, this.maxContainerLength);
    };
    transfer().then(
      value => complete({ status: 'fulfilled', value }),
      reason => complete({ status: 'rejected', reason }),
    );
    return pending;
  }

  _discardInterruptRead() {
    const pending = this._pendingInterruptRead;
    this._pendingInterruptRead = null;
    pending?.notify?.({
      status: 'rejected',
      reason: new Error(EVENT_CONNECTION_CHANGED),
    });
  }

  _assertSessionGeneration(expectedSessionGeneration) {
    if (
      expectedSessionGeneration !== undefined &&
      expectedSessionGeneration !== this._sessionGeneration
    ) {
      throw new Error('The MTP session changed during this operation.');
    }
  }

  _enqueue(operation) {
    if (this._closing) {
      return Promise.reject(new Error('The MTP device is closing.'));
    }
    if (this._recovering || !this.transportHealthy) {
      return Promise.reject(new Error(TRANSPORT_OUT_OF_SYNC));
    }

    const run = this._operationQueue.then(() => {
      if (!this.transportHealthy) {
        throw new Error(TRANSPORT_OUT_OF_SYNC);
      }
      return operation();
    });

    this._operationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Send a command and consume its data (optional) and response phases.
   */
  async _execute(container, options = {}, expectedSessionGeneration) {
    this._assertSessionGeneration(expectedSessionGeneration);
    return this._enqueue(() => {
      this._assertSessionGeneration(expectedSessionGeneration);
      return this._executeDirect(container, options);
    });
  }

  async _executeDirect(
    container,
    {
      expectData = false,
      sendData = null,
      acceptCodes = [],
      uploadDeadline = Infinity,
    } = {},
  ) {
    uploadTimeLeft(uploadDeadline);
    const transactionID = this.transactionID;
    const operationCode = container.code;
    const operationName = findName(CODE, operationCode);
    const outboundData = sendData == null ? null : normalizeBytes(sendData);
    this._log('debug', 'command', {
      code: operationName,
      transactionID,
      parameters: container.payload ?? [],
      expectsData: expectData,
      sendDataBytes: outboundData?.byteLength ?? 0,
    });

    await this.write(this.buildContainerPacket(container), uploadDeadline);

    if (outboundData != null) {
      await this._writeDataContainer(
        operationCode,
        transactionID,
        outboundData,
        { uploadDeadline },
      );
    }

    // Start the response deadline after the request and its data have gone out.
    // A large property list must not consume the time reserved for the reply.
    const deadline = Date.now() + this.transferDeadlineMs;
    const firstContainer = expectData
      ? await this._readDataPhase(deadline, operationCode, uploadDeadline)
      : null;
    if (firstContainer && firstContainer.transactionID !== transactionID) {
      this.transportHealthy = false;
      const idLabel =
        firstContainer.typeValue === DATA_BLOCK
          ? 'data-block transaction ID'
          : 'transaction ID';
      throw new Error(
        `Unexpected ${idLabel} ${firstContainer.transactionID} ` +
          `(expected ${transactionID}).`,
      );
    }

    const data =
      firstContainer?.typeValue === DATA_BLOCK ? firstContainer : null;
    if (data && data.codeValue !== operationCode) {
      this.transportHealthy = false;
      throw new Error(
        `Unexpected data-block operation ${findName(CODE, data.codeValue)} ` +
          `(expected ${operationName}).`,
      );
    }
    const response =
      firstContainer?.typeValue === RESPONSE_BLOCK
        ? firstContainer
        : await this._readResponse(
            transactionID,
            deadline,
            operationCode,
            uploadDeadline,
          );
    this._log('debug', 'response', {
      code: response.code,
      codeValue: response.codeValue,
      transactionID: response.transactionID,
    });
    const accepted =
      response.codeValue === CODE.OK.value ||
      acceptCodes.includes(response.codeValue);

    if (!accepted) {
      this._log('error', 'command failed', {
        code: operationName,
        response: response.code,
        responseCode: response.codeValue,
      });
      throw new MtpResponseError(response, operationCode);
    }

    return { data, response };
  }

  _command(code, parameters = []) {
    return { type: COMMAND_BLOCK, code: code.value, payload: parameters };
  }

  async _executeForData(code, parameters = [], expectedSessionGeneration) {
    const { data } = await this._execute(
      this._command(code, parameters),
      { expectData: true },
      expectedSessionGeneration,
    );
    this._assertSessionGeneration(expectedSessionGeneration);
    return this._dataPayloadOrEmpty(data);
  }

  async _executeForDataDirect(code, parameters = [], uploadDeadline) {
    const { data } = await this._executeDirect(
      this._command(code, parameters),
      {
        expectData: true,
        uploadDeadline,
      },
    );
    return this._dataPayloadOrEmpty(data);
  }

  _dataPayloadOrEmpty(dataContainer) {
    // The receive buffer always uses a plain ArrayBuffer.
    return dataContainer
      ? /** @type {ArrayBuffer} */ (dataContainer.payload)
      : new ArrayBuffer(0);
  }

  async _executeForResponse(code, payload = [], options = {}) {
    const { response } = await this._execute(
      this._command(code, payload),
      options,
    );
    return response;
  }

  async write(buffer, uploadDeadline = Infinity) {
    if (!this.usbconfig) {
      throw new Error('The MTP device is not ready.');
    }

    const bytes = normalizeBytes(buffer);
    let offset = 0;
    this._log('debug', 'usb write', {
      endpoint: this.usbconfig.outEPnum,
      bytes: bytes.byteLength,
    });

    while (offset < bytes.byteLength) {
      const remaining = bytes.byteLength - offset;
      let result;

      try {
        result = await withUploadDeadline(
          () =>
            this.device.transferOut(
              this.usbconfig.outEPnum,
              /** @type {BufferSource} */ (bytes.subarray(offset)),
            ),
          this.writeTimeoutMs,
          'Timed out waiting for the MTP device to accept data.',
          uploadDeadline,
        );
      } catch (error) {
        this.transportHealthy = false;
        this._log('error', 'usb write failed', {
          endpoint: this.usbconfig.outEPnum,
          bytes: remaining,
          error,
        });
        await this._clearHalt('out', this.usbconfig.outEPnum, error);
        throw error;
      }

      if (result?.status && result.status !== 'ok') {
        this.transportHealthy = false;
        this._log('error', 'usb write status', {
          endpoint: this.usbconfig.outEPnum,
          status: result.status,
        });
        if (result.status === 'stall') {
          await this._clearHalt('out', this.usbconfig.outEPnum);
        }
        throw new Error(`USB transfer failed with status "${result.status}".`);
      }

      const written = result?.bytesWritten ?? remaining;
      if (!(written > 0)) {
        this.transportHealthy = false;
        throw new Error('USB write stalled before the buffer was complete.');
      }

      offset += Math.min(written, remaining);
    }

    return { status: 'ok', bytesWritten: bytes.byteLength };
  }

  _dataContainerHeader(code, transactionID, payloadLength) {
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
   * @param {number} code
   * @param {number} transactionID
   * @param {Uint8Array} bytes
   * @param {UploadStreamOptions} [options]
   */
  async _writeDataContainer(
    code,
    transactionID,
    bytes,
    { signal, onProgress, uploadDeadline } = {},
  ) {
    const header = this._dataContainerHeader(
      code,
      transactionID,
      bytes.byteLength,
    );
    let bytesSent = 0;

    if (bytes.byteLength === 0) {
      await this.write(header, uploadDeadline);
    } else {
      if (signal?.aborted) {
        throw createAbortError();
      }

      bytesSent = await this._writeDataPayload(bytes, {
        header,
        signal,
        onProgress,
        uploadDeadline,
      });
    }

    await this._endDataPhase(
      CONTAINER_HEADER_BYTES + bytes.byteLength,
      uploadDeadline,
    );
    return bytesSent;
  }

  /**
   * @param {number} code
   * @param {number} transactionID
   * @param {AsyncIterator<Uint8Array>} iterator
   * @param {number} size
   * @param {UploadStreamOptions} [options]
   */
  async _writeDataContainerIterable(
    code,
    transactionID,
    iterator,
    size,
    { signal, onProgress, uploadDeadline } = {},
  ) {
    let pendingHeader = this._dataContainerHeader(code, transactionID, size);
    let bytesSent = 0;

    for (;;) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      const { value, done } = await waitForUploadChunk(
        iterator,
        signal,
        this.uploadSourceTimeoutMs,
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

      bytesSent = await this._writeDataPayload(chunk, {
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
      await this.write(pendingHeader, uploadDeadline);
    }
    if (bytesSent === size) {
      await this._endDataPhase(CONTAINER_HEADER_BYTES + size, uploadDeadline);
    }

    return bytesSent;
  }

  /**
   * @param {Uint8Array} payload
   * @param {UploadStreamOptions & {header?: Uint8Array, bytesSent?: number}} options
   */
  async _writeDataPayload(
    payload,
    { header, bytesSent = 0, signal, onProgress, uploadDeadline },
  ) {
    let offset = 0;

    if (header) {
      // Some devices treat a short transfer that contains only the header
      // as the end of the data phase.
      const firstPayloadLength = Math.min(
        payload.byteLength,
        this.writeChunkSize - CONTAINER_HEADER_BYTES,
      );
      const firstPacket = new Uint8Array(
        CONTAINER_HEADER_BYTES + firstPayloadLength,
      );
      firstPacket.set(header);
      firstPacket.set(
        payload.subarray(0, firstPayloadLength),
        CONTAINER_HEADER_BYTES,
      );
      await this.write(firstPacket, uploadDeadline);
      offset = firstPayloadLength;
      onProgress?.(bytesSent + offset);
    }

    while (offset < payload.byteLength) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      const chunkEnd = Math.min(
        offset + this.writeChunkSize,
        payload.byteLength,
      );
      await this.write(payload.subarray(offset, chunkEnd), uploadDeadline);
      offset = chunkEnd;
      onProgress?.(bytesSent + offset);
    }

    return bytesSent + offset;
  }

  /**
   * A data phase that ends on an exact packet boundary needs a zero-length
   * packet. Without it some devices keep waiting for more bytes and never send
   * the response. The container length is not enough for those devices.
   */
  async _endDataPhase(dataPhaseLength, uploadDeadline) {
    const packetSize = this.usbconfig?.outPacketSize || 512;
    if (
      this.sendZeroLengthPacket &&
      dataPhaseLength > 0 &&
      dataPhaseLength % packetSize === 0
    ) {
      await this._writeZeroLengthPacket(uploadDeadline);
    }
  }

  async _writeZeroLengthPacket(uploadDeadline = Infinity) {
    if (!this.usbconfig) {
      throw new Error('The MTP device is not ready.');
    }

    let result;
    try {
      result = await withUploadDeadline(
        () =>
          this.device.transferOut(this.usbconfig.outEPnum, new Uint8Array(0)),
        this.writeTimeoutMs,
        'Timed out while ending the MTP data phase.',
        uploadDeadline,
      );
    } catch (error) {
      if (error instanceof UploadDeadlineError) {
        this.transportHealthy = false;
      } else {
        this._log(
          'warn',
          'zero-length packet failed; waiting for the response',
          {
            endpoint: this.usbconfig.outEPnum,
            error,
          },
        );
      }
      await this._clearHalt('out', this.usbconfig.outEPnum, error);
      if (error instanceof UploadDeadlineError) {
        throw error;
      }
      return false;
    }

    if (result?.status && result.status !== 'ok') {
      this._log('warn', 'zero-length packet returned a non-ok status', {
        endpoint: this.usbconfig.outEPnum,
        status: result.status,
      });
      return false;
    }

    this._log('debug', 'zero-length packet sent', {
      endpoint: this.usbconfig.outEPnum,
    });
    return true;
  }

  async _clearHalt(direction, endpointNumber, error) {
    if (!this.device?.clearHalt) {
      return;
    }
    this._log('debug', 'clearing endpoint halt', {
      direction,
      endpointNumber,
      error,
    });
    await withTimeout(
      Promise.resolve().then(() =>
        this.device.clearHalt(direction, endpointNumber),
      ),
      SETUP_TIMEOUT_MS,
      'Timed out while clearing the MTP endpoint halt.',
    ).catch(clearError => {
      this._log('warn', 'could not clear endpoint halt', {
        direction,
        endpointNumber,
        error: clearError,
      });
    });
  }

  async openSession() {
    return this._enqueue(() => this._openSessionDirect());
  }

  async _openSessionDirect() {
    // OpenSession is required to use transaction ID 0.
    this.transactionID = 0;

    let { response } = await this._executeDirect(
      this._command(CODE.OPEN_SESSION, [1]),
      { acceptCodes: [CODE.SESSION_ALREADY_OPEN.value] },
    );

    if (response.codeValue === CODE.SESSION_ALREADY_OPEN.value) {
      // A previous session was never closed (crashed tab, stale connection).
      await this._closeSessionDirect();
      this.transactionID = 0;
      ({ response } = await this._executeDirect(
        this._command(CODE.OPEN_SESSION, [1]),
      ));
    }

    this.sessionOpen = true;
    this._sessionGeneration += 1;
    return response;
  }

  async closeSession() {
    return this._enqueue(() => this._closeSessionDirect());
  }

  async _closeSessionDirect() {
    if (!this.device || this.state !== 'open') {
      this.sessionOpen = false;
      return;
    }

    await this._executeDirect(this._command(CODE.CLOSE_SESSION), {
      acceptCodes: [CODE.SESSION_NOT_OPEN.value],
    });
    this.sessionOpen = false;
    this._sessionGeneration += 1;
  }

  /**
   * Read the PTP DeviceInfo dataset. The device permits this command before
   * a session starts.
   * @returns {Promise<object>}
   */
  async getDeviceInfo() {
    return decodeDeviceInfo(await this._executeForData(CODE.GET_DEVICE_INFO));
  }

  /**
   * Read the thumbnail for one object.
   * @param {number} objectHandle
   * @returns {Promise<Uint8Array>} Empty when the device has no thumbnail.
   */
  async getThumb(objectHandle) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const payload = await this._executeForData(CODE.GET_THUMB, [handle]);

    return new Uint8Array(payload);
  }

  /**
   * Read the descriptor for one device property.
   * @param {number} property Device property code.
   * @returns {Promise<DevicePropDesc>}
   */
  async getDevicePropDesc(property) {
    const propertyCode = readUint16(property, 'property');
    return this._enqueue(() => this._getDevicePropDescDirect(propertyCode));
  }

  async _getDevicePropDescDirect(property) {
    return decodeDevicePropDesc(
      await this._executeForDataDirect(CODE.GET_DEVICE_PROP_DESC, [property]),
    );
  }

  /**
   * Read one device property when the caller already knows its data type.
   * Use getDeviceProperty() when the data type is unknown.
   * @param {number} property Device property code.
   * @param {number} datatype
   */
  async getDevicePropValue(property, datatype) {
    const propertyCode = readUint16(property, 'property');
    const dataType = readUint16(datatype, 'datatype');
    const payload = await this._executeForData(CODE.GET_DEVICE_PROP_VALUE, [
      propertyCode,
    ]);

    return decodePropertyValueData(payload, dataType);
  }

  /**
   * Write one device property when the caller already knows its data type.
   * @param {number} property Device property code.
   * @param {any} value
   * @param {number} datatype
   */
  async setDevicePropValue(property, value, datatype) {
    return this._executeForResponse(
      CODE.SET_DEVICE_PROP_VALUE,
      [readUint16(property, 'property')],
      {
        sendData: encodePropertyValue(readUint16(datatype, 'datatype'), value),
      },
    );
  }

  /** Restore one device property to its factory default. */
  async resetDevicePropValue(property) {
    return this._executeForResponse(CODE.RESET_DEVICE_PROP_VALUE, [
      readUint16(property, 'property'),
    ]);
  }

  /**
   * Read one device property with its descriptor.
   * @param {number} property Device property code.
   * @returns {Promise<{descriptor: DevicePropDesc, value: any}>}
   */
  async getDeviceProperty(property) {
    return this._enqueue(() => this._getDevicePropertyDirect(property));
  }

  async _getDevicePropertyDirect(property) {
    const propertyCode = readUint16(property, 'property');
    const descriptor = await this._getDevicePropDescDirect(propertyCode);
    const payload = await this._executeForDataDirect(
      CODE.GET_DEVICE_PROP_VALUE,
      [propertyCode],
    );

    return {
      descriptor,
      value: decodePropertyValueData(payload, descriptor.dataType),
    };
  }

  /**
   * Write one device property and read its data type from the descriptor when
   * the caller does not supply one.
   * @param {number} property Device property code.
   * @param {any} value
   * @param {number} [datatype]
   */
  async setDeviceProperty(property, value, datatype) {
    return this._enqueue(() =>
      this._setDevicePropertyDirect(property, value, datatype),
    );
  }

  async _setDevicePropertyDirect(property, value, datatype) {
    const propertyCode = readUint16(property, 'property');
    const dataType =
      datatype == null
        ? (await this._getDevicePropDescDirect(propertyCode)).dataType
        : readUint16(datatype, 'datatype');
    const { response } = await this._executeDirect(
      this._command(CODE.SET_DEVICE_PROP_VALUE, [propertyCode]),
      { sendData: encodePropertyValue(dataType, value) },
    );

    return response;
  }

  /**
   * Read part of one object with GetPartialObject64. Devices disagree about
   * the order of the 64-bit offset words, so the first parameter error retries
   * with the other order and caches the one that works.
   * @param {number} objectHandle
   * @param {number} offset
   * @param {number} length
   * @param {'hiFirst'|'loFirst'} [order]
   * @returns {Promise<Uint8Array>}
   */
  async getPartial(objectHandle, offset, length, order) {
    return this._enqueue(() =>
      this._getPartialDirect(objectHandle, offset, length, order),
    );
  }

  async _getPartialDirect(objectHandle, offset, length, order) {
    readUint32(objectHandle, 'objectHandle');
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new RangeError('offset must be a non-negative safe integer.');
    }
    if (!Number.isInteger(length) || length < 0 || length > 0xffffffff) {
      throw new RangeError('length must be an unsigned 32-bit integer.');
    }
    if (order != null && order !== 'hiFirst' && order !== 'loFirst') {
      throw new TypeError('order must be "hiFirst" or "loFirst".');
    }

    const firstOrder = order ?? this.partialOrder ?? 'loFirst';
    const secondOrder = firstOrder === 'hiFirst' ? 'loFirst' : 'hiFirst';

    try {
      const bytes = await this._requestPartial(
        objectHandle,
        offset,
        length,
        firstOrder,
      );
      this.partialOrder = firstOrder;
      this.partialState = 'supported';
      return bytes;
    } catch (error) {
      if (!isPartialOrderError(error)) {
        throw error;
      }

      try {
        const bytes = await this._requestPartial(
          objectHandle,
          offset,
          length,
          secondOrder,
        );
        this.partialOrder = secondOrder;
        this.partialState = 'supported';
        return bytes;
      } catch (lastError) {
        this.partialOrder = null;
        this.partialState = 'unsupported';
        throw lastError;
      }
    }
  }

  async _requestPartial(objectHandle, offset, length, order) {
    const { data } = await this._executeDirect(
      this._command(
        CODE.GET_PARTIAL_OBJECT_64,
        partial64Parameters(objectHandle, offset, length, order),
      ),
      { expectData: true },
    );

    return new Uint8Array(data.payload);
  }

  /**
   * Read part of one object with the 32-bit GetPartialObject command.
   * Use getPartial() when the offset can exceed 4 GiB.
   * @param {number} objectHandle
   * @param {number} offset
   * @param {number} length
   * @returns {Promise<Uint8Array>}
   */
  async getPartialObject(objectHandle, offset, length) {
    return this._getPartialObject(objectHandle, offset, length);
  }

  async _getPartialObject(
    objectHandle,
    offset,
    length,
    expectedSessionGeneration,
  ) {
    const payload = await this._executeForData(
      CODE.GET_PARTIAL_OBJECT,
      [
        readUint32(objectHandle, 'objectHandle'),
        readUint32(offset, 'offset'),
        readUint32(length, 'length'),
      ],
      expectedSessionGeneration,
    );

    return new Uint8Array(payload);
  }

  /**
   * List object handles on the device.
   * @param {number} [storageId] `0xFFFFFFFF` for all storages.
   * @param {number} [format] Object format code, `0` for all formats.
   * @param {number} [parent] Parent object handle, `0xFFFFFFFF` for the root.
   * @returns {Promise<number[]>}
   */
  async getObjectHandles(
    storageId = 0xffffffff,
    format = 0,
    parent = 0xffffffff,
  ) {
    return this._getObjectHandles(storageId, format, parent);
  }

  async _getObjectHandles(
    storageId,
    format,
    parent,
    expectedSessionGeneration,
  ) {
    const payload = await this._executeForData(
      CODE.GET_OBJECT_HANDLES,
      [
        readUint32(storageId, 'storageId'),
        readUint32(format, 'format'),
        readUint32(parent, 'parent'),
      ],
      expectedSessionGeneration,
    );

    return decodeUint32List(payload);
  }

  /**
   * Read metadata for the direct children of one folder or storage root.
   * @param {import('./mtp.d.ts').ListFolderOptions} options
   * @returns {Promise<import('./mtp.d.ts').ObjectInfo[]>}
   */
  async listFolder({ storageId, parentObjectHandle = 0xffffffff }) {
    const storage = readUint32(storageId, 'storageId');
    const parent = readUint32(parentObjectHandle, 'parentObjectHandle');
    if (parent === 0) {
      throw new RangeError(
        'parentObjectHandle must be a folder handle or 0xffffffff for the storage root.',
      );
    }

    const sessionGeneration = this._sessionGeneration;
    const handles = await this._getObjectHandles(
      storage,
      0,
      parent,
      sessionGeneration,
    );
    const children = [];
    for (const handle of handles) {
      children.push(await this._getObjectInfo(handle, sessionGeneration));
    }
    this._assertSessionGeneration(sessionGeneration);
    return children;
  }

  async getFileName(objectHandle) {
    return this._enqueue(() => this._getFileNameDirect(objectHandle));
  }

  async _getFileNameDirect(objectHandle, uploadDeadline) {
    const handle = readUint32(objectHandle, 'objectHandle');

    return decodeMtpString(
      await this._executeForDataDirect(
        CODE.GET_OBJECT_PROP_VALUE,
        [handle, CODE.OBJECT_FILE_NAME.value],
        uploadDeadline,
      ),
    );
  }

  async getFile(objectHandle, _filename) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const payload = await this._executeForData(CODE.GET_OBJECT, [handle]);

    return new Uint8Array(payload);
  }

  /**
   * Read one object as chunks with GetPartialObject or GetPartialObject64.
   * @param {number} objectHandle
   * @param {DownloadStreamOptions} [options]
   * @returns {AsyncGenerator<Uint8Array>}
   */
  async *getFileStream(objectHandle, options = {}) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const settings = options ?? {};
    const chunkSize = positiveInteger(
      settings.chunkSize,
      DEFAULT_DOWNLOAD_CHUNK_SIZE,
      'chunkSize',
    );
    const maxChunkSize =
      Math.min(0xffffffff, this.maxContainerLength) - CONTAINER_HEADER_BYTES;
    if (chunkSize > maxChunkSize) {
      throw new RangeError(`chunkSize must not exceed ${maxChunkSize} bytes.`);
    }

    const sessionGeneration = this._sessionGeneration;
    const size = await this._getFileStreamSize(handle, sessionGeneration);
    this._assertSessionGeneration(sessionGeneration);
    const needs64BitOffsets = size > 0xffffffffn;
    const chunkSizeBigInt = BigInt(chunkSize);
    let offset = 0n;

    while (offset < size) {
      const remaining = size - offset;
      const requested =
        remaining < chunkSizeBigInt ? Number(remaining) : chunkSize;
      const chunk = needs64BitOffsets
        ? new Uint8Array(
            await this._executeForData(
              CODE.GET_PARTIAL_OBJECT_64,
              partial64Parameters(handle, offset, requested, 'loFirst'),
              sessionGeneration,
            ),
          )
        : await this._getPartialObject(
            handle,
            Number(offset),
            requested,
            sessionGeneration,
          );
      this._assertSessionGeneration(sessionGeneration);
      if (chunk.byteLength === 0) {
        throw new Error(`Object ended after ${offset} of ${size} bytes.`);
      }
      if (chunk.byteLength > requested) {
        throw new Error(
          `The device returned ${chunk.byteLength} bytes for a ${requested}-byte partial read.`,
        );
      }

      offset += BigInt(chunk.byteLength);
      yield chunk;
    }
  }

  async _getFileStreamSize(handle, expectedSessionGeneration) {
    const { size } = await this._getObjectInfo(
      handle,
      expectedSessionGeneration,
    );
    if (size !== 0xffffffff) {
      return BigInt(size);
    }

    // ObjectInfo uses this same value for objects too large for its size field.
    const exactSize = await this._getObjectPropValue(
      handle,
      OBJECT_PROPERTY.OBJECT_SIZE,
      MTP_DATATYPE.UINT64,
      expectedSessionGeneration,
    );
    if (typeof exactSize !== 'bigint' || exactSize < 0xffffffffn) {
      throw new RangeError('Invalid 64-bit ObjectSize for this object.');
    }
    return exactSize;
  }

  /**
   * List the storage IDs on the device.
   * @returns {Promise<number[]>}
   */
  async getStorageIDs() {
    return decodeUint32List(await this._executeForData(CODE.GET_STORAGE_IDS));
  }

  /**
   * Describe one storage.
   * @param {number} storageId
   * @returns {Promise<object>}
   */
  async getStorageInfo(storageId) {
    const id = readUint32(storageId, 'storageId');
    const payload = await this._executeForData(CODE.GET_STORAGE_INFO, [id]);
    return { storageId: id, ...decodeStorageInfo(payload) };
  }

  /**
   * Format a storage. Every object in the storage is erased.
   * @param {number} storageId
   * @param {number} [filesystemType] `0` for the device default.
   */
  async formatStore(storageId, filesystemType = 0) {
    return this._executeForResponse(CODE.FORMAT_STORE, [
      readUint32(storageId, 'storageId'),
      readUint16(filesystemType, 'filesystemType'),
    ]);
  }

  /**
   * Reset the device with the MTP ResetDevice command. The session ends and a
   * new Mtp instance is required after the device reconnects.
   */
  async resetDevice() {
    return this._endSessionWithCommand(CODE.RESET_DEVICE);
  }

  /** Run the device self-test. */
  async selfTest() {
    return this._executeForResponse(CODE.SELF_TEST);
  }

  /**
   * Set or clear the write-protection flag on one object.
   * @param {number} objectHandle
   * @param {number} protectionStatus `0` for none, `1` for read-only.
   */
  async setObjectProtection(objectHandle, protectionStatus) {
    return this._executeForResponse(CODE.SET_OBJECT_PROTECTION, [
      readUint32(objectHandle, 'objectHandle'),
      readUint16(protectionStatus, 'protectionStatus'),
    ]);
  }

  /**
   * Start a still-image capture.
   * @param {number} storageId
   * @param {number} [format] Object format code.
   */
  async initiateCapture(storageId, format = 0) {
    return this._executeForResponse(CODE.INITIATE_CAPTURE, [
      readUint32(storageId, 'storageId'),
      readUint16(format, 'format'),
    ]);
  }

  /**
   * Start an open capture. End it with terminateOpenCapture().
   * @param {number} storageId
   * @param {number} [format] Object format code.
   */
  async initiateOpenCapture(storageId, format = 0) {
    return this._executeForResponse(CODE.INITIATE_OPEN_CAPTURE, [
      readUint32(storageId, 'storageId'),
      readUint16(format, 'format'),
    ]);
  }

  /**
   * End an open capture.
   * @param {number} transactionId
   */
  async terminateOpenCapture(transactionId) {
    return this._executeForResponse(CODE.TERMINATE_OPEN_CAPTURE, [
      readUint32(transactionId, 'transactionId'),
    ]);
  }

  /** Power down the device. The session ends and a new instance is required. */
  async powerDown() {
    return this._endSessionWithCommand(CODE.POWER_DOWN);
  }

  _endSessionWithCommand(code) {
    return this._enqueue(async () => {
      const { response } = await this._executeDirect(this._command(code));
      this.sessionOpen = false;
      this._sessionGeneration += 1;
      this.transportHealthy = false;
      this._discardInterruptRead();
      return response;
    });
  }

  /**
   * Count the objects in a storage or folder.
   * @param {number} storageId
   * @param {number} [format]
   * @param {number} [parent]
   * @returns {Promise<number>}
   */
  async getNumObjects(storageId, format = 0, parent = 0xffffffff) {
    const response = await this._executeForResponse(CODE.GET_NUM_OBJECTS, [
      readUint32(storageId, 'storageId'),
      readUint32(format, 'format'),
      readUint32(parent, 'parent'),
    ]);

    return response.parameters?.[0] ?? 0;
  }

  /**
   * Read the ObjectInfo dataset for one object.
   * @param {number} objectHandle
   * @returns {Promise<import('./mtp.d.ts').ObjectInfo>}
   */
  async getObjectInfo(objectHandle) {
    return this._getObjectInfo(objectHandle);
  }

  async _getObjectInfo(objectHandle, expectedSessionGeneration) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const payload = await this._executeForData(
      CODE.GET_OBJECT_INFO,
      [handle],
      expectedSessionGeneration,
    );

    return { handle, ...decodeObjectInfo(payload) };
  }

  /**
   * Create an empty folder and return its assigned handle.
   * @param {import('./mtp.d.ts').CreateFolderOptions} options
   * @returns {Promise<number>}
   */
  async createFolder({ storageId, parentObjectHandle = 0xffffffff, name }) {
    validateObjectName(name);
    const storage = readUint32(storageId, 'storageId');
    const parent = readUint32(parentObjectHandle, 'parentObjectHandle');
    const info = encodeObjectInfo({
      storageId: storage,
      parent,
      filename: name,
      format: OBJECT_FORMAT.ASSOCIATION,
      associationType: ASSOCIATION_TYPE_GENERIC_FOLDER,
    });
    const response = await this._executeForResponse(
      CODE.SEND_OBJECT_INFO,
      [storage, parent],
      { sendData: info },
    );

    const handle = response.parameters?.[2];
    if (!handle || handle === 0xffffffff) {
      throw new Error(
        'The MTP device did not return a folder handle. The folder may have been created.',
      );
    }
    return handle;
  }

  /**
   * Rename an object through its ObjectFileName property.
   * @param {number} objectHandle
   * @param {string} name
   */
  async renameObject(objectHandle, name) {
    validateObjectName(name);
    return this.setObjectPropValue(
      objectHandle,
      OBJECT_PROPERTY.FILE_NAME,
      name,
      MTP_DATATYPE.STRING,
    );
  }

  /**
   * Delete one object, or one folder and its contents.
   * @param {number} objectHandle
   * @returns {Promise<object>} The response container.
   */
  async deleteObject(objectHandle) {
    return this._executeForResponse(CODE.DELETE_OBJECT, [
      readUint32(objectHandle, 'objectHandle'),
    ]);
  }

  /**
   * Read object properties in one command.
   * @param {object} [options]
   * @param {number} [options.handle] `0xFFFFFFFF` for every object.
   * @param {number} [options.format] Object format code, `0` for all.
   * @param {number} [options.property] Property code, `0xFFFFFFFF` for all.
   * @param {number} [options.depth] `0` for the object only, `1` for one level.
   * @returns {Promise<{count: number, elements: Array<object>}>}
   */
  async getObjectPropertyList({
    handle = 0xffffffff,
    format = 0,
    property = 0xffffffff,
    depth = 0,
  } = {}) {
    const payload = await this._executeForData(CODE.GET_OBJECT_PROP_LIST, [
      readUint32(handle, 'handle'),
      readUint32(format, 'format'),
      readUint32(property, 'property'),
      0,
      readUint32(depth, 'depth'),
    ]);

    return decodeObjectPropList(payload);
  }

  /**
   * List the object property codes that one format supports.
   * @param {number} format Object format code.
   * @returns {Promise<number[]>}
   */
  async getObjectPropsSupported(format) {
    const payload = await this._executeForData(
      CODE.GET_OBJECT_PROPS_SUPPORTED,
      [readUint16(format, 'format')],
    );

    return decodeUint16List(payload);
  }

  /**
   * Read the descriptor for one object property.
   * @param {number} property Property code.
   * @param {number} format Object format code.
   * @returns {Promise<ObjectPropDesc>}
   */
  async getObjectPropDesc(property, format) {
    const propertyCode = readUint16(property, 'property');
    const objectFormat = readUint16(format, 'format');
    return this._enqueue(() =>
      this._getObjectPropDescDirect(propertyCode, objectFormat),
    );
  }

  async _getObjectPropDescDirect(property, format) {
    return decodeObjectPropDesc(
      await this._executeForDataDirect(CODE.GET_OBJECT_PROP_DESC, [
        property,
        format,
      ]),
    );
  }

  async _getObjectFormatDirect(objectHandle) {
    const payload = await this._executeForDataDirect(CODE.GET_OBJECT_INFO, [
      objectHandle,
    ]);
    return decodeObjectInfo(payload).format;
  }

  /**
   * Read one object property when the caller already knows its data type.
   * Use getObjectProperty() when the data type is unknown.
   * @param {number} objectHandle
   * @param {number} property
   * @param {number} datatype
   */
  async getObjectPropValue(objectHandle, property, datatype) {
    return this._getObjectPropValue(objectHandle, property, datatype);
  }

  async _getObjectPropValue(
    objectHandle,
    property,
    datatype,
    expectedSessionGeneration,
  ) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const propertyCode = readUint16(property, 'property');
    const dataType = readUint16(datatype, 'datatype');
    const payload = await this._executeForData(
      CODE.GET_OBJECT_PROP_VALUE,
      [handle, propertyCode],
      expectedSessionGeneration,
    );

    return decodePropertyValueData(payload, dataType);
  }

  /**
   * Write one object property when the caller already knows its data type.
   * @param {number} objectHandle
   * @param {number} property
   * @param {any} value
   * @param {number} datatype
   */
  async setObjectPropValue(objectHandle, property, value, datatype) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const propertyCode = readUint16(property, 'property');
    const dataType = readUint16(datatype, 'datatype');

    return this._executeForResponse(
      CODE.SET_OBJECT_PROP_VALUE,
      [handle, propertyCode],
      { sendData: encodePropertyValue(dataType, value) },
    );
  }

  /**
   * Read one object property with its descriptor.
   * @param {number} objectHandle
   * @param {number} property
   * @param {number} [format] Object format code. Read from ObjectInfo when
   *   omitted.
   * @returns {Promise<{descriptor: ObjectPropDesc, value: any}>}
   */
  async getObjectProperty(objectHandle, property, format) {
    return this._enqueue(() =>
      this._getObjectPropertyDirect(objectHandle, property, format),
    );
  }

  async _getObjectPropertyDirect(objectHandle, property, format) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const propertyCode = readUint16(property, 'property');
    const objectFormat =
      format == null
        ? await this._getObjectFormatDirect(handle)
        : readUint16(format, 'format');
    const descriptor = await this._getObjectPropDescDirect(
      propertyCode,
      objectFormat,
    );
    const payload = await this._executeForDataDirect(
      CODE.GET_OBJECT_PROP_VALUE,
      [handle, propertyCode],
    );

    return {
      descriptor,
      value: decodePropertyValueData(payload, descriptor.dataType),
    };
  }

  /**
   * Write one object property and read its data type from the descriptor when
   * the caller does not supply one.
   * @param {number} objectHandle
   * @param {number} property
   * @param {any} value
   * @param {{datatype?: number, format?: number}} [options]
   */
  async setObjectProperty(objectHandle, property, value, options = {}) {
    return this._enqueue(() =>
      this._setObjectPropertyDirect(objectHandle, property, value, options),
    );
  }

  /**
   * @param {number} objectHandle
   * @param {number} property
   * @param {any} value
   * @param {{datatype?: number, format?: number}} [options]
   */
  async _setObjectPropertyDirect(
    objectHandle,
    property,
    value,
    { datatype, format } = {},
  ) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const propertyCode = readUint16(property, 'property');
    let dataType = datatype;

    if (dataType == null) {
      const objectFormat =
        format == null
          ? await this._getObjectFormatDirect(handle)
          : readUint16(format, 'format');
      dataType = (
        await this._getObjectPropDescDirect(propertyCode, objectFormat)
      ).dataType;
    } else {
      dataType = readUint16(dataType, 'datatype');
    }

    const { response } = await this._executeDirect(
      this._command(CODE.SET_OBJECT_PROP_VALUE, [handle, propertyCode]),
      { sendData: encodePropertyValue(dataType, value) },
    );

    return response;
  }

  /**
   * Write several object properties in one command.
   * @param {Array<{handle?: number, property: number, datatype: number, value: any}>} entries
   */
  async setObjectPropertyList(entries) {
    if (!Array.isArray(entries)) {
      throw new TypeError('entries must be an array.');
    }

    return this._executeForResponse(CODE.SET_OBJECT_PROP_LIST, [], {
      sendData: encodeObjectPropList(entries),
    });
  }

  /**
   * Read the object handles that one object references.
   * @param {number} objectHandle
   * @returns {Promise<number[]>}
   */
  async getObjectReferences(objectHandle) {
    const handle = readUint32(objectHandle, 'objectHandle');
    const payload = await this._executeForData(CODE.GET_OBJECT_REFERENCES, [
      handle,
    ]);

    return decodeUint32List(payload);
  }

  /**
   * Replace the object handles that one object references.
   * @param {number} objectHandle
   * @param {number[]} handles
   */
  async setObjectReferences(objectHandle, handles) {
    const handle = readUint32(objectHandle, 'objectHandle');

    return this._executeForResponse(CODE.SET_OBJECT_REFERENCES, [handle], {
      sendData: encodeUint32List(handles),
    });
  }

  /**
   * Move one object to a storage and parent folder.
   * @param {number} objectHandle
   * @param {number} storageId
   * @param {number} [parentObjectHandle] `0` for the storage root.
   */
  async moveObject(objectHandle, storageId, parentObjectHandle = 0) {
    return this._executeForResponse(CODE.MOVE_OBJECT, [
      readUint32(objectHandle, 'objectHandle'),
      readUint32(storageId, 'storageId'),
      readUint32(parentObjectHandle, 'parentObjectHandle'),
    ]);
  }

  /**
   * Copy one object to a storage and parent folder.
   * @param {number} objectHandle
   * @param {number} storageId
   * @param {number} [parentObjectHandle] `0` for the storage root.
   */
  async copyObject(objectHandle, storageId, parentObjectHandle = 0) {
    return this._executeForResponse(CODE.COPY_OBJECT, [
      readUint32(objectHandle, 'objectHandle'),
      readUint32(storageId, 'storageId'),
      readUint32(parentObjectHandle, 'parentObjectHandle'),
    ]);
  }

  /**
   * Send metadata for an object, for example the file name before an upload.
   * @param {number} storageId
   * @param {number} parentObjectHandle
   * @param {number} format
   * @param {Array<{handle?: number, property: number, datatype: number, value: any}>} entries
   * @param {number|bigint} [size] Object size in bytes.
   * @returns {Promise<object>} The response container.
   */
  async sendObjectPropertyList(
    storageId,
    parentObjectHandle,
    format,
    entries,
    size = 0,
  ) {
    const objectSize = BigInt(size);
    if (objectSize < 0n || objectSize > 0xffffffffffffffffn) {
      throw new RangeError('Object size must fit in an unsigned 64-bit value.');
    }

    const payload = [
      readUint32(storageId, 'storageId'),
      readUint32(parentObjectHandle, 'parentObjectHandle'),
      readUint16(format, 'format'),
      Number((objectSize >> 32n) & 0xffffffffn),
      Number(objectSize & 0xffffffffn),
    ];
    const properties = entries.map(entry => ({ ...entry, handle: 0 }));

    return this._executeForResponse(CODE.SEND_OBJECT_PROP_LIST, payload, {
      sendData: encodeObjectPropList(properties),
    });
  }

  /**
   * Upload one file into a folder on a storage.
   *
   * The device sends the object handle in the SendObjectInfo response. Some
   * devices omit it, so the handle is then looked up in the parent folder by
   * file name.
   *
   * An AsyncIterable upload needs `size`. An upload cannot be aborted cleanly
   * after the data phase starts. An abort at that point marks the transport
   * unhealthy.
   *
   * @param {object} options
   * @param {number} options.storageId
   * @param {number} options.parentObjectHandle Folder handle, `0xFFFFFFFF`
   *   for the storage root.
   * @param {string} options.filename
   * @param {ArrayBuffer|Uint8Array|AsyncIterable<Uint8Array>} options.data
   * @param {number} [options.size] Total size in bytes. Required for an
   *   AsyncIterable.
   * @param {(sent: number) => void} [options.onProgress] Called after each
   *   chunk with the total number of bytes sent.
   * @param {AbortSignal} [options.signal] Stops before the data phase.
   * @param {number} [options.format] Object format code.
   * @param {string} [options.dateCreated] MTP date string.
   * @param {string} [options.dateModified] MTP date string.
   * @returns {Promise<number>} The object handle of the new file.
   */
  async uploadFile(options) {
    return this._enqueue(async () => {
      this._log('info', 'upload started', {
        filename: options?.filename,
        storageId: options?.storageId,
        parentObjectHandle: options?.parentObjectHandle,
        declaredSize: options?.size,
      });

      try {
        const { handle, filename: finalFilename } =
          await this._uploadFileDirect(options);
        this._log('info', 'upload complete', {
          filename: finalFilename,
          handle,
        });
        return handle;
      } catch (error) {
        this._log('error', 'upload failed', {
          filename: options?.filename,
          error,
        });
        throw error;
      }
    });
  }

  async _uploadFileDirect(options) {
    const uploadDeadline = Date.now() + this.uploadDeadlineMs;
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

    const storage = readUint32(storageId, 'storageId');
    const parent = readUint32(parentObjectHandle, 'parentObjectHandle');
    const objectFormat = readUint16(format, 'format');
    const source = normalizeUploadSource(data, size);
    if (source.size > MAX_UPLOAD_PAYLOAD_BYTES) {
      throw new RangeError(
        `Upload size must be at most ${MAX_UPLOAD_PAYLOAD_BYTES} bytes.`,
      );
    }

    this._log('debug', 'upload source ready', {
      size: source.size,
      streaming: Boolean(source.iterable),
    });

    const { response, filename: uploadFilename } =
      await this._sendObjectInfoForUpload({
        storage,
        parent,
        format: objectFormat,
        size: source.size,
        filename,
        dateCreated,
        dateModified,
        signal,
        uploadDeadline,
      });

    if (signal?.aborted) {
      throw createAbortError();
    }

    await this._sendObject(source, { signal, onProgress, uploadDeadline });

    const handle = response.parameters?.[2];
    if (handle) {
      return { handle, filename: uploadFilename };
    }

    return {
      handle: await this._findHandleByNameDirect(
        storage,
        parent,
        uploadFilename,
        uploadDeadline,
      ),
      filename: uploadFilename,
    };
  }

  /**
   * Send SendObjectInfo. If the device rejects a duplicate name with
   * GeneralError, retry as `name (2).ext`, `name (3).ext`, and so on.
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
  async _sendObjectInfoForUpload({
    storage,
    parent,
    format,
    size,
    filename,
    dateCreated,
    dateModified,
    signal,
    uploadDeadline,
  }) {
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
        const { response } = await this._executeDirect(
          this._command(CODE.SEND_OBJECT_INFO, [storage, parent]),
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
        this._log('info', 'upload name already exists; retrying', {
          filename: uploadFilename,
          attempt: attempt + 1,
        });
      }
    }

    throw new Error(`Upload failed for "${filename}".`);
  }

  /**
   * @param {{size: number, bytes?: Uint8Array, iterable?: AsyncIterable<Uint8Array>}} source
   * @param {UploadStreamOptions} [options]
   */
  async _sendObject(source, { signal, onProgress, uploadDeadline } = {}) {
    const transactionID = this.transactionID;

    this._log('debug', 'command', {
      code: CODE.SEND_OBJECT.name,
      transactionID,
      parameters: [],
      expectsData: false,
      sendDataBytes: source.size,
    });

    let sent;
    let iterator;
    try {
      uploadTimeLeft(uploadDeadline);
      await this.write(
        this.buildContainerPacket(this._command(CODE.SEND_OBJECT)),
        uploadDeadline,
      );

      iterator = source.iterable?.[Symbol.asyncIterator]();
      sent = source.bytes
        ? await this._writeDataContainer(
            CODE.SEND_OBJECT.value,
            transactionID,
            source.bytes,
            { signal, onProgress, uploadDeadline },
          )
        : await this._writeDataContainerIterable(
            CODE.SEND_OBJECT.value,
            transactionID,
            iterator,
            source.size,
            { signal, onProgress, uploadDeadline },
          );
    } catch (error) {
      this.transportHealthy = false;
      // An iterator can still be waiting for next() when the upload ends.
      Promise.resolve()
        .then(() => iterator?.return?.())
        .catch(() => {});
      throw error;
    }

    if (sent !== source.size) {
      this.transportHealthy = false;
      throw new Error(
        `Upload ended after ${sent} bytes; expected ${source.size} bytes.`,
      );
    }

    // The response timeout starts after the last byte, not before the upload.
    const response = await this._readResponse(
      transactionID,
      Date.now() + this.transferDeadlineMs,
      CODE.SEND_OBJECT.value,
      uploadDeadline,
    );
    this._log('debug', 'response', {
      code: response.code,
      codeValue: response.codeValue,
      transactionID: response.transactionID,
    });
    if (response.codeValue !== CODE.OK.value) {
      throw new MtpResponseError(response, CODE.SEND_OBJECT.value);
    }

    return response;
  }

  async _findHandleByNameDirect(
    storageId,
    parentObjectHandle,
    filename,
    uploadDeadline,
  ) {
    const payload = await this._executeForDataDirect(
      CODE.GET_OBJECT_HANDLES,
      [storageId, 0, parentObjectHandle],
      uploadDeadline,
    );

    for (const handle of decodeUint32List(payload)) {
      if (
        (await this._getFileNameDirect(handle, uploadDeadline)) === filename
      ) {
        return handle;
      }
    }

    throw new Error(
      `Uploaded object "${filename}" was not found in the parent folder.`,
    );
  }

  close() {
    if (this._closePromise) {
      return this._closePromise;
    }

    this._closePromise = this._finishClose();
    return this._closePromise;
  }

  async _finishClose() {
    this._closing = true;
    this._discardInterruptRead();
    await this.ready.catch(() => {});
    await this._operationQueue;
    await this._recoveryPromise?.catch(() => {});

    try {
      if (this.sessionOpen && this.transportHealthy) {
        await this._closeSessionDirect();
      }
    } catch (error) {
      // The device may already be gone; closing it is still worth attempting.
      this._log('warn', 'error closing MTP session', { error });
    }

    try {
      if (this.device?.opened) {
        if (this.usbconfig) {
          await withTimeout(
            Promise.resolve().then(() =>
              this.device.releaseInterface(this.usbconfig.interfaceNumber),
            ),
            SETUP_TIMEOUT_MS,
            'Timed out while releasing the MTP interface.',
          ).catch(() => {});
        }
        await withTimeout(
          Promise.resolve().then(() => this.device.close()),
          SETUP_TIMEOUT_MS,
          'Timed out while closing the MTP device.',
        ).catch(() => {});
      }
    } finally {
      this.device = null;
      this.usbconfig = null;
      this._interruptInEndpointNumber = null;
      this.sessionOpen = false;
      this._sessionGeneration += 1;
      this._clearReceiveBuffer();
      this.state = 'closed';
      this.dispatchEvent(new Event('close'));
    }
  }
}
