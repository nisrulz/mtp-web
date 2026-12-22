// Hardware smoke test: connects to the first MTP device, reads the newest file
// at or below 32 MiB and writes it to the current directory.
//
//   make manual-test
//
// Set MTP_VENDOR_ID, MTP_PRODUCT_ID, MTP_FILE_EXTENSION and MTP_MAX_BYTES to
// change the target. Vendor and product IDs are hexadecimal. The extension is a
// suffix such as .ibf. The size limit is in bytes.
//
import fs from 'node:fs';
import path from 'node:path';
import Mtp, { OBJECT_FORMAT } from 'mtp-web';
import { usb } from 'usb';

import { startPtpcameradGuard } from './macos-ptp.js';

const vendorId = parseHex(process.env.MTP_VENDOR_ID);
const productId = parseHex(process.env.MTP_PRODUCT_ID);
const extension = process.env.MTP_FILE_EXTENSION ?? '';
const maxBytes = parsePositiveInteger(
  process.env.MTP_MAX_BYTES,
  32 * 1024 * 1024,
);

function parseHex(value) {
  if (value == null || value === '') {
    return null;
  }
  return Number.parseInt(value.replace(/^0x/i, ''), 16);
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function hasMtpInterface(device) {
  return (device.configurations ?? []).some(configuration =>
    (configuration.interfaces ?? []).some(iface =>
      (iface.alternates ?? []).some(
        alternate => alternate?.interfaceClass === 0x06,
      ),
    ),
  );
}

async function findDevice() {
  const devices = await usb.getDevices();
  const matches = devices.filter(
    candidate =>
      (vendorId == null || candidate.vendorId === vendorId) &&
      (productId == null || candidate.productId === productId),
  );

  return matches.find(hasMtpInterface) ?? null;
}

const device = await findDevice();
if (device == null) {
  console.error('No MTP device found. Connect a phone in File Transfer mode.');
  process.exit(1);
}

startPtpcameradGuard();
const mtp = new Mtp(vendorId, productId, device);

async function findNewestFile() {
  let handles = await mtp.getObjectHandles(0xffffffff, 0, 0);
  if (handles.length === 0) {
    handles = await mtp.getObjectHandles(0xffffffff, 0, 0xffffffff);
  }

  handles.sort((a, b) => b - a);

  let skippedForSize = false;
  for (const handle of handles) {
    const { filename, format, size } = await mtp.getObjectInfo(handle);
    if (format === OBJECT_FORMAT.ASSOCIATION) {
      continue;
    }
    if (extension && !filename.endsWith(extension)) {
      continue;
    }
    if (size > maxBytes) {
      skippedForSize = true;
      continue;
    }
    return { handle, filename };
  }

  if (skippedForSize) {
    throw new Error(
      `No file at or below ${maxBytes} bytes was found. Raise MTP_MAX_BYTES.`,
    );
  }
  throw new Error(
    extension
      ? `No ${extension} object found on the device.`
      : 'No file found on the device.',
  );
}

mtp.addEventListener('error', event => {
  process.exitCode = 1;
  console.error('MTP error:', event.error ?? event);
});

mtp.addEventListener('ready', async () => {
  try {
    await mtp.openSession();
    const { handle: objectHandle, filename: fileName } = await findNewestFile();

    const outputName = path.basename(fileName);
    const hasControlCharacter = [...outputName].some(character => {
      const code = character.codePointAt(0);
      return code <= 0x1f || code === 0x7f;
    });
    if (outputName !== fileName || hasControlCharacter) {
      throw new Error(`Refusing unsafe object name: ${fileName}`);
    }

    const array = await mtp.getFile(objectHandle, outputName);
    fs.writeFileSync(outputName, array);
    console.log(`Wrote ${outputName} (${array.byteLength} bytes)`);
  } catch (error) {
    process.exitCode = 1;
    console.error('MTP read failed:', error);
  } finally {
    await mtp.close();
  }
});
