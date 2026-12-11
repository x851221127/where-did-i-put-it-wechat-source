const { createHash } = require('crypto')
const { belongs } = require('./family')
const { scopedBox } = require('./boxes')

function stateKey(kind, ...parts) {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return kind + '-' + hash.slice(0, 26)
}

function scopeKey(openid, familyId) {
  return familyId ? 'family:' + familyId : 'personal:' + openid
}

function ownerFilter(db, openid, familyId) {
  return familyId ? { familyId } : { _openid: openid, familyId: db.command.exists(false) }
}

function inScope(item, openid, familyId) {
  return item && (item.familyId || '') === familyId && (Boolean(familyId) || item._openid === openid)
}

function canAccess(db, openid, familyId) {
  return !familyId || belongs(db, openid, familyId)
}

const denied = { ok: false, message: '你已无法访问这个清单' }
const changed = { ok: false, message: '内容已变更，请刷新后重试' }
const validId = value => typeof value === 'string' && /^[a-z0-9-]{8,48}$/.test(value)
function field(value, limit) {
  return typeof value === 'string' && value.trim().length <= limit ? value.trim() : ''
}

function undoDoc(db, openid, familyId) {
  return db.collection('organizing').doc(stateKey('undo', openid, familyId))
}

async function saveUndo(tx, openid, familyId, revision, box, packing, pending) {
  const entries = pending.map(({ item }) => ({ id: item._id, room: item.room, location: item.location, boxId: item.boxId || '' }))
  await undoDoc(tx, openid, familyId).set({ data: {
    revision, boxId: box._id, boxRevision: box.revision, packing, entries
  } })
}

async function batchUndo(db, event, openid, actorName, nextMoves) {
  const familyId = event.familyId || ''
  return db.runTransaction(async tx => {
    if (!await canAccess(tx, openid, familyId)) return denied
    const doc = undoDoc(tx, openid, familyId)
    const { data: last } = await doc.get()
    if (event.action === 'lastBatch') {
      const batch = last && !last.result ? { revision: last.revision, packing: last.packing, count: last.entries.length } : null
      return { ok: true, batch }
    }
    if (!last || last.revision !== event.revision) return changed
    if (last.result) return { ok: true, ...last.result }
    const known = new Map()
    async function boxFor(id) {
      if (!known.has(id)) known.set(id, await scopedBox(tx, id, openid, familyId))
      return known.get(id)
    }
    const currentBox = last.packing ? await boxFor(last.boxId) : null
    const pending = []
    for (const old of last.entries) {
      const ref = tx.collection('items').doc(old.id)
      const { data: item } = await ref.get()
      if (!inScope(item, openid, familyId) || item.archive || item.loan || item.moves?.[0]?.revision !== last.revision) continue
      if ((item.boxId || '') !== (last.packing ? last.boxId : '')) continue
      if (last.packing && currentBox?.revision !== last.boxRevision) continue
      const before = currentBox ? { ...item, room: currentBox.room, location: currentBox.name } : item
      const oldBox = old.boxId && await boxFor(old.boxId)
      if (old.boxId && !oldBox) continue
      pending.push({ ref, before, boxId: old.boxId, room: oldBox ? oldBox.room : old.room, location: oldBox ? oldBox.name : old.location })
    }
    const actor = await actorName(tx, { familyId }, openid)
    const at = Date.now()
    const revision = 'undo-' + last.revision
    for (const target of pending) {
      const { ref, before, boxId, room, location } = target
      await ref.update({ data: { boxId: boxId || db.command.remove(), room, location, revision, updatedAt: at,
        editorId: '', sequence: 0, moves: nextMoves(before, actor, room, location, revision, at) } })
    }
    const result = { restored: pending.length, skipped: last.entries.length - pending.length }
    await doc.update({ data: { result } })
    return { ok: true, ...result }
  })
}

module.exports = { stateKey, scopeKey, ownerFilter, inScope, canAccess, denied, changed, validId, field, saveUndo, batchUndo }
