import { CODE, findName } from './codes.js';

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
