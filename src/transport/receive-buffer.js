import { CONTAINER_HEADER_BYTES } from '../protocol/containers.js';

/** Accumulate USB chunks and return complete containers in receive order. */
export class ReceiveBuffer {
  #bytes = new Uint8Array(0);
  #byteLength = 0;

  get byteLength() {
    return this.#byteLength;
  }

  readContainerLength() {
    return new DataView(
      this.#bytes.buffer,
      0,
      CONTAINER_HEADER_BYTES,
    ).getUint32(0, true);
  }

  append(chunk) {
    const requiredCapacity = this.#byteLength + chunk.byteLength;
    if (requiredCapacity > this.#bytes.byteLength) {
      let capacity = Math.max(this.#bytes.byteLength, 1024);
      while (capacity < requiredCapacity) {
        capacity *= 2;
      }
      const expandedBuffer = new Uint8Array(capacity);
      expandedBuffer.set(this.#bytes.subarray(0, this.#byteLength));
      this.#bytes = expandedBuffer;
    }
    this.#bytes.set(chunk, this.#byteLength);
    this.#byteLength = requiredCapacity;
  }

  take(byteCount) {
    const bytes = this.#bytes.slice(0, byteCount);
    const remaining = this.#byteLength - byteCount;

    if (remaining === 0) {
      // Release the buffer's capacity; a large read should not pin memory
      // for the rest of the session.
      this.clear();
    } else {
      this.#bytes.copyWithin(0, byteCount, this.#byteLength);
      this.#byteLength = remaining;
    }

    return bytes;
  }

  clear() {
    this.#bytes = new Uint8Array(0);
    this.#byteLength = 0;
  }
}
