// Find a connected device that exposes a Still Image interface. The browser
// test needs the vendor ID, product ID and product name before it starts.
import { fileURLToPath } from 'node:url';

import { usb } from 'usb';

const USB_CLASS_STILL_IMAGE = 0x06;

function hasMtpInterface(device) {
  return (device.configurations ?? []).some(configuration =>
    (configuration.interfaces ?? []).some(iface =>
      (iface.alternates ?? []).some(
        alternate => alternate?.interfaceClass === USB_CLASS_STILL_IMAGE,
      ),
    ),
  );
}

/**
 * Pick the first device with an MTP interface.
 * @param {Array<{vendorId: number, productId: number, configurations?: object[]}>} devices
 * @param {{vendorId?: number|null, productId?: number|null}} filter
 */
export function selectMtpDevice(
  devices,
  { vendorId = null, productId = null } = {},
) {
  return (
    devices.find(
      device =>
        hasMtpInterface(device) &&
        (vendorId == null || device.vendorId === vendorId) &&
        (productId == null || device.productId === productId),
    ) ?? null
  );
}

/**
 * Find the first connected MTP device.
 * @param {{vendorId?: number|null, productId?: number|null}} filter
 */
export async function findConnectedDevice(filter = {}) {
  const devices = await usb.getDevices();
  return selectMtpDevice(devices, filter);
}

// The E2E suite runs this file as a child process. The suite must not load the
// native usb module: it keeps Chrome from opening the device.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const device = await findConnectedDevice();
  process.stdout.write(
    `${JSON.stringify(
      device
        ? {
            vendorId: device.vendorId,
            productId: device.productId,
            productName: device.productName,
          }
        : null,
    )}\n`,
  );
}
