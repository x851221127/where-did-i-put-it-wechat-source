const test = require('node:test')
const assert = require('node:assert/strict')
const { publicItem, reconcile } = require('../cloudfunctions/inventory/edit')

const original = {
  _id: 'drill-001', _openid: 'owner', name: '电钻', aliases: [], room: '玄关',
  location: '工具箱', photoFileId: 'first-photo', revision: 'rev-1', familyId: 'home'
}
const base = publicItem(original)
const event = { familyId: 'home', base, baseRevision: base.revision, photo: null }

function edit(latest, draft, changes = {}) {
  return reconcile({ ...original, ...latest, revision: 'rev-2' }, 'owner',
    { ...event, ...changes }, 'rev-3', { name: base.name, aliases: [], room: base.room, location: base.location, ...draft })
}

test('editing aliases on an older form preserves a family member’s new storage place', () => {
  const { draft } = edit({ room: '书房', location: '蓝柜' }, { aliases: ['冲击钻'] })
  assert.deepEqual([draft.room, draft.location, draft.aliases], ['书房', '蓝柜', ['冲击钻']])
})

test('simultaneous place and photo changes return the current version for an explicit choice', () => {
  const result = edit({ room: '车库', photoFileId: 'replacement' }, { location: '抽屉' }, { photo: '' })
  assert.deepEqual(result.conflicts, ['place', 'photo'])
  assert.equal(result.latest.room, '车库')
  assert.ok(result.latest.hasPhoto)
  assert.equal(result.latest.photoFileId, undefined)
})

test('a legacy stale editor cannot overwrite a newer revision by clicking save again', () => {
  const result = edit({ name: '电动工具' }, { name: '旧名称' }, { base: undefined })
  assert.equal(result.ok, false)
  assert.equal(result.revision, undefined)
})

test('archived items and the storage position of a loaned item stay protected from stale forms', () => {
  assert.equal(edit({ archive: { by: '妈妈', at: 1 } }, {}).ok, false)
  assert.equal(edit({ loan: { borrower: '小舅' } }, { location: '其他位置' }).ok, false)
  assert.deepEqual(edit({ loan: { borrower: '小舅' } }, { aliases: ['手电钻'] }).draft.aliases, ['手电钻'])
})
