const USB_CLASS_STILL_IMAGE = 0x06;
const USB_CLASS_VENDOR = 0xff;
const USB_SUBCLASS_ADB = 0x42;
const USB_SUBCLASS_STILL_IMAGE_CAPTURE = 0x01;
const USB_PROTOCOL_PTP = 0x01;

function mtpInterfaceType(alternate) {
  if (
    alternate.interfaceClass === USB_CLASS_STILL_IMAGE &&
    alternate.interfaceSubclass === USB_SUBCLASS_STILL_IMAGE_CAPTURE &&
    alternate.interfaceProtocol === USB_PROTOCOL_PTP
  ) {
    return 'still-image';
  }
  if (
    alternate.interfaceClass === USB_CLASS_VENDOR &&
    alternate.interfaceSubclass === 0xff &&
    alternate.interfaceProtocol === 0 &&
    alternate.interfaceName === 'MTP'
  ) {
    return 'android';
  }
  return null;
}

function bulkEndpointPair(alternate) {
  const endpoints = alternate.endpoints ?? [];
  const inEndpoint = endpoints.find(
    endpoint => endpoint.direction === 'in' && endpoint.type === 'bulk',
  );
  const outEndpoint = endpoints.find(
    endpoint => endpoint.direction === 'out' && endpoint.type === 'bulk',
  );
  return inEndpoint && outEndpoint ? { inEndpoint, outEndpoint } : null;
}

function hasMtpInterface(configuration, interfaceType) {
  return (configuration.interfaces ?? []).some(iface =>
    getAlternates(iface).some(
      alternate =>
        mtpInterfaceType(alternate) === interfaceType &&
        bulkEndpointPair(alternate) != null,
    ),
  );
}

function getAlternates(iface) {
  if (iface.alternates?.length) {
    return iface.alternates;
  }
  return iface.alternate ? [iface.alternate] : [];
}

/**
 * Return true when the device exposes a usable MTP interface.
 * @param {USBDevice|null|undefined} device
 */
export function isMtpDevice(device) {
  return (device?.configurations ?? []).some(configuration =>
    (configuration.interfaces ?? []).some(iface =>
      getAlternates(iface).some(
        alternate =>
          mtpInterfaceType(alternate) !== null &&
          bulkEndpointPair(alternate) !== null,
      ),
    ),
  );
}

/**
 * Find the configuration with the highest-priority MTP interface.
 * @param {USBConfiguration|null|undefined} current
 * @param {readonly USBConfiguration[]} configurations
 */
export function findMtpConfiguration(current, configurations) {
  const candidates = current ? [current, ...configurations] : configurations;
  return (
    candidates.find(configuration =>
      hasMtpInterface(configuration, 'still-image'),
    ) ??
    candidates.find(configuration =>
      hasMtpInterface(configuration, 'android'),
    ) ??
    current ??
    configurations[0]
  );
}

/**
 * Find usable bulk interfaces at the best available priority.
 * @param {USBConfiguration|null|undefined} configuration
 */
export function findMtpInterfaceCandidates(configuration) {
  if (configuration == null) {
    throw new Error('The USB device has no active configuration.');
  }

  const stillImage = [];
  const androidMtp = [];
  const fallback = [];
  let sawAdb = false;

  for (const iface of configuration.interfaces ?? []) {
    for (const alternate of getAlternates(iface)) {
      const endpoints = bulkEndpointPair(alternate);
      if (!endpoints) {
        continue;
      }

      const isAdb =
        alternate.interfaceClass === USB_CLASS_VENDOR &&
        alternate.interfaceSubclass === USB_SUBCLASS_ADB;
      if (isAdb) {
        sawAdb = true;
        continue;
      }

      const { inEndpoint, outEndpoint } = endpoints;
      const interruptIn = alternate.endpoints?.find(
        endpoint =>
          endpoint.direction === 'in' && endpoint.type === 'interrupt',
      );
      const candidate = {
        interfaceNumber: iface.interfaceNumber,
        alternateSetting: alternate.alternateSetting ?? 0,
        outEPnum: outEndpoint.endpointNumber,
        inEPnum: inEndpoint.endpointNumber,
        outPacketSize: outEndpoint.packetSize || 512,
        inPacketSize: inEndpoint.packetSize || 512,
        interruptInEndpointNumber: interruptIn?.endpointNumber,
      };

      const interfaceType = mtpInterfaceType(alternate);
      if (interfaceType === 'still-image') {
        stillImage.push(candidate);
      } else if (interfaceType === 'android') {
        androidMtp.push(candidate);
      } else {
        fallback.push(candidate);
      }
    }
  }

  if (stillImage.length > 0) {
    return { candidates: stillImage, isFallback: false };
  }

  if (androidMtp.length > 0) {
    return { candidates: androidMtp, isFallback: false };
  }

  if (fallback.length > 0) {
    return { candidates: fallback, isFallback: true };
  }

  if (sawAdb) {
    throw new Error(
      'Only the Android Debug Bridge (ADB) interface is available. ' +
        'Disable USB debugging or close ADB, then reconnect the device.',
    );
  }

  throw new Error(
    'Could not find a usable USB interface with bulk IN/OUT endpoints.',
  );
}
