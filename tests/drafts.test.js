const test = require('node:test')
const assert = require('node:assert/strict')
const drafts = require('../miniprogram/services/drafts')

function mockPhone() {
  const storage = new Map()
  const files = new Set(['/tmp/photo.jpg'])
  const fs = {
    accessSync(path) { assert.ok(files.has(path)) },
    copyFileSync(from, to) { this.accessSync(from); files.add(to) },
    unlinkSync(path) { files.delete(path) },
    stat({ path, success }) { this.accessSync(path); success({ stats: { size: 80 } }) },
    readFile({ filePath, success }) { this.accessSync(filePath); success({ data: 'test-image' }) }
  }
  const wx = {
    env: { USER_DATA_PATH: '/local' },
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    getFileSystemManager: () => fs,
    getImageInfo: async () => ({}),
    showActionSheet: async () => ({ tapIndex: 1 }),
    chooseMedia: async () => ({ tempFiles: [{ tempFilePath: '/tmp/photo.jpg', size: 80 }] }),
    showModal: async () => ({ confirm: true }),
    showToast() {}, redirectTo() {}, navigateBack() {},
    cloud: {}
  }
  return { wx, files }
}

const tick = () => new Promise(resolve => setImmediate(resolve))
const event = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } })
const pick = value => ({ currentTarget: { dataset: { value } } })

test('a photo draft reopens after exit, survives a failed save and clears after a successful retry', async () => {
  const phone = mockPhone()
  const app = { globalData: { recordsVersion: 0 } }
  global.wx = phone.wx
  global.getApp = () => app
  let page, online = false
  const saves = []
  global.Page = definition => { page = definition }
  require('../miniprogram/pages/editor/index')
  function open(options) {
    const editor = { ...page, data: JSON.parse(JSON.stringify(page.data)) }
    editor.setData = values => Object.assign(editor.data, values)
    editor.onLoad(options)
    return editor
  }
  phone.wx.cloud.callFunction = async ({ data }) => {
    if (data.action === 'rooms') return { result: { ok: true, rooms: ['阁楼'] } }
    if (data.action === 'locations') return { result: { ok: true, locations: data.room === '阁楼' ? ['蓝柜'] : [] } }
    assert.equal(data.action, 'save')
    saves.push(data)
    if (!online) throw new Error('离线')
    return { result: { ok: true, item: { _id: data.id } } }
  }

  const first = open({ familyId: 'family-a' })
  await tick()
  assert.deepEqual(first.data.roomOptions, ['阁楼'])
  first.useRoom(pick('阁楼'))
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.deepEqual(first.data.locationOptions, ['蓝柜'])
  first.useLocation(pick('蓝柜'))
  first.updateField(event('name', '营灯'))
  await first.choosePhoto()
  first.onHide()
  first.onUnload()
  phone.files.delete('/tmp/photo.jpg')
  assert.deepEqual(drafts.list(''), [])
  const [entry] = drafts.list('family-a')
  assert.equal(entry.name, '营灯')
  const next = open({ draft: encodeURIComponent(entry.id) })
  assert.deepEqual([next.recordId, next.data.familyId, next.data.customRoom, next.data.location],
    [first.recordId, 'family-a', '阁楼', '蓝柜'])
  const photo = next.data.selectedPath
  assert.ok(photo.startsWith('/local/'))
  assert.ok(phone.files.has(photo))
  await next.save()
  assert.equal(next.data.error, '离线')
  assert.equal(drafts.list('family-a').length, 1)
  next.onUnload()
  const retry = open({ familyId: 'family-a' })
  online = true
  await retry.save()
  assert.equal(saves.length, 2)
  assert.deepEqual(saves[1], saves[0])
  assert.equal(saves[1].photo, 'test-image')
  assert.deepEqual(drafts.list('family-a'), [])
  assert.equal(phone.files.has(photo), false)
  retry.onUnload()
  delete global.Page
  delete global.wx
  delete global.getApp
})

test('clearing an older revision preserves the newer draft and its photo', () => {
  const phone = mockPhone()
  global.wx = phone.wx
  const key = drafts.key('home', 'item-100', '')
  const oldPath = drafts.copyPhoto({ tempFilePath: '/tmp/photo.jpg' }, 'original')
  const draft = { version: 1, recordId: 'item-100', editorId: 'editor-100', form: { name: '营灯' }, stamp: 'first', photoPath: oldPath }
  drafts.write(key, draft)
  const newPath = drafts.copyPhoto({ tempFilePath: '/tmp/photo.jpg' }, 'replacement')
  drafts.write(key, { ...draft, stamp: 'second', photoPath: newPath })
  drafts.clear(key, draft.recordId, 'first')
  assert.equal(drafts.read(key).stamp, 'second')
  assert.equal(phone.files.has(oldPath), false)
  assert.ok(phone.files.has(newPath))
  drafts.clear(key, draft.recordId, 'second')
  assert.equal(drafts.read(key), null)
  assert.equal(phone.files.has(newPath), false)
  assert.ok(phone.files.has('/tmp/photo.jpg'))
  delete global.wx
})
