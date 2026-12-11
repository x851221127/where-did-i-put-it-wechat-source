const { belongs } = require('./family')

function boxView(box) {
  return { id: box._id, name: box.name, room: box.room, revision: box.revision }
}

async function scopedBox(db, id, openid, familyId) {
  if (typeof id !== 'string' || !/^[a-z0-9-]{8,48}$/.test(id)) return null
  const { data } = await db.collection('boxes').doc(id).get()
  if (!data || (data.familyId || '') !== (familyId || '') || (!familyId && data._openid !== openid)) return null
  return data
}

// Membership of the caller has already been verified for this item's scope.
async function resolvePlace(db, item, openid, knownBoxes) {
  if (!item?.boxId) return item
  const box = knownBoxes?.get(item.boxId) || await scopedBox(db, item.boxId, openid, item.familyId)
  if (!box) throw new Error('Box reference does not match item scope')
  if (knownBoxes) knownBoxes.set(item.boxId, box)
  return { ...item, room: box.room, location: box.name }
}

function locatedItems(pipeline, a, openid, familyId) {
  const sameScope = familyId ? a.eq(['$box.familyId', familyId]) :
    a.and([a.eq(['$box._openid', openid]), a.eq([a.ifNull(['$box.familyId', '']), ''])])
  return pipeline.lookup({ from: 'boxes', localField: 'boxId', foreignField: '_id', as: 'matchedBoxes' })
    .addFields({ box: a.arrayElemAt(['$matchedBoxes', 0]) })
    .addFields({
      room: a.cond({ if: sameScope, then: '$box.room', else: '$room' }),
      location: a.cond({ if: sameScope, then: '$box.name', else: '$location' })
    })
}

async function boxAction(db, event, openid) {
  const familyId = event.familyId || ''
  if (familyId && !await belongs(db, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
  if (event.action === 'boxes') {
    const filter = familyId ? { familyId } : { _openid: openid, familyId: db.command.exists(false) }
    if (event.cursor) filter._id = db.command.gt(String(event.cursor))
    const { data } = await db.collection('boxes').where(filter).orderBy('_id', 'asc').limit(100).get()
    return { ok: true, boxes: data.map(boxView), cursor: data.length === 100 ? data[99]._id : '' }
  }
  const name = typeof event.name === 'string' && event.name.trim()
  const room = typeof event.room === 'string' && event.room.trim()
  if (!name || name.length > 40 || !room || room.length > 24 ||
      ![event.id, event.operationId].every(value => typeof value === 'string' && /^[a-z0-9-]{8,48}$/.test(value))) {
    return { ok: false, message: '请填写箱名和所在房间或区域' }
  }
  return db.runTransaction(async tx => {
    if (familyId && !await belongs(tx, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
    const doc = tx.collection('boxes').doc(event.id)
    const { data: old } = await doc.get()
    if (old && ((old.familyId || '') !== familyId || (!familyId && old._openid !== openid))) {
      return { ok: false, message: '无法访问这个收纳箱' }
    }
    if (old?.revision === event.operationId) return { ok: true, box: boxView(old) }
    if ((old?.revision || '') !== (event.baseRevision || '')) return { ok: false, message: '收纳箱已变更，请刷新后再试' }
    const data = { name, room, revision: event.operationId }
    if (old) await doc.update({ data })
    else await doc.set({ data: { ...data, _openid: openid, ...(familyId && { familyId }) } })
    return { ok: true, box: boxView({ ...data, _id: event.id }) }
  })
}

module.exports = { boxAction, scopedBox, resolvePlace, locatedItems }
