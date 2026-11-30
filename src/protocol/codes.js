/** MTP operation and response codes. */
export const CODE = {
  GET_DEVICE_INFO: { value: 0x1001, name: 'GetDeviceInfo' },
  OPEN_SESSION: { value: 0x1002, name: 'OpenSession' },
  CLOSE_SESSION: { value: 0x1003, name: 'CloseSession' },
  GET_STORAGE_IDS: { value: 0x1004, name: 'GetStorageIDs' },
  GET_STORAGE_INFO: { value: 0x1005, name: 'GetStorageInfo' },
  GET_NUM_OBJECTS: { value: 0x1006, name: 'GetNumObjects' },
  GET_OBJECT_HANDLES: { value: 0x1007, name: 'GetObjectHandles' },
  GET_OBJECT_INFO: { value: 0x1008, name: 'GetObjectInfo' },
  GET_OBJECT: { value: 0x1009, name: 'GetObject' },
  GET_THUMB: { value: 0x100a, name: 'GetThumb' },
  DELETE_OBJECT: { value: 0x100b, name: 'DeleteObject' },
  SEND_OBJECT_INFO: { value: 0x100c, name: 'SendObjectInfo' },
  SEND_OBJECT: { value: 0x100d, name: 'SendObject' },
  INITIATE_CAPTURE: { value: 0x100e, name: 'InitiateCapture' },
  FORMAT_STORE: { value: 0x100f, name: 'FormatStore' },
  RESET_DEVICE: { value: 0x1010, name: 'ResetDevice' },
  SELF_TEST: { value: 0x1011, name: 'SelfTest' },
  SET_OBJECT_PROTECTION: { value: 0x1012, name: 'SetObjectProtection' },
  POWER_DOWN: { value: 0x1013, name: 'PowerDown' },
  GET_DEVICE_PROP_DESC: { value: 0x1014, name: 'GetDevicePropDesc' },
  GET_DEVICE_PROP_VALUE: { value: 0x1015, name: 'GetDevicePropValue' },
  SET_DEVICE_PROP_VALUE: { value: 0x1016, name: 'SetDevicePropValue' },
  RESET_DEVICE_PROP_VALUE: { value: 0x1017, name: 'ResetDevicePropValue' },
  TERMINATE_OPEN_CAPTURE: { value: 0x1018, name: 'TerminateOpenCapture' },
  MOVE_OBJECT: { value: 0x1019, name: 'MoveObject' },
  COPY_OBJECT: { value: 0x101a, name: 'CopyObject' },
  GET_PARTIAL_OBJECT: { value: 0x101b, name: 'GetPartialObject' },
  INITIATE_OPEN_CAPTURE: { value: 0x101c, name: 'InitiateOpenCapture' },
  GET_PARTIAL_OBJECT_64: { value: 0x95c1, name: 'GetPartialObject64' },
  GET_OBJECT_PROPS_SUPPORTED: {
    value: 0x9801,
    name: 'GetObjectPropsSupported',
  },
  GET_OBJECT_PROP_DESC: { value: 0x9802, name: 'GetObjectPropDesc' },
  GET_OBJECT_PROP_VALUE: { value: 0x9803, name: 'GetObjectPropValue' },
  SET_OBJECT_PROP_VALUE: { value: 0x9804, name: 'SetObjectPropValue' },
  GET_OBJECT_PROP_LIST: { value: 0x9805, name: 'GetObjectPropList' },
  SET_OBJECT_PROP_LIST: { value: 0x9806, name: 'SetObjectPropList' },
  SEND_OBJECT_PROP_LIST: { value: 0x9808, name: 'SendObjectPropList' },
  GET_OBJECT_REFERENCES: { value: 0x9810, name: 'GetObjectReferences' },
  SET_OBJECT_REFERENCES: { value: 0x9811, name: 'SetObjectReferences' },
  OBJECT_FILE_NAME: { value: 0xdc07, name: 'Object file name' },
  OK: { value: 0x2001, name: 'OK' },
  GENERAL_ERROR: { value: 0x2002, name: 'GeneralError' },
  SESSION_NOT_OPEN: { value: 0x2003, name: 'SessionNotOpen' },
  INVALID_TRANSACTION_ID: { value: 0x2004, name: 'InvalidTransactionID' },
  OPERATION_NOT_SUPPORTED: { value: 0x2005, name: 'OperationNotSupported' },
  PARAMETER_NOT_SUPPORTED: { value: 0x2006, name: 'ParameterNotSupported' },
  INCOMPLETE_TRANSFER: { value: 0x2007, name: 'IncompleteTransfer' },
  INVALID_STORAGE_ID: { value: 0x2008, name: 'InvalidStorageID' },
  INVALID_OBJECT_HANDLE: { value: 0x2009, name: 'InvalidObjectHandle' },
  STORE_FULL: { value: 0x200c, name: 'StoreFull' },
  OBJECT_WRITE_PROTECTED: { value: 0x200d, name: 'ObjectWriteProtected' },
  STORE_READ_ONLY: { value: 0x200e, name: 'StoreReadOnly' },
  ACCESS_DENIED: { value: 0x200f, name: 'AccessDenied' },
  INVALID_PARENT_OBJECT: { value: 0x201a, name: 'InvalidParentObject' },
  INVALID_PARAMETER: { value: 0x201d, name: 'Invalid parameter' },
  SESSION_ALREADY_OPEN: { value: 0x201e, name: 'SessionAlreadyOpen' },
  TRANSACTION_CANCELLED: { value: 0x201f, name: 'TransactionCancelled' },
};

