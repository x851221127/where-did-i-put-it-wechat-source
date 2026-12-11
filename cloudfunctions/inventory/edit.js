const { createHash } = require('crypto')

function publicItem(item) {
  const { _id, name, aliases = [], room, location, familyId = '', revision, loan = null, archive = null } = item
  const photoTag = item.photoFileId ? createHash('sha256').update(item.photoFileId).digest('hex') : ''
  return { _id, name, aliases, room, location, familyId, boxId: item.boxId || '', hasPhoto: Boolean(photoTag), photoTag, revision, loan, archive }
}

function reconcile(current, openid, event, revision, draft) {
  const denied = { ok: false, message: '这条物品记录已无法访问' }
  if (!current) return event.baseRevision ? denied : { draft }
  if ((current.familyId || '') !== (event.familyId || '') || (!current.familyId && current._openid !== openid)) return denied
  if (current.archive) return { ok: false, message: '物品已归档，请先恢复后再编辑' }
  if (current.revision === revision) return { ok: true, item: publicItem(current) }
  const base = event.base
  const latest = publicItem(current)
  const merged = { ...draft }
  if (current.revision !== event.baseRevision) {
    // A create whose reply was lost may be retried with an edited draft.
    if (!base && !event.baseRevision && current.editorId === event.editorId && current.sequence < event.sequence) return { draft }
    if (!base || base.revision !== event.baseRevision || !event.baseRevision) {
      return { ok: false, message: '记录已更新，请重新打开后再编辑' }
    }
    const conflicts = []
    for (const field of ['name', 'aliases']) {
      const mine = JSON.stringify(draft[field])
      const before = JSON.stringify(base[field])
      const now = JSON.stringify(latest[field])
      if (draft[field] === undefined || mine === before) merged[field] = latest[field]
      else if (now !== before && now !== mine) conflicts.push(field)
    }
    const changedPlace = draft.room !== base.room || draft.location !== base.location
    if (!changedPlace) {
      merged.room = latest.room
      merged.location = latest.location
    } else if ((latest.room !== base.room || latest.location !== base.location) &&
        (latest.room !== draft.room || latest.location !== draft.location)) conflicts.push('place')
    if (event.photo !== null && base.photoTag !== latest.photoTag && (event.photo || latest.hasPhoto)) conflicts.push('photo')
    if (conflicts.length) return { ok: false, message: '请选择要保留的修改', conflicts, latest }
  }
  if (current.loan && (merged.room !== latest.room || merged.location !== latest.location)) {
    return { ok: false, message: '物品已借出，请在归还时确认新位置' }
  }
  return { draft: merged }
}

module.exports = { publicItem, reconcile }
