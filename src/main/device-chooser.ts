/**
 * Device chooser for Web Serial, WebHID, WebUSB and Web Bluetooth.
 *
 * Electron gives no chooser of its own: without a listener a page's `navigator.serial.requestPort()`
 * (or HID/USB/Bluetooth request) finds nothing. This module attaches the session's `select-*`
 * events and the device permission handler, asks through one injected `pick` (a native dialog in
 * the app), and remembers the picked device for that origin until Aster quits. A page keeps access
 * to a device it was given without asking again; a device it was not given stays refused.
 *
 * Boundaries, written down rather than implied:
 * - The dialog is a snapshot of the devices present when the request arrived. Devices plugged in or
 *   removed while it is open do not update its list.
 * - Bluetooth reports its device list repeatedly as discovery finds more; those reports are
 *   gathered for a short moment (`bluetoothWaitMs`) and one dialog asks about what was found.
 * - Grants are in memory for the app's lifetime, not written to the profile's site-permissions file.
 *
 * Kept free of Electron imports at runtime: the session, contents and frame lookup arrive as
 * arguments, so the rules can be tested without starting a browser.
 */

import type { Session, WebContents } from 'electron'

import { originOf } from '../shared/site-permissions'
import {
  chooserDevice,
  deviceGrantKey,
  deviceIdOf,
  isDeviceKind,
  type ChooserDevice,
  type DeviceFacts,
  type DeviceKind
} from '../shared/devices'

interface PreventableEvent {
  preventDefault(): void
}

export interface DevicePermissionDetails {
  deviceType: string
  origin: string
  device: DeviceFacts
}

export interface ChooserContents {
  getURL(): string
}

export interface BluetoothContents extends ChooserContents {
  on(event: 'select-bluetooth-device', listener: (event: PreventableEvent, devices: DeviceFacts[], callback: (deviceId: string) => void) => void): unknown
  on(event: string, listener: (...args: any[]) => void): unknown
}

export interface ChooserSession {
  on(
    event: 'select-serial-port',
    listener: (event: PreventableEvent, ports: DeviceFacts[], contents: ChooserContents | null, callback: (portId: string) => void) => void
  ): unknown
  on(
    event: 'select-hid-device',
    listener: (event: PreventableEvent, details: { deviceList: DeviceFacts[]; frame: unknown }, callback: (deviceId?: string | null) => void) => void
  ): unknown
  on(
    event: 'select-usb-device',
    listener: (event: PreventableEvent, details: { deviceList: DeviceFacts[]; frame: unknown }, callback: (deviceId?: string) => void) => void
  ): unknown
  on(event: string, listener: (...args: any[]) => void): unknown
  setDevicePermissionHandler(handler: ((details: DevicePermissionDetails) => boolean) | null): void
}

export interface DeviceChooserDeps {
  /** Ask the person which device; resolve with a device id, or null to cancel. */
  pick(kind: DeviceKind, origin: string, devices: readonly ChooserDevice[]): Promise<string | null>
  /** The contents of a frame (`webContents.fromFrame` in the app). */
  contentsOf?(frame: unknown): ChooserContents | null
  /** How long Bluetooth discovery is gathered before the dialog opens. */
  bluetoothWaitMs?: number
  log?(line: string): void
}

export interface DeviceChooser {
  /** Attach the serial/HID/USB choosers and the device permission handler to one session. */
  installSession(session: Session | ChooserSession): void
  /** Attach the Bluetooth chooser to one webContents. */
  installContents(contents: WebContents | BluetoothContents): void
}

