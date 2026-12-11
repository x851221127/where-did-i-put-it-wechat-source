const PREFIX = 'shouna:draft:v1:'

function key(familyId, itemId, boxId) {
  return PREFIX + (familyId || 'personal') + ':' + (itemId ? 'edit:' + itemId : 'new:' + (boxId || 'loose'))
}

function read(id) {
  if (typeof id !== 'string' || !id.startsWith(PREFIX)) return null
  const value = wx.getStorageSync(id)
  return value?.version === 1 && value.form && value.recordId && value.editorId ? value : null
}

function list(familyId) {
  const ids = wx.getStorageInfoSync().keys.filter(id => id.startsWith(PREFIX + (familyId || 'personal') + ':'))
  return ids.map(id => {
    const draft = read(id)
    return draft && { id, name: draft.form.name || '未命名物品', updatedAt: draft.updatedAt }
  }).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt)
}

function copyPhoto(file, id) {
  const ext = (file.tempFilePath.match(/\.(png|jpe?g|webp|gif|heic)$/i) || [null, 'jpg'])[1]
  const path = wx.env.USER_DATA_PATH + '/shouna-draft-' + id + '.' + ext
  wx.getFileSystemManager().copyFileSync(file.tempFilePath, path)
  return path
}

function removePhoto(path) {
  if (!path) return
  const root = wx.env.USER_DATA_PATH + '/'
  if (!path.startsWith(root) || !/^shouna-draft-[a-z0-9-]+\.[a-z0-9]+$/i.test(path.slice(root.length))) return
  try { wx.getFileSystemManager().unlinkSync(path) } catch (error) { /* Already removed. */ }
}

function write(id, draft) {
  const previous = read(id)
  wx.setStorageSync(id, draft)
  if (previous?.photoPath !== draft.photoPath) removePhoto(previous?.photoPath)
}

function clear(id, recordId, stamp) {
  const previous = read(id)
  if (!previous || previous.recordId !== recordId || previous.stamp !== stamp) return
  wx.removeStorageSync(id)
  removePhoto(previous.photoPath)
}

module.exports = { key, read, list, copyPhoto, removePhoto, write, clear }
