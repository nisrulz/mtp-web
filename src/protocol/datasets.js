import {
  encodeMtpString,
  normalizeBytes,
  readCountedUnsignedList,
  readMtpStringAt,
  readUint16,
  readUint32,
} from './binary.js';
import { OBJECT_FORMAT, STORAGE_ACCESS } from './codes.js';

const DEVICE_INFO_TOO_SHORT = 'The DeviceInfo dataset is too short.';

function readDeviceInfoCodeList(view, offset) {
  return readCountedUnsignedList(view, offset, 2, DEVICE_INFO_TOO_SHORT);
}

/**
 * Decode a PTP DeviceInfo dataset.
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {object}
 */
export function decodeDeviceInfo(input) {
  const bytes = normalizeBytes(input);
  if (bytes.byteLength < 8) {
    throw new RangeError(
      `The DeviceInfo dataset is too short: ${bytes.byteLength} bytes`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const standardVersion = view.getUint16(offset, true);
  offset += 2;
  const vendorExtensionID = view.getUint32(offset, true);
  offset += 4;
  const vendorExtensionVersion = view.getUint16(offset, true);
  offset += 2;

  const description = readMtpStringAt(bytes, offset);
  offset = description.offset;

  if (offset + 2 > bytes.byteLength) {
    throw new RangeError(DEVICE_INFO_TOO_SHORT);
  }

  const functionalMode = view.getUint16(offset, true);
  offset += 2;

  const operations = readDeviceInfoCodeList(view, offset);
  offset = operations.offset;
  const events = readDeviceInfoCodeList(view, offset);
  offset = events.offset;
  const properties = readDeviceInfoCodeList(view, offset);
  offset = properties.offset;
  const captureFormats = readDeviceInfoCodeList(view, offset);
  offset = captureFormats.offset;
  const imageFormats = readDeviceInfoCodeList(view, offset);

  offset = imageFormats.offset;

  const manufacturer = readMtpStringAt(bytes, offset);
  offset = manufacturer.offset;
  const model = readMtpStringAt(bytes, offset);
  offset = model.offset;
  const deviceVersion = readMtpStringAt(bytes, offset);
  offset = deviceVersion.offset;
  const serialNumber = readMtpStringAt(bytes, offset);

  return {
    StandardVersion: standardVersion,
    VendorExtensionID: vendorExtensionID,
    VendorExtensionVersion: vendorExtensionVersion,
    VendorExtensionDescription: description.text,
    FunctionalMode: functionalMode,
    OperationsSupported: operations.values,
    EventsSupported: events.values,
    DevicePropertiesSupported: properties.values,
    CaptureFormats: captureFormats.values,
    ImageFormats: imageFormats.values,
    Manufacturer: manufacturer.text,
    Model: model.text,
    DeviceVersion: deviceVersion.text,
    SerialNumber: serialNumber.text,
  };
}

/**
 * Format a Date as an MTP date string: YYYYMMDDThhmmss in UTC.
 * @param {Date} [date]
 * @returns {string}
 */
export function encodeMtpDate(date = new Date()) {
  const iso = date.toISOString();
  return (
    iso.slice(0, 4) +
    iso.slice(5, 7) +
    iso.slice(8, 10) +
    'T' +
    iso.slice(11, 13) +
    iso.slice(14, 16) +
    iso.slice(17, 19)
  );
}

/**
 * Encode an ObjectInfo dataset for SendObjectInfo.
 * @param {object} [info]
 * @param {string} [info.filename]
 * @param {number} [info.storageId]
 * @param {number} [info.parent] Parent object handle.
 * @param {number} [info.format] Object format code.
 * @param {number} [info.size] Object size in bytes.
 * @param {number} [info.protectionStatus]
 * @param {number} [info.associationType]
 * @param {number} [info.associationDescription]
 * @param {number} [info.sequenceNumber]
 * @param {string} [info.dateCreated] MTP date string.
 * @param {string} [info.dateModified] MTP date string.
 * @param {string} [info.keywords]
 * @returns {Uint8Array}
 */
export function encodeObjectInfo(info = {}) {
  const filename = encodeMtpString(info.filename ?? '');
  const dateCreated = encodeMtpString(info.dateCreated ?? '');
  const dateModified = encodeMtpString(info.dateModified ?? '');
  const keywords = encodeMtpString(info.keywords ?? '');
  const storageId = readUint32(info.storageId ?? 0, 'storageId');
  const format = readUint16(info.format ?? OBJECT_FORMAT.UNDEFINED, 'format');
  const protectionStatus = readUint16(
    info.protectionStatus ?? 0,
    'protectionStatus',
  );
  const parent = readUint32(info.parent ?? 0, 'parent');
  const associationType = readUint16(
    info.associationType ?? 0,
    'associationType',
  );
  const associationDescription = readUint32(
    info.associationDescription ?? 0,
    'associationDescription',
  );
  const sequenceNumber = readUint32(info.sequenceNumber ?? 0, 'sequenceNumber');

  const fixed = 52;
  const objectSize = info.size ?? 0;
  if (
    !Number.isInteger(objectSize) ||
    objectSize < 0 ||
    objectSize > 0xffffffff
  ) {
    throw new RangeError(
      'ObjectInfo size must fit in an unsigned 32-bit value.',
    );
  }

  const out = new Uint8Array(
    fixed +
      filename.byteLength +
      dateCreated.byteLength +
      dateModified.byteLength +
      keywords.byteLength,
  );
  const view = new DataView(out.buffer);

  let offset = 0;
  view.setUint32(offset, storageId, true);
  offset += 4;
  view.setUint16(offset, format, true);
  offset += 2;
  view.setUint16(offset, protectionStatus, true);
  offset += 2;
  view.setUint32(offset, objectSize, true);
  offset += 4;
  // Thumbnail format, size, width and height (14 bytes).
  offset += 14;
  // Image width, height and bit depth (12 bytes).
  offset += 12;
  view.setUint32(offset, parent, true);
  offset += 4;
  view.setUint16(offset, associationType, true);
  offset += 2;
  view.setUint32(offset, associationDescription, true);
  offset += 4;
  view.setUint32(offset, sequenceNumber, true);
  offset += 4;

  out.set(filename, offset);
  offset += filename.byteLength;
  out.set(dateCreated, offset);
  offset += dateCreated.byteLength;
  out.set(dateModified, offset);
  offset += dateModified.byteLength;
  out.set(keywords, offset);

  return out;
}

/**
 * Decode an ObjectInfo dataset.
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {import('../mtp.d.ts').ObjectInfoData}
 */
export function decodeObjectInfo(input) {
  const bytes = normalizeBytes(input);
  if (bytes.byteLength < 52) {
    throw new RangeError(`ObjectInfo is too short: ${bytes.byteLength} bytes`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = {
    storageId: view.getUint32(0, true),
    format: view.getUint16(4, true),
    protectionStatus: view.getUint16(6, true),
    size: view.getUint32(8, true),
    parent: view.getUint32(38, true),
    associationType: view.getUint16(42, true),
    associationDescription: view.getUint32(44, true),
    sequenceNumber: view.getUint32(48, true),
    filename: '',
    dateCreated: '',
    dateModified: '',
    keywords: '',
  };

  let offset = 52;
  let next;

  next = readMtpStringAt(bytes, offset);
  result.filename = next.text;
  offset = next.offset;

  next = readMtpStringAt(bytes, offset);
  result.dateCreated = next.text;
  offset = next.offset;

  next = readMtpStringAt(bytes, offset);
  result.dateModified = next.text;
  offset = next.offset;

  next = readMtpStringAt(bytes, offset);
  result.keywords = next.text;

  return result;
}

/** Decode a StorageInfo dataset. */
export function decodeStorageInfo(payload) {
  const bytes = normalizeBytes(payload);
  if (bytes.byteLength < 26) {
    throw new RangeError(`StorageInfo is too short: ${bytes.byteLength} bytes`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const storageType = view.getUint16(offset, true);
  offset += 2;
  const filesystemType = view.getUint16(offset, true);
  offset += 2;
  const accessCapability = view.getUint16(offset, true);
  offset += 2;
  const maxCapacity = Number(view.getBigUint64(offset, true));
  offset += 8;
  const freeSpaceInBytes = Number(view.getBigUint64(offset, true));
  offset += 8;
  const freeSpaceInObjects = view.getUint32(offset, true);
  offset += 4;

  const description = readMtpStringAt(bytes, offset);
  offset = description.offset;
  const volumeLabel = readMtpStringAt(bytes, offset);

  return {
    storageType,
    filesystemType,
    accessCapability,
    readOnly: accessCapability !== STORAGE_ACCESS.READ_WRITE,
    maxCapacity,
    freeSpaceInBytes,
    freeSpaceInObjects,
    description: description.text,
    volumeLabel: volumeLabel.text,
  };
}
