import test from 'node:test';
import assert from 'node:assert/strict';

import { selectMtpDevice } from '../e2e/detect-device.js';

function makeDevice({
  vendorId = 0x18d1,
  productId = 0x4ee2,
  productName = 'Pixel 7',
  interfaceClass = 0x06,
} = {}) {
  return {
    vendorId,
    productId,
    productName,
    configurations: [{ interfaces: [{ alternates: [{ interfaceClass }] }] }],
  };
}

test('selectMtpDevice finds a device with a Still Image interface', () => {
  const device = makeDevice();

  assert.equal(selectMtpDevice([device]), device);
});

test('selectMtpDevice ignores a device without an MTP interface', () => {
  assert.equal(selectMtpDevice([makeDevice({ interfaceClass: 0x08 })]), null);
});

test('selectMtpDevice honors the vendor and product filter', () => {
  const device = makeDevice({ vendorId: 0x1234, productId: 0x5678 });

  assert.equal(
    selectMtpDevice([device], { vendorId: 0x1234, productId: 0x5678 }),
    device,
  );
  assert.equal(selectMtpDevice([device], { vendorId: 0x18d1 }), null);
});

test('selectMtpDevice returns null when the list is empty', () => {
  assert.equal(selectMtpDevice([]), null);
});
