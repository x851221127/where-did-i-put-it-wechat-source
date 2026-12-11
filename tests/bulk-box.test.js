const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')

const entry = path.join(__dirname, '../cloudfunctions/inventory/index.js')
const localRequire = createRequire(entry)
const familyId = 'a'.repeat(24)
const boxId = 'camp-box-001'
const oldBox = 'camp-box-002'
const room = '储藏室'

function inventory(shared = true) {
  let caller = 'owner'
  const scope = shared ? { familyId } : {}
  const docs = new Map()
  const removed = Symbol('remove')
  function put(table, id, data) { docs.set(table + '/' + id, { _id: id, ...data }) }
  function item(id) { return docs.get('items/' + id) }
  function collection(table) {
    return { doc(id) {
      const key = table + '/' + id
      return {
        get: async () => ({ data: docs.get(key) }),
        set: async ({ data }) => docs.set(key, { ...data, _id: id }),
        update: async ({ data }) => {
          const current = { ...docs.get(key), ...data }
          for (const key of Object.keys(data)) if (data[key] === removed) delete current[key]
          docs.set(table + '/' + id, current)
        }
      }
    } }
  }
  const db = { collection, command: { remove: () => removed }, runTransaction: fn => fn({ collection }) }
  const sdk = { init() {}, database: () => db, getWXContext: () => ({ OPENID: caller, APPID: 'app' }) }
  const api = {}
  new Function('require', 'exports', fs.readFileSync(entry, 'utf8'))(name => name === 'wx-server-sdk' ? sdk : localRequire(name), api)

  const members = ['owner', 'member'].map(openid => ({ openid, name: openid === 'member' ? '妈妈' : '爸爸' }))
  put('families', 'f-' + familyId, { members })
  for (const { openid } of members) put('families', 'm-' + openid, { familyId })
  put('boxes', boxId, { ...scope, _openid: 'owner', revision: 'box-rev-0001', name: '露营箱', room })
  put('boxes', oldBox, { ...scope, _openid: 'owner', revision: 'box-rev-0002', name: '旧箱', room: '车库' })
  function add(id, fields = {}) {
    put('items', id, { ...scope, _openid: 'owner', name: id, room: '玄关', location: '抽屉', revision: 'original', ...fields })
    return { id, baseRevision: item(id).revision || '' }
  }
  function run(action, entries, extra = {}, as = 'owner') {
    caller = as
    return api.main({ action, entries, ...scope, boxId, boxRevision: 'box-rev-0001', ...extra })
  }
  return { add, run, item, docs }
}

test('family members pack or unpack a batch once, using the current box position and recording each move', async () => {
  const { add, run, item } = inventory()
  const entries = [add('item-001', { boxId: oldBox }), add('item-002'), add('item-003', { boxId })]
  assert.ok((await run('packMany', entries, {}, 'member')).ok)
  assert.ok((await run('packMany', [...entries].reverse(), {}, 'member')).ok)
  assert.equal(item('item-001').moves[0].fromRoom, '车库')
  assert.equal(item('item-001').moves[0].fromLocation, '旧箱')
  assert.equal(item('item-002').moves[0].actor, '妈妈')
  assert.equal(item('item-002').moves.length, 1)
  assert.equal(item('item-003').moves, undefined)
  const unpack = entries.map(({ id }) => ({ id, baseRevision: item(id).revision }))
  const place = { room: '厨房', location: '顶柜' }
  assert.ok((await run('unpackMany', unpack, place)).ok)
  assert.ok((await run('unpackMany', unpack, place)).ok)
  for (const { id } of entries) {
    assert.equal(item(id).boxId, undefined)
    assert.equal(item(id).room, '厨房')
    assert.equal(item(id).location, '顶柜')
    assert.equal(item(id).moves[0].fromLocation, '露营箱')
  }
  assert.equal(item('item-002').moves.length, 2)
})

