/**
 * Devices a page asks for through Web Serial, WebHID, WebUSB and Web Bluetooth, and the rules for
 * naming them. Pure: the main-process chooser (device-chooser.ts) and the tests read this.
 *
 * A device the person picks is remembered for the origin until Aster quits (device-chooser.ts), and
 * `setDevicePermissionHandler` answers from that memory. Persisting device grants per profile is
 * left for the card that adds a device list to Settings; until then the grant lives as long as the
 * app does, and a page asks again after a restart.
 */

export const DEVICE_KINDS = ['serial', 'hid', 'usb', 'bluetooth'] as const
export type DeviceKind = (typeof DEVICE_KINDS)[number]

export function isDeviceKind(value: string): value is DeviceKind {
  return (DEVICE_KINDS as readonly string[]).includes(value)
}

/** What Electron tells of a device (its SerialPort, HIDDevice, USBDevice, BluetoothDevice). */
export interface DeviceFacts {
  deviceId?: string
  portId?: string
  name?: string
  deviceName?: string
  portName?: string
  displayName?: string
  productName?: string
  manufacturerName?: string
  vendorId?: number | string
  productId?: number | string
  serialNumber?: string
  deviceInstanceId?: string
}

/** A device as the chooser lists it; `id` is what the page is given when picked. */
export interface ChooserDevice {
  readonly id: string
  readonly name: string
  readonly detail?: string
}

const hex = (value: number | string | undefined): string | null => {
  if (value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : /^0x/i.test(value) ? parseInt(value, 16) : Number(value)
  return Number.isFinite(n) ? n.toString(16).padStart(4, '0') : String(value).toLowerCase()
}

/** Vendor and product as hex, `1a86:7523`; null where either is unknown. */
export function deviceIds(device: DeviceFacts): string | null {
  const vendor = hex(device.vendorId)
  const product = hex(device.productId)
  return vendor !== null && product !== null ? `${vendor}:${product}` : null
}

/** Electron's id for a device in one request (a serial port's `portId`). */
export function deviceIdOf(kind: DeviceKind, device: DeviceFacts): string {
  return (kind === 'serial' ? device.portId : device.deviceId) ?? ''
}

/**
 * Who the device is beyond this connection: vendor, product and serial number where it has them.
 * A device with no serial number cannot be told from another of its model, so it is remembered
 * only by its per-connection id (`id:<deviceId>`), which lasts until the app quits.
 */
export function deviceIdentity(kind: DeviceKind, device: DeviceFacts): string {
  if (kind !== 'bluetooth') {
    const serial = device.serialNumber?.trim()
    const ids = deviceIds(device)
    if (serial !== undefined && serial !== '' && ids !== null) return `${ids}:${serial}`
    if (kind === 'serial' && device.deviceInstanceId !== undefined && device.deviceInstanceId !== '') {
      return `win:${device.deviceInstanceId}`
    }
  }
  return `id:${deviceIdOf(kind, device)}`
}

/** A device as the chooser lists it: its name, and what tells two alike apart. */
export function chooserDevice(kind: DeviceKind, device: DeviceFacts): ChooserDevice {
  const id = deviceIdOf(kind, device)
  const ids = deviceIds(device) ?? undefined
  switch (kind) {
    case 'serial': {
      const port = device.portName ?? ''
      const name = device.displayName?.trim() || port || ids || id
      const detail = device.displayName?.trim() ? port : ids
      return { id, name, ...(detail ? { detail } : {}) }
    }
    case 'hid': {
      const name = device.name?.trim() || ids || id
      const detail = device.serialNumber?.trim() || ids
      return { id, name, ...(detail && detail !== name ? { detail } : {}) }
    }
    case 'usb': {
      const name = device.productName?.trim() || ids || id
      const detail = device.manufacturerName?.trim() || ids
      return { id, name, ...(detail && detail !== name ? { detail } : {}) }
    }
    case 'bluetooth': {
      const name = device.deviceName?.trim() || id
      return { id, name }
    }
  }
}

/** The key a granted device is remembered under, per origin and kind. */
export function deviceGrantKey(kind: DeviceKind, device: DeviceFacts): string {
  return `${kind}|${deviceIdentity(kind, device)}`
}
