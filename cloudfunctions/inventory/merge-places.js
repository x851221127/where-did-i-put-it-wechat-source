const { scopeKey, stateKey, ownerFilter, inScope, canAccess, denied, changed, validId, field } = require('./organizing')

const BATCH = 20

function publicJob(job) {
  if (!job) return null
  const { id, status, room, location, toRoom, toLocation, updated, skipped } = job
  return { id, status, room, location, toRoom, toLocation, updated, skipped }
}

async function mergePlaces(db, event, openid, actorName, nextMoves) {
  const familyId = event.familyId || ''
  if (!await canAccess(db, openid, familyId)) return denied
  const scope = ownerFilter(db, openid, familyId)
  const loose = db.command.or([{ boxId: db.command.exists(false) }, { boxId: '' }, { boxId: null }])
  if (event.action === 'mergeCatalog') {
    const offset = Number.isSafeInteger(event.offset) && event.offset >= 0 ? event.offset : 0
    let pipeline = db.collection('items').aggregate().match(scope).match(loose)
      .group({ _id: { room: '$room', location: '$location' }, count: db.command.aggregate.sum(1) })
      .sort({ '_id.room': 1, '_id.location': 1 })
    if (offset) pipeline = pipeline.skip(offset)
    const { list } = await pipeline.limit(100).end()
    return { ok: true, places: list.map(entry => ({ ...entry._id, count: entry.count })), more: list.length === 100 }
  }
  const key = stateKey('merge', scopeKey(openid, familyId))
  const ref = base => base.collection('organizing').doc(key)
  if (event.action === 'mergeRead') {
    const { data } = await ref(db).get()
    return { ok: true, job: publicJob(data) }
  }
  let candidates, cursor
  if (event.action === 'mergeStep') {
    const { data: job } = await ref(db).get()
    if (!job || job.id !== event.id) return changed
    if (job.status === 'done') return { ok: true, job: publicJob(job) }
    cursor = job.cursor
    const filter = { ...scope, room: job.room, location: job.location }
    if (cursor) filter._id = db.command.gt(cursor)
    const { data } = await db.collection('items').where(db.command.and([filter, loose]))
      .orderBy('_id', 'asc').limit(BATCH + 1).field({ _id: true }).get()
    candidates = data
  }
  return db.runTransaction(async tx => {
    if (!await canAccess(tx, openid, familyId)) return denied
    const doc = ref(tx)
    const { data: job } = await doc.get()
    if (event.action === 'mergeStart') {
      if (job && job.id === event.id) return { ok: true, job: publicJob(job) }
      if (job && job.status !== 'done') return { ok: false, message: '已有合并在进行，请刷新后继续' }
      if (!validId(event.id) || (job?.id || '') !== (event.previous || '')) return changed
      const room = field(event.room, 24), location = field(event.location, 100)
      const toRoom = field(event.toRoom, 24), toLocation = field(event.toLocation, 100)
      if (!room || !location || !toRoom || !toLocation || (room === toRoom && location === toLocation)) {
        return { ok: false, message: '请选择两个不同的位置' }
      }
      const fresh = { id: event.id, room, location, toRoom, toLocation, status: 'running', cursor: '', updated: 0, skipped: 0 }
      await doc.set({ data: fresh })
      return { ok: true, job: publicJob(fresh) }
    }
    if (!job || job.id !== event.id) return changed
    if (job.status === 'done' || cursor !== job.cursor) return { ok: true, job: publicJob(job) }
    const actor = await actorName(tx, { familyId }, openid)
    const at = Date.now()
    const revision = 'merge:' + job.id
    const page = candidates.slice(0, BATCH)
    const pending = []
    for (const candidate of page) {
      const record = tx.collection('items').doc(candidate._id)
      const { data: item } = await record.get()
      if (inScope(item, openid, familyId) && !item.boxId && item.room === job.room && item.location === job.location) {
        pending.push({ record, item })
      }
    }
    for (const { record, item } of pending) {
      await record.update({ data: { room: job.toRoom, location: job.toLocation, revision, updatedAt: at, editorId: '', sequence: 0,
        moves: nextMoves(item, actor, job.toRoom, job.toLocation, revision, at) } })
    }
    const delta = { cursor: page[page.length - 1]?._id || cursor, status: candidates.length > BATCH ? 'running' : 'done',
      updated: job.updated + pending.length, skipped: job.skipped + page.length - pending.length }
    await doc.update({ data: delta })
    return { ok: true, job: publicJob({ ...job, ...delta }) }
  })
}

module.exports = { mergePlaces }
