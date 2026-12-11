function requireCloud() {
  const { cloudError } = getApp().globalData
  if (cloudError) throw new Error(cloudError)
}

async function call(action, data) {
  requireCloud()
  const { result } = await wx.cloud.callFunction({
    name: 'inventory',
    data: { action, ...data }
  })
  if (!result || !result.ok) {
    const error = new Error((result && result.message) || '云端请求失败，请重试')
    error.reselect = result?.reselect === true
    error.conflicts = result && result.conflicts
    error.latest = result && result.latest
    error.duplicates = result?.duplicates
    throw error
  }
  return result
}

function newId() {
  const random = () => Math.random().toString(36).slice(2, 12)
  return `${Date.now().toString(36)}-${random()}${random()}`
}

module.exports = {
  call,
  requireCloud,
  newId,
  listItems: (room, query, cursor, familyId, archived = false) => call('list', { room, query, cursor, familyId, archived }),
  listLocations: (familyId, room) => call('locations', { familyId, room }),
  listRooms: (familyId, archived = false) => call('rooms', { familyId, archived }),
  shareMany: (familyId, entries) => call('shareMany', { familyId, entries }),
  boxes: async familyId => {
    const boxes = []
    let cursor = ''
    do {
      const page = await call('boxes', { familyId, cursor })
      boxes.push(...page.boxes)
      cursor = page.cursor
    } while (cursor)
    return boxes.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  },
  boxItems: (familyId, boxId, cursor) => call('list', { familyId, boxId, cursor }),
  saveBox: data => call('saveBox', data),
  familyStatus: () => call('familyStatus', {}),
  createFamily: name => call('familyCreate', { name }),
  joinFamily: (name, invite) => call('familyJoin', { name, invite }),
  inviteFamily: familyId => call('familyInvite', { familyId }),
  leaveFamily: familyId => call('familyLeave', { familyId }),
  removeMember: (familyId, key) => call('familyRemove', { familyId, key }),
  shareItem: (id, familyId, baseRevision) => call('share', { id, familyId, baseRevision }),
  changeStatus: (action, data) => call(action, data),
  getItem: id => call('get', { id }),
  saveItem: data => {
    if (!data.base) return call('save', data)
    const { revision, name, aliases, room, location, photoTag } = data.base
    return call('save', { ...data, base: { revision, name, aliases, room, location, photoTag } })
  },
  loadPhoto: async id => (await call('photo', { id })).src
}