test('one stale, borrowed, archived or misplaced item rejects the entire selection before any write', async () => {
  const { add, run, item } = inventory()
  const first = add('item-001')
  for (const fields of [{ loan: { borrower: '小王' } }, { archive: { at: 1 } }, { familyId: 'b'.repeat(24) }]) {
    const second = add('item-002', fields)
    assert.equal((await run('packMany', [first, second])).ok, false)
    assert.equal(item(first.id).revision, 'original')
  }
  const second = add('item-002')
  assert.equal((await run('packMany', [first, { ...second, baseRevision: 'stale' }])).ok, false)
  assert.equal((await run('packMany', [first], { boxRevision: 'stale-box-rev' })).ok, false)
  assert.equal(item(first.id).boxId, undefined)
  const packed = add(first.id, { boxId })
  assert.equal((await run('unpackMany', [packed, second], { room, location: '置物架' })).ok, false)
  assert.equal((await run('unpackMany', [packed], { room, location: ' ' })).ok, false)
  assert.equal(item(first.id).boxId, boxId)
})

test('private and family boxes enforce membership, distinct items and the 20-item limit', async () => {
  const { add, run, item } = inventory(false)
  const entries = Array.from({ length: 21 }, (_, i) => add('item-100-' + i))
  assert.equal((await run('packMany', [], {})).ok, false)
  assert.equal((await run('packMany', [entries[0], entries[0]])).ok, false)
  assert.equal((await run('packMany', entries)).ok, false)
  assert.equal((await run('packMany', entries.slice(0, 20), {}, 'member')).ok, false)
  assert.equal((await run('packMany', [entries[0]], { familyId })).ok, false)
  assert.equal(item(entries[0].id).boxId, undefined)
  assert.ok((await run('packMany', entries.slice(0, 20))).ok)
  assert.equal(item(entries[19].id).boxId, boxId)
  assert.equal(item(entries[20].id).boxId, undefined)
  const shared = inventory()
  const picked = shared.add('item-001')
  shared.docs.delete('families/m-member')
  assert.equal((await shared.run('packMany', [picked], {}, 'member')).ok, false)
  assert.equal(shared.item(picked.id).boxId, undefined)
})

test('undo restores each original box or loose place, preserves a later move, and replays the same result', async () => {
  const { add, run, item } = inventory()
  const entries = [add('item-001', { boxId: oldBox }), add('item-002'), add('item-003')]
  await run('packMany', entries)
  const { batch } = await run('lastBatch')
  assert.equal(batch.count, 3)
  assert.equal((await run('lastBatch', [], {}, 'member')).batch, null)
  await run('unpack', [], { id: 'item-002', baseRevision: item('item-002').revision, operationId: 'member-move-1',
    room: '书房', location: '书桌' }, 'member')
  const undo = () => run('undoBatch', [], { revision: batch.revision })
  assert.deepEqual(await undo(), { ok: true, restored: 2, skipped: 1 })
  assert.deepEqual(await undo(), { ok: true, restored: 2, skipped: 1 })
  assert.equal(item('item-001').boxId, oldBox)
  assert.equal(item('item-002').location, '书桌')
  assert.equal(item('item-003').location, '抽屉')
  assert.equal((await run('lastBatch')).batch, null)
})

test('undo protects whole-box moves and keeps unrelated item edits when undoing an unpack', async () => {
  const { add, run, item, docs } = inventory()
  await run('packMany', [add('item-001')])
  const { batch } = await run('lastBatch')
  Object.assign(docs.get('boxes/' + boxId), { room: '后备箱', revision: 'box-rev-0003' })
  assert.deepEqual(await run('undoBatch', [], { revision: batch.revision }), { ok: true, restored: 0, skipped: 1 })
  await run('unpackMany', [{ id: 'item-001', baseRevision: item('item-001').revision }],
    { boxRevision: 'box-rev-0003', room: '车库', location: '顶柜' })
  Object.assign(item('item-001'), { name: '新名字', revision: 'rename-001' })
  const next = (await run('lastBatch')).batch
  assert.equal((await run('undoBatch', [], { revision: batch.revision })).ok, false)
  assert.equal((await run('undoBatch', [], { revision: next.revision })).restored, 1)
  assert.equal(item('item-001').room, '后备箱')
  assert.equal(item('item-001').name, '新名字')
})
