import {
  encodeMtpString,
  normalizeBytes,
  readMtpStringAt,
  readUint16,
  readUint32,
} from './binary.js';
import { MTP_DATATYPE, OBJECT_PROPERTY, PROPERTY_FORM } from './codes.js';

const DATATYPE_ARRAY_MASK = 0x4000;

function isArrayDatatype(datatype) {
  return (
    datatype !== MTP_DATATYPE.STRING && (datatype & DATATYPE_ARRAY_MASK) !== 0
  );
}

function propertyName(code) {
  for (const key in OBJECT_PROPERTY) {
    if (OBJECT_PROPERTY[key] === code) {
      return key;
    }
  }
  return null;
}

function concatUint8Arrays(parts) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }

  return out;
}

/** Encode one value using its MTP data type. */
export function encodePropertyValue(datatype, value) {
  if (isArrayDatatype(datatype)) {
    if (!Array.isArray(value) && !ArrayBuffer.isView(value)) {
      throw new TypeError('Array property values must be an array.');
    }

    const baseType = datatype & ~DATATYPE_ARRAY_MASK;
    const values = Array.isArray(value)
      ? value
      : Array.from(/** @type {any} */ (value));
    const count = new Uint8Array(4);
    new DataView(count.buffer).setUint32(0, values.length, true);

    return concatUint8Arrays([
      count,
      ...values.map(item => encodePropertyValue(baseType, item)),
    ]);
  }

  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);

  switch (datatype) {
    case MTP_DATATYPE.NONE:
      return new Uint8Array(0);
    case MTP_DATATYPE.INT8:
      view.setInt8(0, Number(value));
      return out.subarray(0, 1);
    case MTP_DATATYPE.UINT8:
      view.setUint8(0, Number(value));
      return out.subarray(0, 1);
    case MTP_DATATYPE.INT16:
      view.setInt16(0, Number(value), true);
      return out.subarray(0, 2);
    case MTP_DATATYPE.UINT16:
      view.setUint16(0, Number(value), true);
      return out.subarray(0, 2);
    case MTP_DATATYPE.INT32:
      view.setInt32(0, Number(value), true);
      return out.subarray(0, 4);
    case MTP_DATATYPE.UINT32:
      view.setUint32(0, Number(value) >>> 0, true);
      return out.subarray(0, 4);
    case MTP_DATATYPE.INT64:
      view.setBigInt64(0, BigInt(value), true);
      return out.subarray(0, 8);
    case MTP_DATATYPE.UINT64:
      view.setBigUint64(0, BigInt(value), true);
      return out.subarray(0, 8);
    case MTP_DATATYPE.INT128:
    case MTP_DATATYPE.UINT128: {
      let number = BigInt(value);
      const limit = 1n << 128n;

      if (datatype === MTP_DATATYPE.INT128) {
        if (number < -(1n << 127n) || number >= 1n << 127n) {
          throw new RangeError('INT128 value is out of range.');
        }
        number = number < 0n ? number + limit : number;
      } else if (number < 0n || number >= limit) {
        throw new RangeError('UINT128 value is out of range.');
      }

      for (let index = 0; index < 16; index += 1) {
        out[index] = Number(number & 0xffn);
        number >>= 8n;
      }
      return out;
    }
    case MTP_DATATYPE.STRING:
      return encodeMtpString(String(value ?? ''));
    default:
      throw new RangeError(
        `Unsupported MTP data type 0x${datatype.toString(16)}`,
      );
  }
}

function decodePropertyValue(bytes, view, offset, datatype) {
  if (isArrayDatatype(datatype)) {
    if (offset + 4 > bytes.byteLength) {
      throw new RangeError('An array property value is missing its count.');
    }

    const count = view.getUint32(offset, true);
    offset += 4;
    const baseType = datatype & ~DATATYPE_ARRAY_MASK;

    if (baseType === MTP_DATATYPE.NONE) {
      throw new RangeError('An array property value needs a scalar data type.');
    }
    if (count > bytes.byteLength) {
      throw new RangeError(
        `Array property count ${count} exceeds the ${bytes.byteLength}-byte payload.`,
      );
    }

    const values = [];
    for (let index = 0; index < count; index += 1) {
      const decoded = decodePropertyValue(bytes, view, offset, baseType);
      values.push(decoded.value);
      offset = decoded.offset;
    }

    return { value: values, offset };
  }

  switch (datatype) {
    case MTP_DATATYPE.NONE:
      return { value: null, offset };
    case MTP_DATATYPE.INT8:
      return { value: view.getInt8(offset), offset: offset + 1 };
    case MTP_DATATYPE.UINT8:
      return { value: view.getUint8(offset), offset: offset + 1 };
    case MTP_DATATYPE.INT16:
      return { value: view.getInt16(offset, true), offset: offset + 2 };
    case MTP_DATATYPE.UINT16:
      return { value: view.getUint16(offset, true), offset: offset + 2 };
    case MTP_DATATYPE.INT32:
      return { value: view.getInt32(offset, true), offset: offset + 4 };
    case MTP_DATATYPE.UINT32:
      return { value: view.getUint32(offset, true), offset: offset + 4 };
    case MTP_DATATYPE.INT64:
      return { value: view.getBigInt64(offset, true), offset: offset + 8 };
    case MTP_DATATYPE.UINT64:
      return { value: view.getBigUint64(offset, true), offset: offset + 8 };
    case MTP_DATATYPE.INT128:
    case MTP_DATATYPE.UINT128:
      if (offset + 16 > bytes.byteLength) {
        throw new RangeError('The 128-bit property value is truncated.');
      }
      return {
        value: bytes.slice(offset, offset + 16),
        offset: offset + 16,
      };
    case MTP_DATATYPE.STRING: {
      const { text, offset: nextOffset } = readMtpStringAt(bytes, offset);
      return { value: text, offset: nextOffset };
    }
    default:
      throw new RangeError(
        `Unsupported MTP data type 0x${datatype.toString(16)}`,
      );
  }
}