export function createDeviceChooser(deps: DeviceChooserDeps): DeviceChooser {
  /** origin → device grants (`kind|identity`). In memory: lasts until Aster quits. */
  const grants = new Map<string, Set<string>>()
  const waitMs = deps.bluetoothWaitMs ?? 350

  const remember = (origin: string, kind: DeviceKind, device: DeviceFacts): void => {
    const key = deviceGrantKey(kind, device)
    const set = grants.get(origin)
    if (set === undefined) grants.set(origin, new Set([key]))
    else set.add(key)
  }

  const forget = (origin: string | null, kind: DeviceKind, device: DeviceFacts | undefined): void => {
    if (origin === null || device === undefined) return
    grants.get(origin)?.delete(deviceGrantKey(kind, device))
  }

  const allowed = (origin: string, kind: DeviceKind, device: DeviceFacts): boolean =>
    grants.get(origin)?.has(deviceGrantKey(kind, device)) === true

  const ask = async (kind: DeviceKind, origin: string | null, devices: readonly DeviceFacts[]): Promise<string | null> => {
    if (origin === null || devices.length === 0) return null
    let picked: string | null
    try {
      picked = await deps.pick(kind, origin, devices.map((device) => chooserDevice(kind, device)))
    } catch (error) {
      deps.log?.(`device chooser failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
    if (picked === null) return null
    const chosen = devices.find((device) => deviceIdOf(kind, device) === picked)
    if (chosen === undefined) return null
    remember(origin, kind, chosen)
    return picked
  }

  const contentsOf = (frame: unknown): ChooserContents | null => deps.contentsOf?.(frame) ?? null

  const installSession = (session: Session | ChooserSession): void => {
    const target = session as unknown as ChooserSession

    target.on('select-serial-port', (event, ports, contents, callback) => {
      event.preventDefault()
      const origin = originOf(contents?.getURL() ?? '')
      void ask('serial', origin, ports ?? []).then(
        (id) => callback(id ?? ''),
        () => callback('')
      )
    })

    target.on('select-hid-device', (event, details, callback) => {
      event.preventDefault()
      const origin = originOf(contentsOf(details.frame)?.getURL() ?? '')
      void ask('hid', origin, details.deviceList ?? []).then(
        (id) => (id === null ? callback() : callback(id)),
        () => callback()
      )
    })

    target.on('select-usb-device', (event, details, callback) => {
      event.preventDefault()
      const origin = originOf(contentsOf(details.frame)?.getURL() ?? '')
      void ask('usb', origin, details.deviceList ?? []).then(
        (id) => (id === null ? callback() : callback(id)),
        () => callback()
      )
    })

    target.setDevicePermissionHandler((details) => {
      const origin = originOf(details.origin)
      if (origin === null || !isDeviceKind(details.deviceType)) return false
      return allowed(origin, details.deviceType, details.device)
    })

    target.on('serial-port-revoked', (_event, details: { origin?: string; port?: DeviceFacts }) => {
      forget(originOf(details?.origin ?? ''), 'serial', details?.port)
    })
    target.on('hid-device-revoked', (_event, details: { origin?: string; device?: DeviceFacts }) => {
      forget(originOf(details?.origin ?? ''), 'hid', details?.device)
    })
    target.on('usb-device-revoked', (_event, details: { origin?: string; device?: DeviceFacts }) => {
      forget(originOf(details?.origin ?? ''), 'usb', details?.device)
    })
  }

  const installContents = (contents: WebContents | BluetoothContents): void => {
    const target = contents as unknown as BluetoothContents
    let pending: {
      devices: Map<string, DeviceFacts>
      origin: string | null
      answer: (deviceId: string) => void
      timer: NodeJS.Timeout
    } | null = null

    const flush = (): void => {
      const current = pending
      pending = null
      if (current === null) return
      const list = [...current.devices.values()]
      if (list.length === 0) {
        current.answer('')
        return
      }
      void ask('bluetooth', current.origin, list).then(
        (id) => current.answer(id ?? ''),
        () => current.answer('')
      )
    }

    target.on('select-bluetooth-device', (event, devices, callback) => {
      event.preventDefault()
      if (pending === null) {
        pending = {
          devices: new Map(),
          origin: originOf(target.getURL() ?? ''),
          answer: callback,
          timer: setTimeout(flush, waitMs)
        }
        pending.timer.unref?.()
      } else {
        // Discovery reports again as more devices are found; the latest callback answers the request.
        pending.answer = callback
      }
      for (const device of devices ?? []) pending.devices.set(deviceIdOf('bluetooth', device), device)
    })
  }

  return { installSession, installContents }
}
