const cloud = require('wx-server-sdk')
const { familyAction, belongs, familyDoc } = require('./family')
const { boxAction, scopedBox, resolvePlace, locatedItems } = require('./boxes')
const { publicItem, reconcile } = require('./edit')
const { saveUndo, batchUndo } = require('./organizing')
const { roomAudit } = require('./room-audit')
const { mergePlaces } = require('./merge-places')
const { createHash, randomBytes } = require('crypto')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database({ throwOnNotFound: false })
const command = db.command
const collection = db.collection('items')
const PAGE_SIZE = 16
const PHOTO_LIMIT = 50
const MAX_PHOTO_BYTES = 320 * 1024
const QUOTA_COLLECTION = 'photo_quota'
const ID = /^[a-z0-9-]{8,48}$/
const FIELDS = { _id: 1, boxId: 1, familyId: 1, archive: 1, loan: 1, name: 1, aliases: 1, room: 1, location: 1, photoFileId: 1, revision: 1, updatedAt: 1 }

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function isId(value) {
  return typeof value === 'string' && ID.test(value)
}

async function findItem(id, openid) {
  const { data } = await collection.doc(id).get()
  if (!data) return null
  const allowed = data.familyId ? await belongs(db, openid, data.familyId) : data._openid === openid
  return allowed ? resolvePlace(db, data, openid) : null
}

function itemScope(openid, familyId, archived) {
  const scope = familyId ? { familyId } : { _openid: openid, familyId: command.exists(false) }
  return { ...scope, archive: command.exists(archived === true) }
}