/**
 * @typedef {object} PropertyDescriptor
 * @property {number} dataType
 * @property {number} getSet
 * @property {any} defaultValue
 * @property {number} formFlag
 * @property {object|null} form
 */

/**
 * @typedef {PropertyDescriptor & {
 *   devicePropertyCode: number,
 *   currentValue: any
 * }} DevicePropDesc
 */

/**
 * @typedef {PropertyDescriptor & {
 *   objectPropertyCode: number,
 *   groupCode: number
 * }} ObjectPropDesc
 */

/**
 * Decode a single property value payload. Trailing bytes are ignored because
 * some devices pad the dataset.
 * @param {ArrayBuffer|Uint8Array} input
 * @param {number} datatype
 * @returns {any}
 */
export function decodePropertyValueData(input, datatype) {
  const bytes = normalizeBytes(input);

  if (bytes.byteLength === 0) {
    if (datatype === MTP_DATATYPE.NONE) {
      return null;
    }
    if (datatype === MTP_DATATYPE.STRING) {
      return '';
    }
    throw new RangeError('The property value is empty.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return decodePropertyValue(bytes, view, 0, datatype).value;
}

function readPropertyForm(bytes, view, offset, datatype, formFlag) {
  switch (formFlag) {
    case PROPERTY_FORM.NONE:
      return { form: null, offset };

    case PROPERTY_FORM.RANGE: {
      const min = decodePropertyValue(bytes, view, offset, datatype);
      const max = decodePropertyValue(bytes, view, min.offset, datatype);
      const step = decodePropertyValue(bytes, view, max.offset, datatype);

      return {
        form: {
          type: 'range',
          min: min.value,
          max: max.value,
          step: step.value,
        },
        offset: step.offset,
      };
    }

    case PROPERTY_FORM.ENUMERATION: {
      if (offset + 2 > bytes.byteLength) {
        throw new RangeError('The property form is missing its value count.');
      }

      const count = view.getUint16(offset, true);
      offset += 2;

      if (count > bytes.byteLength) {
        throw new RangeError(
          `Property form count ${count} exceeds the ${bytes.byteLength}-byte payload.`,
        );
      }

      const values = [];
      for (let index = 0; index < count; index += 1) {
        const decoded = decodePropertyValue(bytes, view, offset, datatype);
        values.push(decoded.value);
        offset = decoded.offset;
      }

      return { form: { type: 'enumeration', values }, offset };
    }

    case PROPERTY_FORM.DATE_TIME:
    case PROPERTY_FORM.REGULAR_EXPRESSION: {
      if (offset >= bytes.byteLength) {
        throw new RangeError('The property form is missing its string value.');
      }

      const { text, offset: nextOffset } = readMtpStringAt(bytes, offset);
      return {
        form: {
          type:
            formFlag === PROPERTY_FORM.DATE_TIME
              ? 'dateTime'
              : 'regularExpression',
          value: text,
        },
        offset: nextOffset,
      };
    }

    case PROPERTY_FORM.FIXED_LENGTH_ARRAY:
    case PROPERTY_FORM.BYTE_ARRAY: {
      if (offset + 2 > bytes.byteLength) {
        throw new RangeError('The property form is missing its value count.');
      }

      const count = view.getUint16(offset, true);
      return {
        form: {
          type:
            formFlag === PROPERTY_FORM.FIXED_LENGTH_ARRAY
              ? 'fixedLengthArray'
              : 'byteArray',
          count,
        },
        offset: offset + 2,
      };
    }

    case PROPERTY_FORM.LONG_STRING:
      return { form: { type: 'longString' }, offset };

    default:
      return { form: null, offset };
  }
}

/**
 * Decode a DevicePropDesc dataset.
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {DevicePropDesc}
 */
export function decodeDevicePropDesc(input) {
  const bytes = normalizeBytes(input);
  if (bytes.byteLength < 5) {
    throw new RangeError(
      `DevicePropDesc is too short: ${bytes.byteLength} bytes`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const devicePropertyCode = view.getUint16(offset, true);
  offset += 2;
  const dataType = view.getUint16(offset, true);
  offset += 2;
  const getSet = view.getUint8(offset);
  offset += 1;

  const defaultValue = decodePropertyValue(bytes, view, offset, dataType);
  offset = defaultValue.offset;

  if (dataType === MTP_DATATYPE.STRING && offset >= bytes.byteLength) {
    return {
      devicePropertyCode,
      dataType,
      getSet,
      defaultValue: defaultValue.value,
      currentValue: null,
      formFlag: PROPERTY_FORM.NONE,
      form: null,
    };
  }

  const currentValue = decodePropertyValue(bytes, view, offset, dataType);
  offset = currentValue.offset;

  let formFlag = PROPERTY_FORM.NONE;
  if (offset < bytes.byteLength) {
    formFlag = view.getUint8(offset);
    offset += 1;
  }

  const { form } = readPropertyForm(bytes, view, offset, dataType, formFlag);

  return {
    devicePropertyCode,
    dataType,
    getSet,
    defaultValue: defaultValue.value,
    currentValue: currentValue.value,
    formFlag,
    form,
  };
}

/**
 * Decode an ObjectPropDesc dataset.
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {ObjectPropDesc}
 */
export function decodeObjectPropDesc(input) {
  const bytes = normalizeBytes(input);
  if (bytes.byteLength < 5) {
    throw new RangeError(
      `ObjectPropDesc is too short: ${bytes.byteLength} bytes`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const objectPropertyCode = view.getUint16(offset, true);
  offset += 2;
  const dataType = view.getUint16(offset, true);
  offset += 2;
  const getSet = view.getUint8(offset);
  offset += 1;

  const defaultValue = decodePropertyValue(bytes, view, offset, dataType);
  offset = defaultValue.offset;

  if (offset + 4 > bytes.byteLength) {
    throw new RangeError('ObjectPropDesc is missing its group code.');
  }

  const groupCode = view.getUint32(offset, true);
  offset += 4;

  let formFlag = PROPERTY_FORM.NONE;
  if (offset < bytes.byteLength) {
    formFlag = view.getUint8(offset);
    offset += 1;
  }

  const { form } = readPropertyForm(bytes, view, offset, dataType, formFlag);

  return {
    objectPropertyCode,
    dataType,
    getSet,
    defaultValue: defaultValue.value,
    groupCode,
    formFlag,
    form,
  };
}

/**
 * Encode a property list for SendObjectPropList.
 * @param {Array<{handle?: number, property: number, datatype: number, value: any}>} entries
 * @returns {Uint8Array}
 */
export function encodeObjectPropList(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('entries must be an array.');
  }

  const parts = entries.map(entry => {
    const datatype = readUint16(
      entry.datatype ?? MTP_DATATYPE.UINT32,
      'datatype',
    );
    const head = new Uint8Array(8);
    const view = new DataView(head.buffer);
    view.setUint32(0, readUint32(entry.handle ?? 0, 'handle'), true);
    view.setUint16(4, readUint16(entry.property, 'property'), true);
    view.setUint16(6, datatype, true);
    return [head, encodePropertyValue(datatype, entry.value)];
  });

  const total =
    4 +
    parts.reduce(
      (sum, [head, value]) => sum + head.byteLength + value.byteLength,
      0,
    );
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, entries.length, true);

  let offset = 4;
  for (const [head, value] of parts) {
    out.set(head, offset);
    offset += head.byteLength;
    out.set(value, offset);
    offset += value.byteLength;
  }

  return out;
}

/**
 * Decode a property list from GetObjectPropList.
 * @param {ArrayBuffer|Uint8Array} input
 */
export function decodeObjectPropList(input) {
  const bytes = normalizeBytes(input);
  if (bytes.byteLength < 4) {
    throw new RangeError(
      `Property list is too short: ${bytes.byteLength} bytes`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  const elements = [];
  let offset = 4;

  for (let i = 0; i < count; i += 1) {
    if (offset + 8 > bytes.byteLength) {
      break;
    }
    const handle = view.getUint32(offset, true);
    offset += 4;
    const property = view.getUint16(offset, true);
    offset += 2;
    const datatype = view.getUint16(offset, true);
    offset += 2;

    const decoded = decodePropertyValue(bytes, view, offset, datatype);
    offset = decoded.offset;

    elements.push({
      handle,
      property,
      propertyName: propertyName(property),
      datatype,
      value: decoded.value,
    });
  }

  return { count, elements };
}