/** Names and values for MTP events. */
export const EVENT = {
  UNDEFINED: { value: 0x4000, name: 'UndefinedEvent' },
  CANCEL_TRANSACTION: { value: 0x4001, name: 'CancelTransaction' },
  OBJECT_ADDED: { value: 0x4002, name: 'ObjectAdded' },
  OBJECT_REMOVED: { value: 0x4003, name: 'ObjectRemoved' },
  STORE_ADDED: { value: 0x4004, name: 'StoreAdded' },
  STORE_REMOVED: { value: 0x4005, name: 'StoreRemoved' },
  DEVICE_PROP_CHANGED: { value: 0x4006, name: 'DevicePropChanged' },
  OBJECT_INFO_CHANGED: { value: 0x4007, name: 'ObjectInfoChanged' },
  DEVICE_INFO_CHANGED: { value: 0x4008, name: 'DeviceInfoChanged' },
  REQUEST_OBJECT_TRANSFER: { value: 0x4009, name: 'RequestObjectTransfer' },
  STORE_FULL: { value: 0x400a, name: 'StoreFullEvent' },
  DEVICE_RESET: { value: 0x400b, name: 'DeviceReset' },
  STORAGE_INFO_CHANGED: { value: 0x400c, name: 'StorageInfoChanged' },
  CAPTURE_COMPLETE: { value: 0x400d, name: 'CaptureComplete' },
  UNREPORTED_STATUS: { value: 0x400e, name: 'UnreportedStatus' },
  OBJECT_PROP_CHANGED: { value: 0xc801, name: 'ObjectPropChanged' },
  OBJECT_PROP_DESC_CHANGED: {
    value: 0xc802,
    name: 'ObjectPropDescChanged',
  },
  OBJECT_REFERENCES_CHANGED: {
    value: 0xc803,
    name: 'ObjectReferencesChanged',
  },
};

/** Event codes used by MTP event containers. */
export const EVENT_CODE = Object.fromEntries(
  Object.entries(EVENT).map(([key, entry]) => [key, entry.value]),
);

