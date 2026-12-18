/**
 * @kind regression
 *
 * The device chooser for Web Serial, WebHID, WebUSB and Web Bluetooth: a page asks, the person picks
 * one of the devices present (or cancels), and the picked device is remembered for that origin until
 * the app quits. A page that was not given a device stays refused, and a non-web page is never asked.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createDeviceChooser, type BluetoothContents, type ChooserSession, type DevicePermissionDetails } from '../src/main/device-chooser'
import { chooserDevice, deviceGrantKey, deviceIdOf, deviceIdentity, isDeviceKind, type DeviceFacts } from '../src/shared/devices'

class FakeEvents {
  private readonly listeners = new Map<string, Array<(...args: any[]) => void>>()

  on(event: string, listener: (...args: any[]) => void): this {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  emit(event: string, ...args: any[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }
}

const fakeSession = () => {
  const events = new FakeEvents()
  let handler: ((details: DevicePermissionDetails) => boolean) | null = null
  const session = {
    on: (event: string, listener: (...args: any[]) => void) => events.on(event, listener),
    setDevicePermissionHandler: (next: ((details: DevicePermissionDetails) => boolean) | null) => {
      handler = next
    }
  } as unknown as ChooserSession
  return {
    session,
    emit: (event: string, ...args: any[]) => events.emit(event, ...args),
    allowed: (details: DevicePermissionDetails): boolean => handler?.(details) ?? false
  }
}

const fakeContents = (url: string) => {
  const events = new FakeEvents()
  const contents = {
    getURL: () => url,
    on: (event: string, listener: (...args: any[]) => void) => events.on(event, listener)
  } as unknown as BluetoothContents
  return { contents, emit: (event: string, ...args: any[]) => events.emit(event, ...args) }
}

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const event = () => {
  let prevented = false
  return { preventDefault: () => (prevented = true), wasPrevented: () => prevented }
}

test('devices are named and identified the way a chooser can tell two apart', () => {
  assert.equal(isDeviceKind('serial'), true)
  assert.equal(isDeviceKind('bluetooth'), true)
  assert.equal(isDeviceKind('usb'), true)
  assert.equal(isDeviceKind('hid'), true)
  assert.equal(isDeviceKind('midi'), false)

  assert.equal(deviceIdOf('serial', { portId: 'p1', deviceId: 'd1' }), 'p1')
  assert.equal(deviceIdOf('usb', { portId: 'p1', deviceId: 'd1' }), 'd1')

  const serial = chooserDevice('serial', { portId: 'p1', portName: 'COM3', displayName: 'USB Serial', vendorId: 0x1a86, productId: 0x7523 })
  assert.deepEqual(serial, { id: 'p1', name: 'USB Serial', detail: 'COM3' })
  const unnamed = chooserDevice('serial', { portId: 'p2', portName: 'COM4' })
  assert.deepEqual(unnamed, { id: 'p2', name: 'COM4' })

  const usb = chooserDevice('usb', { deviceId: 'u1', productName: 'Board', manufacturerName: 'Acme' })
  assert.deepEqual(usb, { id: 'u1', name: 'Board', detail: 'Acme' })
  const bt = chooserDevice('bluetooth', { deviceId: 'b1', deviceName: 'Keyboard' })
  assert.deepEqual(bt, { id: 'b1', name: 'Keyboard' })

  // A serial number makes the identity survive a reconnect; without one only this run remembers it.
  assert.equal(deviceIdentity('usb', { deviceId: 'u1', vendorId: 0x2341, productId: 0x0043, serialNumber: '7533' }), '2341:0043:7533')
  assert.equal(deviceIdentity('usb', { deviceId: 'u1', vendorId: 0x2341, productId: 0x0043 }), 'id:u1')
  assert.equal(deviceIdentity('serial', { portId: 'p1', deviceInstanceId: 'USB\\VID_1A86' }), 'win:USB\\VID_1A86')
  assert.equal(deviceGrantKey('hid', { deviceId: 'h1', vendorId: 0x1234, productId: 0x5678, serialNumber: 'x' }), 'hid|1234:5678:x')
})

test('a serial pick is remembered for that origin, and only that origin', async () => {
  const picked: Array<{ kind: string; origin: string; names: string[] }> = []
  const chooser = createDeviceChooser({
    pick: async (kind, origin, devices) => {
      picked.push({ kind, origin, names: devices.map((device) => device.name) })
      return 'p1'
    }
  })
  const fake = fakeSession()
  chooser.installSession(fake.session)

  const port = { portId: 'p1', portName: 'COM3', displayName: 'USB Serial', vendorId: 0x1a86, productId: 0x7523 }
  const other = { portId: 'p2', portName: 'COM4' }
  const ev = event()
  let answer = ''
  fake.emit('select-serial-port', ev, [port, other], { getURL: () => 'https://serial.test/page' }, (id: string) => (answer = id))
  await tick()

  assert.equal(ev.wasPrevented(), true)
  assert.equal(answer, 'p1')
  assert.deepEqual(picked, [{ kind: 'serial', origin: 'https://serial.test', names: ['USB Serial', 'COM4'] }])

  assert.equal(fake.allowed({ deviceType: 'serial', origin: 'https://serial.test', device: port }), true)
  assert.equal(fake.allowed({ deviceType: 'serial', origin: 'https://other.test', device: port }), false)
  assert.equal(fake.allowed({ deviceType: 'serial', origin: 'https://serial.test', device: other }), false)
  assert.equal(fake.allowed({ deviceType: 'hid', origin: 'https://serial.test', device: port }), false)

  fake.emit('serial-port-revoked', {}, { origin: 'https://serial.test', port })
  assert.equal(fake.allowed({ deviceType: 'serial', origin: 'https://serial.test', device: port }), false)
})

test('cancelling gives the page nothing and remembers nothing', async () => {
  const chooser = createDeviceChooser({ pick: async () => null })
  const fake = fakeSession()
  chooser.installSession(fake.session)

  const port = { portId: 'p1', portName: 'COM3' }
  let answer = 'unset'
  fake.emit('select-serial-port', event(), [port], { getURL: () => 'https://serial.test/' }, (id: string) => (answer = id))
  await tick()

  assert.equal(answer, '')
  assert.equal(fake.allowed({ deviceType: 'serial', origin: 'https://serial.test', device: port }), false)
})

test('a page with no web origin is never asked and gets nothing', async () => {
  let asked = false
  const chooser = createDeviceChooser({
    pick: async () => {
      asked = true
      return 'p1'
    }
  })
  const fake = fakeSession()
  chooser.installSession(fake.session)

  let answer = 'unset'
  fake.emit('select-serial-port', event(), [{ portId: 'p1' }], { getURL: () => 'file:///c:/local.html' }, (id: string) => (answer = id))
  await tick()
  assert.equal(asked, false)
  assert.equal(answer, '')
})

test('HID and USB requests find their frame and answer with the picked device id', async () => {
  const frame = { id: 'frame' }
  const asked: string[] = []
  const chooser = createDeviceChooser({
    pick: async (kind) => {
      asked.push(kind)
      return kind === 'hid' ? 'h1' : 'u1'
    },
    contentsOf: (value) => (value === frame ? { getURL: () => 'https://devices.test/panel' } : null)
  })
  const fake = fakeSession()
  chooser.installSession(fake.session)

  let hidAnswer: string | null | undefined = 'unset'
  fake.emit(
    'select-hid-device',
    event(),
    { deviceList: [{ deviceId: 'h1', name: 'Gamepad', vendorId: 0x1234, productId: 0x5678 }], frame },
    (id?: string | null) => (hidAnswer = id)
  )
  await tick()
  assert.equal(hidAnswer, 'h1')

  let usbAnswer: string | undefined = 'unset'
  const usbDevice = { deviceId: 'u1', productName: 'Board', manufacturerName: 'Acme', vendorId: 0x2341, productId: 0x0043 }
  fake.emit('select-usb-device', event(), { deviceList: [usbDevice], frame }, (id?: string) => (usbAnswer = id))
  await tick()
  assert.equal(usbAnswer, 'u1')
  assert.deepEqual(asked, ['hid', 'usb'])
  assert.equal(fake.allowed({ deviceType: 'usb', origin: 'https://devices.test', device: usbDevice }), true)

  // A frame whose contents cannot be resolved is not a web page we can ask about.
  let lost = 'unset'
  fake.emit('select-usb-device', event(), { deviceList: [usbDevice], frame: { id: 'other' } }, (id?: string) => (lost = id ?? ''))
  await tick()
  assert.equal(lost, '')
})

test('a pick that fails answers as a cancel instead of hanging the page', async () => {
  const logged: string[] = []
  const chooser = createDeviceChooser({
    pick: async () => {
      throw new Error('dialog closed')
    },
    log: (line) => logged.push(line)
  })
  const fake = fakeSession()
  chooser.installSession(fake.session)

  let answer = 'unset'
  fake.emit('select-serial-port', event(), [{ portId: 'p1' }], { getURL: () => 'https://serial.test/' }, (id: string) => (answer = id))
  await tick()
  assert.equal(answer, '')
  assert.equal(logged.length, 1)
  assert.match(logged[0] ?? '', /dialog closed/)
})

test('Bluetooth reports are gathered for a moment and the latest request is answered', async () => {
  const asked: string[][] = []
  const chooser = createDeviceChooser({
    pick: async (_kind, _origin, devices) => {
      asked.push(devices.map((device) => device.name))
      return 'b1'
    },
    bluetoothWaitMs: 5
  })
  const fake = fakeContents('https://bt.test/')
  chooser.installContents(fake.contents)

  const answers: string[] = []
  const ev = event()
  fake.emit('select-bluetooth-device', ev, [{ deviceId: 'b1', deviceName: 'Keyboard' }], (id: string) => answers.push(`first:${id}`))
  fake.emit(
    'select-bluetooth-device',
    event(),
    [
      { deviceId: 'b1', deviceName: 'Keyboard' },
      { deviceId: 'b2', deviceName: 'Mouse' }
    ],
    (id: string) => answers.push(`second:${id}`)
  )
  await tick(30)

  assert.equal(ev.wasPrevented(), true)
  assert.deepEqual(asked, [['Keyboard', 'Mouse']])
  assert.deepEqual(answers, ['second:b1'])

  // Nothing found: the page is answered empty instead of waiting forever.
  const empty = fakeContents('https://bt.test/')
  chooser.installContents(empty.contents)
  let emptyAnswer = 'unset'
  empty.emit('select-bluetooth-device', event(), [], (id: string) => (emptyAnswer = id))
  await tick(30)
  assert.equal(emptyAnswer, '')
})
