import test from 'node:test';
import assert from 'node:assert/strict';

import { selectMtpDevice } from '../e2e/detect-device.js';

function makeDevice({
  vendorId = 0x18d1,
  productId = 0x4ee2,
  productName = 'Pixel 7',
  interfaceClass = 0x06,
  interfaceSubclass = 0x01,
  interfaceProtocol = 0x01,
  interfaceName = null,
} = {}) {
  return {
    vendorId,
    productId,
    productName,
    configurations: [
      {
        interfaces: [
          {
            alternates: [
              {
                interfaceClass,
                interfaceSubclass,
                interfaceProtocol,
                interfaceName,
                endpoints: [
                  {
                    endpointNumber: 1,
                    direction: 'in',
                    type: 'bulk',
                    packetSize: 512,
                  },
                  {
                    endpointNumber: 2,
                    direction: 'out',
                    type: 'bulk',
                    packetSize: 512,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

test('selectMtpDevice finds a device with a Still Image interface', () => {
  const device = makeDevice();

  assert.equal(selectMtpDevice([device]), device);
});

test('selectMtpDevice finds a device with an Android vendor MTP interface', () => {
  const device = makeDevice({
    interfaceClass: 0xff,
    interfaceSubclass: 0xff,
    interfaceProtocol: 0x00,
    interfaceName: 'MTP',
  });

  assert.equal(selectMtpDevice([device]), device);
});

test('selectMtpDevice ignores a device without an MTP interface', () => {
  assert.equal(
    selectMtpDevice([
      makeDevice({
        interfaceClass: 0x08,
        interfaceSubclass: 0x06,
        interfaceProtocol: 0x50,
      }),
    ]),
    null,
  );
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

test('selectMtpDevice ignores an Android vendor interface without the MTP name', () => {
  assert.equal(
    selectMtpDevice([
      makeDevice({
        interfaceClass: 0xff,
        interfaceSubclass: 0xff,
        interfaceProtocol: 0x00,
        interfaceName: 'Other',
      }),
    ]),
    null,
  );
});

test('selectMtpDevice ignores an MTP interface without bulk endpoints', () => {
  const device = makeDevice();
  device.configurations[0].interfaces[0].alternates[0].endpoints = [];

  assert.equal(selectMtpDevice([device]), null);
});

test('selectMtpDevice ignores an ADB interface', () => {
  assert.equal(
    selectMtpDevice([
      makeDevice({
        interfaceClass: 0xff,
        interfaceSubclass: 0x42,
        interfaceProtocol: 0x01,
      }),
    ]),
    null,
  );
});

test('selectMtpDevice checks every configuration and the legacy alternate field', () => {
  const alternate = {
    interfaceClass: 0xff,
    interfaceSubclass: 0xff,
    interfaceProtocol: 0x00,
    interfaceName: 'MTP',
    endpoints: [
      { endpointNumber: 1, direction: 'in', type: 'bulk', packetSize: 512 },
      { endpointNumber: 2, direction: 'out', type: 'bulk', packetSize: 512 },
    ],
  };
  const device = {
    vendorId: 0x18d1,
    productId: 0x4ee2,
    configurations: [
      {
        interfaces: [
          {
            alternates: [
              {
                interfaceClass: 0x08,
                interfaceSubclass: 0x06,
                interfaceProtocol: 0x50,
                endpoints: [],
              },
            ],
          },
        ],
      },
      {
        interfaces: [{ alternate }],
      },
    ],
  };

  assert.equal(selectMtpDevice([device]), device);
});

test('selectMtpDevice handles missing configurations', () => {
  assert.equal(
    selectMtpDevice([
      { vendorId: 0x18d1, productId: 0x4ee2 },
      { vendorId: 0x18d1, productId: 0x4ee2, configurations: [] },
    ]),
    null,
  );
});
