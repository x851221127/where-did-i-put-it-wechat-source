const drafts = require('../../services/drafts')
const { call, getItem, listRooms, listLocations, boxes, newId, requireCloud, saveItem } = require('../../services/items')
const { encodePhoto } = require('../../services/photos')

const ROOMS = ['选择房间', '书房', '玄关', '客厅', '卧室', '厨房', '卫生间', '阳台', '其他房间']
const CUSTOM_ROOM = ROOMS.length - 1

function roomForm(room) {
  const index = ROOMS.indexOf(room)
  if (index > 0 && index < CUSTOM_ROOM) return { roomIndex: index, customRoom: '' }
  return { roomIndex: CUSTOM_ROOM, customRoom: room }
}

const labels = { name: '物品名称', aliases: '别名', place: '存放位置', photo: '照片' }

function displayValue(field, item) {
  if (field === 'place') return item.room + ' › ' + item.location
  if (field === 'aliases') return (item.aliases || []).join('、') || '无别名'
  if (field === 'photo') return item.hasPhoto ? '已选照片' : '无照片'
  return item.name
}

Page({
  data: {
    rooms: ROOMS,
    roomIndex: 0,
    customRoom: '',
    roomOptions: [], locationOptions: [], boxId: '', draftLabel: '', hasDraft: false,
    name: '',
    aliasText: '',
    location: '',
    duplicates: [],
    conflicts: [],
    editing: false,
    familyId: '',
    loading: false,
    loadError: '',
    error: '',
    savedPhotoId: '',
    photoRevision: '',
    selectedPath: '',
    choosing: false,
    saving: false
  },

  onLoad(options) {
    this.setData({ familyId: options.familyId || '' })
    this.editorId = newId()
    this.recordId = options.id || newId()
    this.sequence = 0
    this.baseRevision = ''
    this.photoRemoved = false
    this.options = options
    this.sourceId = options.fromItem
    this.setData({ boxId: options.boxId || '' })
    if (options.draft) {
      try {
        const key = decodeURIComponent(options.draft)
        const draft = drafts.read(key)
        if (draft) return this.restoreDraft(key, draft)
      } catch (error) { /* Report unreadable local storage below. */ }
      this.setData({ loadError: '无法读取本机草稿，请返回清单后重试' })
      return
    }
    if (!options.id && !this.sourceId) {
      if (this.openDraft()) return
      if (options.boxId) this.loadBox(options.boxId)
      else this.refreshSuggestions()
    }
    if (options.id) {
      this.setData({ editing: true })
      this.loadRecord()
    } else if (this.sourceId) this.loadRecord()
  },

  onHide() {
    if (this.dirty && !this.finished && !this.data.saving) this.storeDraft()
  },

  onUnload() {
    clearTimeout(this.suggestionTimer)
    clearTimeout(this.duplicateTimer)
    if (this.dirty && !this.finished && !this.data.saving) this.storeDraft()
    this.closed = true
  },

  openDraft() {
    this.draftKey = drafts.key(this.data.familyId, this.data.editing ? this.recordId : '', this.data.boxId)
    try {
      const draft = drafts.read(this.draftKey)
      if (!draft) return false
      this.restoreDraft(this.draftKey, draft)
      return true
    } catch (error) {
      this.setData({ draftLabel: '无法读取本机草稿，请检查存储空间' })
      return false
    }
  },

  restoreDraft(key, draft) {
    this.draftKey = key
    this.draftStamp = draft.stamp
    this.recordId = draft.recordId
    this.editorId = draft.editorId
    this.sequence = draft.sequence
    this.base = draft.base
    this.baseRevision = this.base?.revision || ''
    this.photoRemoved = draft.photoRemoved
    this.selectedPhoto = null
    let photoPath = draft.photoPath || ''
    let label = '已恢复本机草稿'
    if (photoPath) {
      try {
        wx.getFileSystemManager().accessSync(photoPath)
        this.selectedPhoto = { file: { tempFilePath: photoPath }, localPath: photoPath }
      } catch (error) { photoPath = ''; label = '本机草稿照片已丢失，请重新选择' }
    } else if (draft.photoMissing) label = '照片未存入本机草稿，请重新选择'
    this.lastAttempt = draft.attempt && !draft.photoMissing && (!draft.photoPath || photoPath) ?
      { signature: draft.attempt, photo: this.selectedPhoto } : null
    this.setData({ ...draft.form, selectedPath: photoPath, hasDraft: true, draftLabel: label, loading: false, loadError: '' })
    this.refreshSuggestions()
    this.checkName()
  },

  storeDraft() {
    if (!this.draftKey || this.finished || !this.dirty) return
    const { editing, familyId, boxId, name, aliasText, roomIndex, customRoom, location, savedPhotoId, photoRevision } = this.data
    const stamp = newId()
    try {
      const photo = this.selectedPhoto
      if (photo && !photo.localPath) {
        try {
          photo.localPath = drafts.copyPhoto(photo.file, newId())
        } catch (error) { /* Preserve the text if the photo exceeds local storage. */ }
      }
      const photoMissing = Boolean(photo && !photo.localPath)
      drafts.write(this.draftKey, { version: 1, updatedAt: Date.now(), stamp, recordId: this.recordId,
        editorId: this.editorId, sequence: this.sequence, attempt: this.lastAttempt?.photo === photo ? this.lastAttempt?.signature || '' : '',
        photoRemoved: this.photoRemoved, photoPath: photo?.localPath || '', photoMissing, base: this.base || null,
        form: { editing, familyId, boxId, name, aliasText, roomIndex, customRoom, location, savedPhotoId, photoRevision } })
      if (photo?.localPath) {
        photo.file = { ...photo.file, tempFilePath: photo.localPath }
        this.setData({ selectedPath: photo.localPath })
      }
      this.draftStamp = stamp
      this.dirty = photoMissing
      this.setData({ hasDraft: true, draftLabel: photoMissing ? '文字已存本机，照片未存入草稿' : '草稿仅保存在本机' })
    } catch (error) {
      const photo = this.selectedPhoto
      if (photo?.localPath && photo.localPath !== photo.file.tempFilePath) {
        drafts.removePhoto(photo.localPath)
        photo.localPath = ''
      }
      this.setData({ draftLabel: '本机草稿保存失败，请检查存储空间' })
    }
  },

  changed() {
    this.dirty = true
    this.storeDraft()
  },

  async discardDraft() {
    if (this.data.saving || this.data.choosing) return
    const { confirm } = await wx.showModal({ title: '放弃本机草稿？', content: '这份尚未保存的修改和草稿照片会从本机移除。', confirmText: '放弃草稿' })
    if (!confirm || this.closed) return
    try { drafts.clear(this.draftKey, this.recordId, this.draftStamp) }
    catch (error) { return this.setData({ error: '草稿清理失败，请重试' }) }
    this.finished = true
    this.goBack()
  },

  async loadBox(id) {
    this.setData({ loading: true, loadError: '' })
    try {
      const box = (await boxes(this.data.familyId)).find(entry => entry.id === id)
      if (!box) throw new Error('无法访问这个收纳箱')
      if (!this.closed) this.setData({ ...roomForm(box.room), location: box.name })
    } catch (error) {
      if (!this.closed) this.setData({ loadError: error.message || '收纳箱加载失败' })
    } finally {
      if (!this.closed) this.setData({ loading: false })
    }
  },

  refreshSuggestions() {
    if (this.data.boxId) return
    const familyId = this.data.familyId
    listRooms(familyId).then(({ rooms }) => {
      if (!this.closed && this.data.familyId === familyId) this.setData({ roomOptions: rooms })
    }).catch(() => {})
    this.refreshLocations()
  },

  refreshLocations() {
    clearTimeout(this.suggestionTimer)
    const version = (this.locationVersion || 0) + 1
    this.locationVersion = version
    const room = this.data.roomIndex === CUSTOM_ROOM ? this.data.customRoom.trim() : this.data.roomIndex && ROOMS[this.data.roomIndex]
    this.setData({ locationOptions: [] })
    if (!room || this.data.boxId) return
    this.suggestionTimer = setTimeout(async () => {
      try {
        const { locations } = await listLocations(this.data.familyId, room)
        if (!this.closed && this.locationVersion === version) this.setData({ locationOptions: locations })
      } catch (error) { /* Keep manual entry available. */ }
    }, 160)
  },

  useRoom(event) {
    this.setData({ ...roomForm(event.currentTarget.dataset.value), error: '' })
    this.refreshLocations()
    this.changed()
  },

  useLocation(event) {
    this.setData({ location: event.currentTarget.dataset.value, error: '' })
    this.changed()
  },

  async loadRecord() {
    if (this.options?.draft && this.data.loadError) return this.onLoad(this.options)
    if (!this.sourceId && !this.data.editing && this.data.boxId) return this.loadBox(this.data.boxId)
    this.setData({ loading: true, loadError: '' })
    try {
      const { item } = await getItem(this.sourceId || this.recordId)
      if (this.closed) return
      if (this.sourceId) {
        this.setData({ ...roomForm(item.room), location: item.location, familyId: item.familyId || '', boxId: item.boxId || '' })
        if (!this.openDraft()) this.refreshSuggestions()
        return
      }
      if (item.archive) throw new Error('请先恢复已归档的物品')
      this.base = item
      this.baseRevision = item.revision
      this.setData({
        boxId: item.boxId || '', name: item.name,
        aliasText: (item.aliases || []).join('、'),
        familyId: item.familyId || '',
        ...roomForm(item.room),
        location: item.location,
        savedPhotoId: item.hasPhoto ? item._id : '',
        photoRevision: item.revision
      })
      if (!this.openDraft()) this.refreshSuggestions()
    } catch (error) {
      if (!this.closed) this.setData({ loadError: error.message || '加载失败，请重试' })
    } finally {
      if (!this.closed) this.setData({ loading: false })
    }
  },

  updateField(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: '' })
    if (event.currentTarget.dataset.field === 'name') this.checkName()
    if (event.currentTarget.dataset.field === 'customRoom') this.refreshLocations()
    this.changed()
  },

  checkName() {
    clearTimeout(this.duplicateTimer)
    const name = this.data.name.trim()
    const check = this.duplicateCheck = (this.duplicateCheck || 0) + 1
    this.confirmedName = ''
    this.setData({ duplicates: [] })
    if (!name || this.data.editing) return
    this.duplicateTimer = setTimeout(async () => {
      try {
        const { duplicates } = await call('duplicates', { name, familyId: this.data.familyId, id: this.recordId })
        if (this.duplicateCheck === check && !this.closed && !this.finished && name === this.data.name.trim()) this.setData({ duplicates })
      } catch (error) { /* Saving also checks for same-name items before upload. */ }
    }, 260)
  },

  anotherItem() {
    this.confirmedName = this.data.name.trim()
    this.duplicateCheck = (this.duplicateCheck || 0) + 1
    this.setData({ duplicates: [], error: '' })
  },

  openDuplicate(event) {
    wx.navigateTo({ url: '/pages/detail/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) })
  },

  selectRoom(event) {
    this.setData({ roomIndex: Number(event.detail.value), error: '' })
    this.refreshLocations()
    this.changed()
  },

  async choosePhoto() {
    if (this.data.choosing || this.data.saving) return
    this.setData({ choosing: true, error: '' })
    try {
      const { tapIndex } = await wx.showActionSheet({ itemList: ['拍照', '从相册选择'] })
      const { tempFiles } = await wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: [tapIndex === 0 ? 'camera' : 'album'],
        sizeType: ['compressed'],
        camera: 'back'
      })
      if (this.closed || !tempFiles.length) return
      this.selectedPhoto = { file: tempFiles[0] }
      this.photoRemoved = false
      this.setData({ selectedPath: tempFiles[0].tempFilePath })
      this.changed()
    } catch (error) {
      const reason = error.errMsg || ''
      if (!this.closed && !reason.includes('cancel')) {
        const message = reason.includes('privacy') || reason.includes('auth') || reason.includes('deny')
          ? '无法访问相机或相册，请检查微信授权后重试'
          : '选取照片失败，请重试'
        this.setData({ error: message })
      }
    } finally {
      if (!this.closed) this.setData({ choosing: false })
    }
  },

  removePhoto() {
    if (this.data.saving || this.data.choosing) return
    this.selectedPhoto = null
    this.photoRemoved = true
    this.setData({ selectedPath: '', savedPhotoId: '', error: '' })
    this.changed()
  },

  chooseVersion(event) {
    const { field, choice } = event.currentTarget.dataset
    const conflicts = this.data.conflicts.map(row => row.field === field ? { ...row, choice } : row)
    this.setData({ conflicts, allChosen: conflicts.every(row => row.choice) })
  },

  applyChoices() {
    if (!this.data.allChosen) return
    const { latest, mine } = this.review
    const keepMine = field => {
      const row = this.data.conflicts.find(entry => entry.field === field)
      if (row) return row.choice === 'mine'
      if (field === 'place') return this.base.room !== mine.room || this.base.location !== mine.location
      if (field === 'aliases') return JSON.stringify(this.base.aliases || []) !== JSON.stringify(mine.aliases)
      return this.base.name !== mine.name
    }
    const place = keepMine('place') ? mine : latest
    const aliases = keepMine('aliases') ? mine.aliases : latest.aliases
    const name = keepMine('name') ? mine.name : latest.name
    const cloudPhoto = this.data.conflicts.some(row => row.field === 'photo' && row.choice === 'cloud')
    if (cloudPhoto) {
      this.selectedPhoto = null
      this.photoRemoved = false
    }
    this.base = latest
    this.baseRevision = latest.revision
    this.review = null
    this.setData({ conflicts: [], allChosen: false, error: '', name, aliasText: aliases.join('、'),
      ...roomForm(place.room), location: place.location, boxId: latest.boxId || '', photoRevision: latest.revision,
      savedPhotoId: !this.photoRemoved && latest.hasPhoto ? latest._id : '',
      selectedPath: this.selectedPhoto ? this.data.selectedPath : '' })
    this.refreshLocations()
    this.changed()
  },

  resetForNext() {
    this.confirmedName = ''
    this.setData({ duplicates: [] })
    this.recordId = newId()
    this.editorId = newId()
    this.sequence = 0
    this.lastAttempt = null
    this.selectedPhoto = null
    this.photoRemoved = false
    this.sourceId = null
    this.setData({ hasDraft: false, draftLabel: '', name: '', aliasText: '', selectedPath: '', savedPhotoId: '', photoRevision: '', error: '' })
    wx.showToast({ title: '已保存，可以记下一件', icon: 'none' })
  },

  async save(event) {
    const { saving, choosing, loading, loadError, roomIndex, customRoom } = this.data
    if (saving || choosing || loading || loadError || this.finished) return

    const name = this.data.name.trim()
    const location = this.data.location.trim()
    const room = roomIndex === CUSTOM_ROOM ? customRoom.trim() : roomIndex && ROOMS[roomIndex]
    if (!name || !room || !location) {
      this.setData({ error: !name ? '请填写物品名称' : !room ? '请填写房间' : '请填写具体位置' })
      return
    }

    const addNext = !this.data.editing && event?.currentTarget?.dataset.next === 'yes'
    const aliases = [...new Set(this.data.aliasText.split(/[、，,；;]/).map(alias => alias.trim()).filter(alias => alias && alias !== name))]
    const mine = { name, aliases, room, location, hasPhoto: Boolean(this.selectedPhoto || this.data.savedPhotoId) }
    const signature = JSON.stringify([this.baseRevision, name, aliases, room, location, this.photoRemoved])
    if (this.lastAttempt?.signature !== signature || this.lastAttempt?.photo !== this.selectedPhoto) {
      this.sequence++
      this.lastAttempt = { signature, photo: this.selectedPhoto }
    }
    let photo = this.photoRemoved ? '' : null
    this.setData({ saving: true, error: '' })
    this.changed()
    const savedStamp = this.draftStamp
    try {
      requireCloud()
      if (this.selectedPhoto) {
        if (!this.selectedPhoto.base64) this.selectedPhoto.base64 = await encodePhoto(this.selectedPhoto.file)
        photo = this.selectedPhoto.base64
      }
      const { item } = await saveItem({
        id: this.recordId,
        familyId: this.data.familyId,
        boxId: this.data.boxId,
        warnDuplicates: !this.data.editing && this.confirmedName !== name,
        editorId: this.editorId,
        baseRevision: this.baseRevision,
        sequence: this.sequence,
        ...(this.base && { base: this.base }),
        aliases,
        name,
        room,
        location,
        photo
      })

      this.dirty = false
      try { drafts.clear(this.draftKey, this.recordId, savedStamp) }
      catch (error) { wx.showToast({ title: '已保存，草稿清理失败', icon: 'none' }) }
      getApp().globalData.recordsVersion += 1
      if (this.closed) return
      if (addNext) {
        if (item.boxId) this.setData({ ...roomForm(item.room), location: item.location })
        return this.resetForNext()
      }
      this.finished = true
      const showSaved = () => wx.showToast({ title: '已保存到云端', icon: 'success' })
      const url = `/pages/detail/index?id=${encodeURIComponent(item._id)}`
      if (this.data.editing) {
        wx.navigateBack({ success: showSaved, fail: () => wx.redirectTo({ url, complete: showSaved }) })
      } else {
        wx.redirectTo({ url, complete: showSaved })
      }
    } catch (error) {
      if (!this.closed && error.duplicates?.length) this.setData({ duplicates: error.duplicates })
      if (!this.closed && error.conflicts?.length && error.latest) {
        this.review = { latest: error.latest, mine }
        const conflicts = error.conflicts.map(field => ({ field, label: labels[field], choice: '',
          mine: displayValue(field, mine), cloud: displayValue(field, error.latest) }))
        this.setData({ conflicts, allChosen: false, latestPhotoId: error.latest.hasPhoto ? this.recordId : '',
          latestRevision: error.latest.revision })
      }
      if (!this.closed) this.setData({ error: error.message || '保存失败，请检查网络后重试' })
    } finally {
      if (!this.closed) this.setData({ saving: false })
    }
  },

  goBack() {
    if (this.data.saving && !this.finished) return
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  }
})
