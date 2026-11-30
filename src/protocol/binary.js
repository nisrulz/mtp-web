/** Read the bytes of an ArrayBuffer or view without copying them. */
export function normalizeBytes(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected an ArrayBuffer or a typed array.');
}

/** Validate an unsigned 16-bit integer argument. */
export function readUint16(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`${name} must be an unsigned 16-bit integer.`);
  }
  return value;
}

/** Validate an unsigned 32-bit integer argument. */
export function readUint32(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`${name} must be an unsigned 32-bit integer.`);
  }
  return value;
}

const MAX_STRING_LENGTH = 254;

/** Read one MTP string and return its text and the offset of the next field. */
export function readMtpStringAt(bytes, offset) {
  if (offset >= bytes.byteLength) {
    return { text: '', offset };
  }

  const declaredUnits = bytes[offset];
  const textOffset = offset + 1;
  if (declaredUnits === 0) {
    return { text: '', offset: textOffset };
  }

  const availableUnits = Math.floor((bytes.byteLength - textOffset) / 2);
  // The count includes the terminating NUL, which is not part of the value.
  const textUnits = Math.min(declaredUnits - 1, availableUnits);
  const text =
    textUnits > 0
      ? new TextDecoder('utf-16le').decode(
          bytes.subarray(textOffset, textOffset + textUnits * 2),
        )
      : '';

  return { text, offset: textOffset + declaredUnits * 2 };
}

/**
 * Decode an MTP string (1-byte count including the NUL terminator, followed
 * by UTF-16LE code units).
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {string}
 */
export function decodeMtpString(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return readMtpStringAt(bytes, 0).text;
}

/**
 * Encode an MTP string: 1-byte count (value length plus the NUL), then
 * UTF-16LE code units, then a 2-byte NUL.
 * @param {string} value
 * @returns {Uint8Array}
 */
export function encodeMtpString(value) {
  const text = String(value ?? '');
  if (text.length > MAX_STRING_LENGTH) {
    throw new RangeError(
      `MTP strings are limited to ${MAX_STRING_LENGTH} characters`,
    );
  }
  if (text.length === 0) {
    return new Uint8Array([0]);
  }

  const out = new Uint8Array(1 + (text.length + 1) * 2);
  out[0] = text.length + 1;
  const view = new DataView(out.buffer, 1, text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    view.setUint16(i * 2, text.charCodeAt(i), true);
  }
  return out;
}

/**
 * @param {DataView} view
 * @param {number} offset
 * @param {2|4} elementSize Bytes per element after the UINT32 count.
 * @param {string} [truncatedMessage] Error for an incomplete list. Omit to read the available elements.
 */
export function readCountedUnsignedList(
  view,
  offset,
  elementSize,
  truncatedMessage,
) {
  const valuesOffset = offset + 4;
  if (valuesOffset > view.byteLength) {
    if (truncatedMessage) {
      throw new RangeError(truncatedMessage);
    }
    return { values: [], offset };
  }

  const declaredCount = view.getUint32(offset, true);
  const availableCount = Math.floor(
    (view.byteLength - valuesOffset) / elementSize,
  );
  if (declaredCount > availableCount && truncatedMessage) {
    throw new RangeError(truncatedMessage);
  }

  const count = Math.min(declaredCount, availableCount);
  const values = [];
  for (let index = 0; index < count; index += 1) {
    const valueOffset = valuesOffset + index * elementSize;
    values.push(
      elementSize === 2
        ? view.getUint16(valueOffset, true)
        : view.getUint32(valueOffset, true),
    );
  }

  return { values, offset: valuesOffset + count * elementSize };
}

function decodeCountedUnsignedList(input, elementSize) {
  const bytes = normalizeBytes(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return readCountedUnsignedList(view, 0, elementSize).values;
}

/** Decode a data payload that holds a uint32 count and that many uint16s. */
export function decodeUint16List(input) {
  return decodeCountedUnsignedList(input, 2);
}

/** Encode a uint32 count followed by that many uint32s. */
export function encodeUint32List(values) {
  if (!Array.isArray(values)) {
    throw new TypeError('values must be an array of unsigned 32-bit integers.');
  }

  const out = new Uint8Array(4 + values.length * 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, values.length, true);

  values.forEach((value, index) => {
    view.setUint32(4 + index * 4, readUint32(value, `values[${index}]`), true);
  });

  return out;
}

/** Decode a data payload that holds a uint32 count and that many uint32s. */
export function decodeUint32List(input) {
  return decodeCountedUnsignedList(input, 4);
}