async function listPlaces(event, openid) {
  const familyId = event.familyId
  if (familyId && !await belongs(db, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
  const scope = itemScope(openid, familyId, event.archived)
  const locations = event.action === 'locations'
  let pipeline = locatedItems(collection.aggregate().match(scope), command.aggregate, openid, familyId)
  if (locations) {
    const room = cleanText(event.room, 24)
    if (!room) return { ok: true, locations: [] }
    pipeline = pipeline.match({ room })
      .group({ _id: '$location', count: command.aggregate.sum(1) })
      .sort({ count: -1, _id: 1 })
      .group({ _id: null, values: command.aggregate.push('$_id') })
  } else {
    pipeline = pipeline.group({ _id: null, values: command.aggregate.addToSet('$room') })
  }
  const { list } = await pipeline.end()
  const values = (list[0]?.values || []).filter(value => typeof value === 'string' && value.length)
  return locations ? { ok: true, locations: values } : { ok: true, rooms: values.sort((a, b) => a.localeCompare(b, 'zh-CN')) }
}

async function listItems(event, openid) {
  const room = cleanText(event.room, 24)
  const query = cleanText(event.query, 80)
  const familyId = event.familyId
  if (familyId && !await belongs(db, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
  const ownerFilter = itemScope(openid, familyId, event.archived)
  if (event.boxId) ownerFilter.boxId = String(event.boxId)
  let pipeline = collection.aggregate().match(ownerFilter)
  const cursor = event.cursor
  if (cursor && isId(cursor.id) && Number.isSafeInteger(cursor.time) && cursor.time > 0) {
    pipeline = pipeline.match(command.or([
      { updatedAt: command.lt(cursor.time) },
      { updatedAt: cursor.time, _id: command.lt(cursor.id) }
    ]))
  }

  pipeline = pipeline.sort({ updatedAt: -1, _id: -1 })
  if (!room && !query) pipeline = pipeline.limit(PAGE_SIZE + 1)
  pipeline = locatedItems(pipeline, command.aggregate, openid, familyId)
  if (room) pipeline = pipeline.match({ room })
  if (query) {
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = db.RegExp({ regexp: literal, options: 'i' })
    pipeline = pipeline.match(command.or([{ name: match }, { aliases: match }, { 'loan.borrower': match }, { room: match }, { location: match }]))
  }
  if (room || query) pipeline = pipeline.limit(PAGE_SIZE + 1)
  const { list: data } = await pipeline.project(FIELDS).end()
  const page = data.slice(0, PAGE_SIZE)
  const last = page[page.length - 1]
  return {
    ok: true,
    items: page.map(publicItem),
    cursor: data.length > PAGE_SIZE ? { id: last._id, time: last.updatedAt } : null
  }
}

async function duplicateNames(event, openid) {
  const familyId = event.familyId || ''
  const name = cleanText(event.name, 60)
  if (familyId && !await belongs(db, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
  if (!name) return { ok: true, duplicates: [] }
  const where = { ...itemScope(openid, familyId, false), name }
  const { data } = await collection.where(where).limit(6).get()
  const matches = data.filter(item => item._id !== event.id).slice(0, 5)
  const duplicates = []
  for (const item of matches) {
    const { room, location } = await resolvePlace(db, item, openid)
    duplicates.push({ id: item._id, name: item.name, room, location })
  }
  return { ok: true, duplicates }
}

function photoType(bytes) {
  if (bytes.length < 12) return ''
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png'
  if (bytes.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)) return 'gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return ''
}

function quotaReached() {
  return { ok: false, message: '已达到 50 张照片上限，可以移除照片后再保存' }
}

async function removePhoto(fileID) {
  if (!fileID) return
  try {
    const { fileList } = await cloud.deleteFile({ fileList: [fileID] })
    if (!fileList || fileList[0]?.status !== 0) console.warn('inventory photo cleanup incomplete')
  } catch (error) {
    console.warn('inventory photo cleanup failed', error.code || error.errCode || 'UNKNOWN')
  }
}

async function reconcileBox(db, current, openid, event, revision, draft) {
  const familyId = event.familyId || ''
  if (current && ((current.familyId || '') !== familyId || (!familyId && current._openid !== openid))) {
    return { ok: false, message: '这条物品记录已无法访问' }
  }
  if (current && event.boxId && current.boxId !== event.boxId) return { ok: false, message: '物品所属收纳箱已变更，请刷新' }
  const boxId = current ? current.boxId : event.boxId
  if (!boxId) return reconcile(current, openid, event, revision, draft)
  const box = await scopedBox(db, boxId, openid, familyId)
  if (!box) return { ok: false, message: '无法访问这个收纳箱' }
  const place = { room: box.room, location: box.name }
  const before = event.base || current
  if (current && (draft.room !== before.room || draft.location !== before.location) &&
      (draft.room !== box.room || draft.location !== box.name)) {
    return { ok: false, message: '请通过收纳箱移动，或先将物品取出' }
  }
  const latest = current && { ...current, ...place }
  const checked = reconcile(latest, openid, event, revision, { ...draft, ...place })
  if (checked.draft) Object.assign(checked.draft, place, { boxId })
  return checked
}

async function saveItem(event, openid) {
  const { id, editorId, sequence, photo } = event
  const name = cleanText(event.name, 60)
  const room = cleanText(event.room, 24)
  const location = cleanText(event.location, 100)
  if (!isId(id) || !isId(editorId) || !Number.isSafeInteger(sequence) || sequence < 1 || !name || !room || !location) {
    return { ok: false, message: '请检查物品名称、房间和具体位置' }
  }

  let aliases
  if (event.aliases !== undefined) {
    if (!Array.isArray(event.aliases) || event.aliases.length > 10 ||
        event.aliases.some(alias => typeof alias !== 'string' || alias.trim().length > 32)) {
      return { ok: false, message: '最多填写 10 个别名，每个最多 32 个字' }
    }
    aliases = [...new Set(event.aliases.map(alias => alias.trim()).filter(alias => alias && alias !== name))]
  }

  const familyId = event.familyId || ''
  if (familyId && !await belongs(db, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
  const quotaId = familyId ? 'family-' + familyId : openid
  const { data: current } = await collection.doc(id).get()
  const revision = `${editorId}:${sequence}`
  const draft = { name, aliases, room, location }
  const preflight = await reconcileBox(db, current, openid, event, revision, draft)
  if (!preflight.draft) return preflight
  if (!current && event.warnDuplicates === true) {
    const match = await duplicateNames(event, openid)
    if (!match.ok) return match
    if (match.duplicates.length) return { ok: false, duplicates: match.duplicates, message: '已有同名物品，请确认是否为另一件' }
  }

  let uploaded = ''
  if (photo !== null && photo !== '') {
    if (typeof photo !== 'string' || photo.length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(photo)) {
      return { ok: false, message: '照片过大或格式不支持，请重新选图' }
    }
    const bytes = Buffer.from(photo, 'base64')
    const type = photoType(bytes)
    if (!type || bytes.length > MAX_PHOTO_BYTES) return { ok: false, message: '照片过大或格式不支持，请重新选图' }

    if (!current?.photoFileId) {
      const { data } = await db.collection(QUOTA_COLLECTION).doc(quotaId).get()
      if ((data?.count || 0) >= PHOTO_LIMIT) return quotaReached()
    }
    const { fileID } = await cloud.uploadFile({
      cloudPath: `photos/${openid}/${id}/${randomBytes(16).toString('hex')}.${type}`,
      fileContent: bytes
    })
    if (!fileID) return { ok: false, message: '照片上传失败，请重试' }
    uploaded = fileID
  }

  const result = await db.runTransaction(async transaction => {
    if (familyId && !await belongs(transaction, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
    const itemDoc = transaction.collection('items').doc(id)
    const { data: latest } = await itemDoc.get()
    const checked = await reconcileBox(transaction, latest, openid, event, revision, draft)
    if (!checked.draft) return checked
    const { name, aliases, room, location } = checked.draft

    const previous = latest?.photoFileId || ''
    const photoFileId = photo === null ? previous : uploaded
    const delta = Number(Boolean(photoFileId)) - Number(Boolean(previous))
    const updatedAt = Date.now()
    const data = { name, room, location, photoFileId, updatedAt, revision, editorId, sequence }
    if (checked.draft.boxId) data.boxId = checked.draft.boxId
    if (aliases !== undefined) data.aliases = aliases
    if (familyId) data.familyId = familyId
    if (latest && !checked.draft.boxId && (latest.room !== room || latest.location !== location)) {
      data.moves = await movedHistory(transaction, latest, openid, room, location, revision, updatedAt)
    }
    if (delta) {
      const quotaDoc = transaction.collection(QUOTA_COLLECTION).doc(quotaId)
      const { data: quota } = await quotaDoc.get()
      const count = (quota?.count || 0) + delta
      if (count > PHOTO_LIMIT) return quotaReached()
      await quotaDoc.set({ data: { count: Math.max(0, count) } })
    }

    if (latest) await itemDoc.update({ data })
    else await itemDoc.set({ data: { ...data, _openid: openid, createdAt: updatedAt } })

    return {
      ok: true,
      item: publicItem({ ...latest, ...data, _id: id }),
      uploadedUsed: Boolean(uploaded),
      replacedPhoto: previous !== photoFileId ? previous : ''
    }
  })

  // Delete only after a definitive transaction result. A lost commit response can mean it succeeded.
  const { uploadedUsed, replacedPhoto, ...response } = result
  await removePhoto(replacedPhoto)
  if (!uploadedUsed) await removePhoto(uploaded)
  return response
}

function validSelection(entries) {
  return Array.isArray(entries) && entries.length > 0 && entries.length <= 20 &&
    entries.every(entry => entry && isId(entry.id)) && new Set(entries.map(entry => entry.id)).size === entries.length
}

async function shareItems(event, openid, entries) {
  if (!validSelection(entries)) {
    return { ok: false, message: '每次可选择 1 至 20 件不同的物品' }
  }
  return db.runTransaction(async tx => {
    if (!await belongs(tx, openid, event.familyId)) return { ok: false, message: '请先加入家庭' }
    const pending = []
    let photos = 0
    for (const entry of entries) {
      const doc = tx.collection('items').doc(entry.id)
      const { data: item } = await doc.get()
      if (!item || item._openid !== openid) return { ok: false, message: '所选物品已无法访问，请刷新后重选' }
      if (item.familyId === event.familyId) continue
      if (item.archive) return { ok: false, message: '请先恢复已归档的物品' }
      if (item.familyId || item.revision !== entry.baseRevision) {
        return { ok: false, message: '所选物品已变更，请刷新后重选' }
      }
      const effective = await resolvePlace(tx, item, openid)
      const detached = item.boxId ? { room: effective.room, location: effective.location, boxId: command.remove() } : {}
      pending.push({ doc, detached, moves: item.moves || [] })
      if (item.photoFileId) photos++
    }
    let actor
    if (pending.some(entry => entry.moves.length)) {
      const { data: family } = await familyDoc(tx, event.familyId).get()
      actor = family.members.find(member => member.openid === openid).name
    }
    if (photos) {
      const quotas = tx.collection(QUOTA_COLLECTION)
      const personal = quotas.doc(openid)
      const shared = quotas.doc('family-' + event.familyId)
      const { data: familyQuota } = await shared.get()
      const { data: personalQuota } = await personal.get()
      const count = (familyQuota?.count || 0) + photos
      if (count > PHOTO_LIMIT) return quotaReached()
      await shared.set({ data: { count } })
      await personal.set({ data: { count: Math.max(0, (personalQuota?.count || 0) - photos) } })
    }
    for (const { doc, detached, moves } of pending) {
      await doc.update({ data: {
        familyId: event.familyId, revision: randomBytes(16).toString('hex'), editorId: '', sequence: 0,
        ...detached, updatedAt: Date.now(), moves: moves.map(move => ({ ...move, actor }))
      } })
    }
    return { ok: true }
  })
}

async function actorName(tx, item, openid) {
  if (!item.familyId) return '本人'
  const { data: family } = await familyDoc(tx, item.familyId).get()
  const person = family?.members.find(member => member.openid === openid)
  if (!person) throw new Error('家庭成员身份已变更')
  return person.name
}

async function movedHistory(tx, item, openid, room, location, revision, at) {
  return nextMoves(item, await actorName(tx, item, openid), room, location, revision, at)
}

function nextMoves(item, actor, room, location, revision, at) {
  const move = { actor, at, revision, fromRoom: item.room, fromLocation: item.location, room, location }
  return [move, ...(item.moves || []).slice(0, 19)]
}

async function moveBoxItems(event, openid) {
  const { entries, boxId, boxRevision } = event
  const familyId = event.familyId || ''
  const packing = event.action === 'packMany'
  if (!validSelection(entries) || entries.some(entry => typeof entry.baseRevision !== 'string' || entry.baseRevision.length > 120)) {
    return { ok: false, message: '每次可选择 1 至 20 件不同的物品' }
  }
  if (!isId(boxId) || !isId(boxRevision)) return { ok: false, message: '请重新选择收纳箱' }
  const room = packing ? '' : cleanText(event.room, 24)
  const location = packing ? '' : cleanText(event.location, 100)
  if (!packing && (!room || !location)) return { ok: false, message: '请填写取出后的房间和具体位置' }

  // A lost reply can be retried from the same selection without duplicating move history.
  const versions = entries.map(entry => [entry.id, entry.baseRevision]).sort(([a], [b]) => a.localeCompare(b))
  const signature = JSON.stringify([openid, familyId, event.action, boxId, boxRevision, room, location, versions])
  const revision = event.action + ':' + createHash('sha256').update(signature).digest('hex')

  return db.runTransaction(async tx => {
    if (familyId && !await belongs(tx, openid, familyId)) return { ok: false, message: '你已无法访问这个家庭' }
    const box = await scopedBox(tx, boxId, openid, familyId)
    if (!box) return { ok: false, message: '无法访问这个收纳箱' }
    const knownBoxes = new Map([[boxId, box]])
    const pending = []
    for (const entry of entries) {
      const doc = tx.collection('items').doc(entry.id)
      const { data: item } = await doc.get()
      if (!item || (item.familyId || '') !== familyId || (!familyId && item._openid !== openid)) {
        return { ok: false, reselect: true, message: '所选物品已无法访问，请刷新清单后重选' }
      }
      if (item.revision === revision) continue
      if ((item.revision || '') !== entry.baseRevision || (!packing && item.boxId !== boxId)) {
        return { ok: false, reselect: true, message: '所选物品已变更，请刷新清单后重选' }
      }
      if (item.archive || item.loan) return { ok: false, reselect: true, message: '所选物品含已借出或归档的物品，请重选' }
      if (packing && item.boxId === boxId) continue
      const effective = await resolvePlace(tx, item, openid, knownBoxes)
      pending.push({ doc, item: effective })
    }
    if (!pending.length) return { ok: true }
    if (box.revision !== boxRevision) return { ok: false, message: '收纳箱已变更，请刷新后再操作' }
    const toRoom = packing ? box.room : room
    const toLocation = packing ? box.name : location
    const at = Date.now()
    const actor = await actorName(tx, { familyId }, openid)
    for (const { doc, item } of pending) {
      await doc.update({ data: {
        boxId: packing ? boxId : command.remove(), room: toRoom, location: toLocation,
        moves: nextMoves(item, actor, toRoom, toLocation, revision, at),
        revision, editorId: '', sequence: 0, updatedAt: at
      } })
    }
    await saveUndo(tx, openid, familyId, revision, box, packing, pending)
    return { ok: true }
  })
}

async function changeStatus(event, openid) {
  if (!isId(event.id) || !isId(event.operationId) || !event.baseRevision) return { ok: false, message: '操作无效，请刷新后再试' }
  return db.runTransaction(async tx => {
    const doc = tx.collection('items').doc(event.id)
    const { data: item } = await doc.get()
    if (!item || (item.familyId ? !await belongs(tx, openid, item.familyId) : item._openid !== openid)) {
      return { ok: false, message: '这条物品记录已无法访问' }
    }
    const effective = await resolvePlace(tx, item, openid)
    const revision = event.action + ':' + event.operationId
    if (item.revision === revision) return { ok: true }
    if (item.revision !== event.baseRevision) return { ok: false, message: '记录已变化，请刷新后再操作' }
    const at = Date.now()
    const data = { revision, updatedAt: at, editorId: '', sequence: 0 }
    if (event.action === 'restore' && item.archive) data.archive = command.remove()
    else if (item.archive) return { ok: false, message: '物品已归档' }
    else if (event.action === 'archive') data.archive = { by: await actorName(tx, item, openid), at }
    else if (event.action === 'pack' || event.action === 'unpack') {
      if (item.loan) return { ok: false, message: '请先登记归还' }
      const packing = event.action === 'pack'
      const box = packing && await scopedBox(tx, event.boxId, openid, item.familyId)
      if ((packing && !box) || (!packing && !item.boxId)) return { ok: false, message: '收纳箱已变更，请刷新' }
      data.room = packing ? box.room : cleanText(event.room, 24)
      data.location = packing ? box.name : cleanText(event.location, 100)
      if (!data.room || !data.location) return { ok: false, message: '请填写取出后的房间和位置' }
      data.boxId = packing ? box._id : command.remove()
      data.moves = await movedHistory(tx, effective, openid, data.room, data.location, revision, at)
    } else if (event.action === 'lend' && !item.loan) {
      const borrower = cleanText(event.borrower, 40)
      const date = event.date
      const timestamp = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) : NaN
      if (!borrower || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
        return { ok: false, message: '请填写借用人和有效的借出日期' }
      }
      data.loan = { borrower, date }
    } else if (event.action === 'return' && item.loan) {
      const room = cleanText(event.room, 24)
      const location = cleanText(event.location, 100)
      if (!room || !location) return { ok: false, message: '请确认归还的房间和位置' }
      data.loan = command.remove()
      if (!(item.boxId && event.keepBox) && (room !== effective.room || location !== effective.location)) {
        if (item.boxId) data.boxId = command.remove()
        data.room = room
        data.location = location
        data.moves = await movedHistory(tx, effective, openid, room, location, revision, at)
      }
    } else return { ok: false, message: '当前物品状态已变化，请刷新' }
    await doc.update({ data })
    return { ok: true }
  })
}

async function getPhoto(id, openid) {
  const item = isId(id) && await findItem(id, openid)
  if (!item?.photoFileId) return { ok: false, message: '这张照片已无法访问' }
  const { fileContent } = await cloud.downloadFile({ fileID: item.photoFileId })
  const type = Buffer.isBuffer(fileContent) && photoType(fileContent)
  if (!type) return { ok: false, message: '照片加载失败' }
  return {
    ok: true,
    src: `data:image/${type};base64,${fileContent.toString('base64')}`
  }
}

exports.main = async event => {
  const { OPENID: openid, APPID: appId } = cloud.getWXContext()
  if (!openid || !appId) return { ok: false, message: '无法确认微信身份，请重新打开小程序' }

  try {
    switch (event.action) {
      case 'familyStatus':
      case 'familyCreate':
      case 'familyInvite':
      case 'familyJoin':
      case 'familyRemove':
      case 'familyLeave': return await familyAction(db, event, openid)
      case 'duplicates': return await duplicateNames(event, openid)
      case 'lastBatch':
      case 'undoBatch': return await batchUndo(db, event, openid, actorName, nextMoves)
      case 'auditRooms':
      case 'auditRead':
      case 'auditStart':
      case 'auditBuild':
      case 'auditMark':
      case 'auditFinish': return await roomAudit(db, event, openid)
      case 'mergeCatalog':
      case 'mergeRead':
      case 'mergeStart':
      case 'mergeStep': return await mergePlaces(db, event, openid, actorName, nextMoves)
      case 'boxes':
      case 'saveBox': return await boxAction(db, event, openid)
      case 'packMany':
      case 'unpackMany': return await moveBoxItems(event, openid)
      case 'pack':
      case 'unpack':
      case 'archive':
      case 'restore':
      case 'lend':
      case 'return': return await changeStatus(event, openid)
      case 'share': return await shareItems(event, openid, [event])
      case 'shareMany': return await shareItems(event, openid, event.entries)
      case 'rooms':
      case 'locations': return await listPlaces(event, openid)
      case 'list': return await listItems(event, openid)
      case 'photo': return await getPhoto(event.id, openid)
      case 'get': {
        const item = isId(event.id) && await findItem(event.id, openid)
        return item ? { ok: true, item: { ...publicItem(item), moves: item.moves || [] } } : { ok: false, message: '这条物品记录已无法访问' }
      }
      case 'save': return await saveItem(event, openid)
      default: return { ok: false, message: '不支持此操作' }
    }
  } catch (error) {
    console.error('inventory request failed', event.action, error.code || error.errCode || 'UNKNOWN')
    return { ok: false, message: '云端暂时无法完成操作，请重试' }
  }
}
