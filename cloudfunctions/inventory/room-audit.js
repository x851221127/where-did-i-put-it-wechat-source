const { locatedItems } = require('./boxes')
const { scopeKey, stateKey, ownerFilter, canAccess, denied, changed, validId, field } = require('./organizing')

const PAGE = 40

function summary(head) {
  if (!head) return null
  const { session, status, room, total, found, pages } = head
  return { session, status, room, total, found, pages }
}

async function roomAudit(db, event, openid) {
  const familyId = event.familyId || ''
  if (!await canAccess(db, openid, familyId)) return denied
  const scope = scopeKey(openid, familyId)
  if (event.action === 'auditRooms') {
    const { list } = await db.collection('organizing').aggregate().match({ kind: 'audit', scope })
      .group({ _id: null, rooms: db.command.aggregate.addToSet('$room') }).end()
    return { ok: true, rooms: list[0]?.rooms || [] }
  }
  const room = field(event.room, 24)
  if (!room) return { ok: false, message: '请选择盘点房间' }
  const key = stateKey('audit', scope, room)
  const headRef = base => base.collection('organizing').doc(key)
  const chunkRef = (base, page) => base.collection('organizing').doc(stateKey('rows', key, page))

  // Read candidates outside the write transaction. Only the owner of the matching cursor may publish this page.
  let slice, cursor
  if (event.action === 'auditBuild') {
    const { data: head } = await headRef(db).get()
    if (!head || head.session !== event.session) return changed
    if (head.status !== 'building') return { ok: true, head: summary(head) }
    cursor = head.cursor
    const filter = { ...ownerFilter(db, openid, familyId), archive: db.command.exists(false), loan: db.command.exists(false) }
    if (cursor) filter._id = db.command.gt(cursor)
    const pipeline = db.collection('items').aggregate().match(filter).sort({ _id: 1 })
    const { list } = await locatedItems(pipeline, db.command.aggregate, openid, familyId)
      .match({ room }).limit(PAGE + 1).project({ _id: 1, name: 1, location: 1 }).end()
    slice = list
  }
  return db.runTransaction(async tx => {
    if (!await canAccess(tx, openid, familyId)) return denied
    const ref = headRef(tx)
    const { data: head } = await ref.get()
    if (event.action === 'auditRead') {
      if (event.session && event.session !== head?.session) return changed
      if (!head || head.status === 'building' || !head.pages) return { ok: true, head: summary(head), rows: [], page: 0 }
      const page = Number.isSafeInteger(event.page) ? event.page : 0
      if (page < 0 || page >= head.pages) return changed
      const { data } = await chunkRef(tx, page).get()
      if (data?.session !== head.session) return changed
      return { ok: true, head: summary(head), page, rows: data.rows }
    }
    if (event.action === 'auditStart') {
      if (!validId(event.session)) return changed
      if (head?.session === event.session || (head && head.status !== 'done')) return { ok: true, head: summary(head) }
      if ((head?.session || '') !== (event.previous || '')) return changed
      const fresh = { kind: 'audit', scope, session: event.session, room, status: 'building', pages: 0, cursor: '', total: 0, found: 0 }
      await ref.set({ data: fresh })
      return { ok: true, head: summary(fresh) }
    }
    if (!head || head.session !== event.session) return changed
    if (event.action === 'auditBuild') {
      if (head.status !== 'building' || head.cursor !== cursor) return { ok: true, head: summary(head) }
      const rows = slice.slice(0, PAGE).map(item => ({ id: item._id, name: item.name, location: item.location, found: false, version: 0 }))
      const delta = { cursor: rows[rows.length - 1]?.id || '', pages: head.pages + Number(rows.length > 0),
        total: head.total + rows.length, status: slice.length > PAGE ? 'building' : 'active' }
      if (rows.length) await chunkRef(tx, head.pages).set({ data: { session: head.session, rows } })
      await ref.update({ data: delta })
      return { ok: true, head: summary({ ...head, ...delta }) }
    }
    if (event.action === 'auditFinish') {
      if (head.status === 'building') return changed
      if (head.status !== 'done') await ref.update({ data: { status: 'done' } })
      return { ok: true, head: summary({ ...head, status: 'done' }) }
    }
    if (head.status !== 'active' || !Number.isSafeInteger(event.page) || event.page < 0 || event.page >= head.pages ||
        !validId(event.id) || typeof event.found !== 'boolean') return changed
    const chunk = chunkRef(tx, event.page)
    const { data } = await chunk.get()
    const row = data?.rows.find(entry => entry.id === event.id)
    if (data?.session !== head.session || !row) return changed
    if (row.found !== event.found) {
      if ((row.version || 0) !== event.version) return changed
      row.version = (row.version || 0) + 1
      row.found = event.found
      head.found += event.found ? 1 : -1
      await chunk.update({ data: { rows: data.rows } })
      await ref.update({ data: { found: head.found } })
    }
    return { ok: true, head: summary(head), rows: data.rows, page: event.page }
  })
}

module.exports = { roomAudit }
