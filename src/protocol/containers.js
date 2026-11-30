import { CODE, EVENT, findName } from './codes.js';

const TYPE = [
  'undefined',
  'Command Block',
  'Data Block',
  'Response Block',
  'Event Block',
];

/** MTP command container type. */
export const COMMAND_BLOCK = 1;
/** MTP data container type. */
export const DATA_BLOCK = 2;
/** MTP response container type. */
export const RESPONSE_BLOCK = 3;
/** MTP event container type. */
export const EVENT_BLOCK = 4;
/** Byte length of the fixed MTP container header. */
export const CONTAINER_HEADER_BYTES = 12;
/** Largest event container with up to 3 parameters. */
export const MAX_EVENT_CONTAINER_BYTES = CONTAINER_HEADER_BYTES + 3 * 4;

/** Write the fixed MTP container header into a DataView. */
export function writeContainerHeader(view, length, type, code, transactionId) {
  view.setUint32(0, length, true);
  view.setUint16(4, type, true);
  view.setUint16(6, code, true);
  view.setUint32(8, transactionId >>> 0, true);
}

/**
 * Build an MTP container. Exported as a pure function so it can be tested
 * without a USB device.
 * @param {number} transactionId
 * @param {{type: number, code: number, payload?: number[]}} container
 * @returns {ArrayBuffer}
 */
export function buildContainerPacket(transactionId, container) {
  const payload = container.payload ?? [];
  const packetLength = CONTAINER_HEADER_BYTES + payload.length * 4;
  const buf = new ArrayBuffer(packetLength);
  const bytes = new DataView(buf);

  writeContainerHeader(
    bytes,
    packetLength,
    container.type,
    container.code,
    transactionId,
  );

  payload.forEach((element, index) => {
    bytes.setUint32(CONTAINER_HEADER_BYTES + index * 4, element >>> 0, true);
  });

  return buf;
}

/**
 * Parse an MTP container from a DataView. `length` should be the container
 * length from the header; the view may contain additional bytes beyond it.
 * @param {DataView} bytes
 * @param {number} [length]
 */
export function parseContainerPacket(bytes, length) {
  if (!(bytes instanceof DataView)) {
    throw new TypeError('parseContainerPacket expects a DataView');
  }
  if (bytes.byteLength < CONTAINER_HEADER_BYTES) {
    throw new RangeError(
      `MTP container is too short: ${bytes.byteLength} bytes`,
    );
  }

  const containerLength = bytes.getUint32(0, true);
  if (containerLength < CONTAINER_HEADER_BYTES) {
    throw new RangeError(`Invalid MTP container length: ${containerLength}`);
  }

  const end = Math.min(
    length ?? containerLength,
    containerLength,
    bytes.byteLength,
  );
  const typeValue = bytes.getUint16(4, true);
  const codeValue = bytes.getUint16(6, true);
  const parameters = [];

  for (let offset = CONTAINER_HEADER_BYTES; offset + 4 <= end; offset += 4) {
    parameters.push(bytes.getUint32(offset, true));
  }

  return {
    type: TYPE[typeValue] ?? `Unknown (${typeValue})`,
    typeValue,
    code: findName(typeValue === EVENT_BLOCK ? EVENT : CODE, codeValue),
    codeValue,
    transactionID: bytes.getUint32(8, true),
    length: containerLength,
    payload: bytes.buffer.slice(
      bytes.byteOffset + CONTAINER_HEADER_BYTES,
      bytes.byteOffset + end,
    ),
    parameters,
  };
}

/** Decode the complete event container from a USB interrupt transfer. */
export function parseInterruptEvent(data, maxContainerLength) {
  if (
    !(data instanceof DataView) ||
    data.byteLength < CONTAINER_HEADER_BYTES ||
    data.byteLength > Math.min(MAX_EVENT_CONTAINER_BYTES, maxContainerLength) ||
    (data.byteLength - CONTAINER_HEADER_BYTES) % 4 !== 0 ||
    data.getUint32(0, true) !== data.byteLength ||
    data.getUint16(4, true) !== EVENT_BLOCK
  ) {
    throw new Error(
      'Invalid MTP event container on the USB interrupt endpoint.',
    );
  }

  return parseContainerPacket(data);
}