/** Standard MTP device property codes. */
export const DEVICE_PROPERTY = {
  UNDEFINED: 0x5000,
  BATTERY_LEVEL: 0x5001,
  FUNCTIONAL_MODE: 0x5002,
  IMAGE_SIZE: 0x5003,
  COMPRESSION_SETTING: 0x5004,
  WHITE_BALANCE: 0x5005,
  RGB_GAIN: 0x5006,
  F_NUMBER: 0x5007,
  FOCAL_LENGTH: 0x5008,
  FOCUS_DISTANCE: 0x5009,
  FOCUS_MODE: 0x500a,
  EXPOSURE_METERING_MODE: 0x500b,
  FLASH_MODE: 0x500c,
  EXPOSURE_TIME: 0x500d,
  EXPOSURE_PROGRAM_MODE: 0x500e,
  EXPOSURE_INDEX: 0x500f,
  EXPOSURE_BIAS_COMPENSATION: 0x5010,
  DATE_TIME: 0x5011,
  CAPTURE_DELAY: 0x5012,
  STILL_CAPTURE_MODE: 0x5013,
  CONTRAST: 0x5014,
  SHARPNESS: 0x5015,
  DIGITAL_ZOOM: 0x5016,
  EFFECT_MODE: 0x5017,
  BURST_NUMBER: 0x5018,
  BURST_INTERVAL: 0x5019,
  TIMELAPSE_NUMBER: 0x501a,
  TIMELAPSE_INTERVAL: 0x501b,
  FOCUS_METERING_MODE: 0x501c,
  UPLOAD_URL: 0x501d,
  ARTIST: 0x501e,
  COPYRIGHT_INFO: 0x501f,
  SYNCHRONIZATION_PARTNER: 0xd401,
  DEVICE_FRIENDLY_NAME: 0xd402,
  VOLUME: 0xd403,
  SUPPORTED_FORMATS_ORDERED: 0xd404,
  DEVICE_ICON: 0xd405,
  SESSION_INITIATOR_VERSION_INFO: 0xd406,
  PERCEIVED_DEVICE_TYPE: 0xd407,
  PLAYBACK_RATE: 0xd410,
  PLAYBACK_OBJECT: 0xd411,
  PLAYBACK_CONTAINER_INDEX: 0xd412,
  PLAYBACK_POSITION: 0xd413,
};

/** Property descriptor form flags. */
export const PROPERTY_FORM = {
  NONE: 0x00,
  RANGE: 0x01,
  ENUMERATION: 0x02,
  DATE_TIME: 0x03,
  FIXED_LENGTH_ARRAY: 0x04,
  REGULAR_EXPRESSION: 0x05,
  BYTE_ARRAY: 0x06,
  LONG_STRING: 0x07,
};

/** Property descriptor get/set values. */
export const PROPERTY_GET_SET = {
  GET: 0,
  GET_SET: 1,
};

/** Object protection status values for SetObjectProtection. */
export const OBJECT_PROTECTION = {
  NONE: 0,
  READ_ONLY: 1,
};

/** Object format codes used by MTP. */
export const OBJECT_FORMAT = {
  UNDEFINED: 0x3000,
  ASSOCIATION: 0x3001,
};

/** Storage access capability values from GetStorageInfo. */
export const STORAGE_ACCESS = {
  READ_WRITE: 0x00,
  READ_ONLY: 0x01,
  READ_ONLY_WITH_DELETE: 0x02,
};

/** Object property codes for property lists and GetObjectPropValue. */
export const OBJECT_PROPERTY = {
  STORAGE_ID: 0xdc01,
  OBJECT_FORMAT: 0xdc02,
  PROTECTION_STATUS: 0xdc03,
  OBJECT_SIZE: 0xdc04,
  ASSOCIATION_TYPE: 0xdc05,
  ASSOCIATION_DESCRIPTION: 0xdc06,
  FILE_NAME: 0xdc07,
  DATE_CREATED: 0xdc08,
  DATE_MODIFIED: 0xdc09,
  PARENT_OBJECT: 0xdc0b,
  PERSISTENT_UID: 0xdc41,
  NAME: 0xdc44,
};

/** MTP property list data types. */
export const MTP_DATATYPE = {
  NONE: 0x0000,
  INT8: 0x0001,
  UINT8: 0x0002,
  INT16: 0x0003,
  UINT16: 0x0004,
  INT32: 0x0005,
  UINT32: 0x0006,
  INT64: 0x0007,
  UINT64: 0x0008,
  INT128: 0x0009,
  UINT128: 0x000a,
  AINT8: 0x4001,
  AUINT8: 0x4002,
  AINT16: 0x4003,
  AUINT16: 0x4004,
  AINT32: 0x4005,
  AUINT32: 0x4006,
  AINT64: 0x4007,
  AUINT64: 0x4008,
  AINT128: 0x4009,
  AUINT128: 0x400a,
  STRING: 0xffff,
};

/** Response code to human-readable name (or a hex fallback). */
export function findName(list, value) {
  for (const key in list) {
    if (list[key].value === value) {
      return list[key].name;
    }
  }
  return `Unknown (0x${value.toString(16)})`;
}
