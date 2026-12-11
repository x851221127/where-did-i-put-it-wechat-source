const { getItem, familyStatus, shareItem, listRooms, listLocations, newId, saveItem, changeStatus } = require('../../services/items')

function formatTime(timestamp) {
  const date = new Date(timestamp)
  const pad = value => ('0' + value).slice(-2)
  return date.getFullYear() + '/' + pad(date.getMonth() + 1) + '/' + pad(date.getDate()) + ' ' +
    pad(date.getHours()) + ':' + pad(date.getMinutes())
}

Page({
  data: {
    item: null, loading: true, error: '', moving: false, savingMove: false,
    moveRoom: '', moveLocation: '', roomOptions: [], locationOptions: [], moveError: '', showHistory: false,
    lending: false, returning: false, statusBusy: false, statusError: '', borrower: '', loanDate: ''
  },

  onLoad(options) {
    this.recordId = options.id
  },

  onShow() {
    this.loadRecord()
  },

  onUnload() {
    clearTimeout(this.locationTimer)
    this.closed = true
  },

  onPullDownRefresh() {
    if (this.data.savingMove || this.data.sharing || this.data.statusBusy) return wx.stopPullDownRefresh()
    this.loadRecord().finally(() => wx.stopPullDownRefresh())
  },

  async loadRecord() {
    const request = (this.request || 0) + 1
    this.request = request
    this.setData({ loading: true, item: null, moving: false, lending: false, returning: false, statusError: '', error: '', moveError: '', shareError: '' })
    try {
      const { item } = await getItem(this.recordId)
      if (!this.closed && request === this.request) {
        item.moves = (item.moves || []).map(move => ({ ...move, timeLabel: formatTime(move.at) }))
        this.setData({ item, archiveTime: item.archive ? formatTime(item.archive.at) : '', aliasLabel: (item.aliases || []).join('、') })
      }
    } catch (error) {
      if (!this.closed && request === this.request) this.setData({ error: error.message || '加载失败，请重试' })
    } finally {
      if (!this.closed && request === this.request) this.setData({ loading: false })
    }
  },

  async startMove(event) {
    const item = this.data.item
    const returning = event?.currentTarget?.dataset.mode === 'return'
    if (!item || item.archive || this.data.statusBusy || this.data.sharing || this.data.moving || Boolean(item.loan) !== returning) return
    this.moveAttempt = null
    this.setData({ moving: true, returning, lending: false, statusError: '', moveRoom: item.room, moveLocation: item.boxId && !returning ? '' : item.location, moveError: '', roomOptions: [], locationOptions: [] })
    this.refreshLocations(item.room)
    try {
      const { rooms } = await listRooms(item.familyId)
      if (!this.closed && this.data.moving && this.data.item?._id === item._id) this.setData({ roomOptions: rooms })
    } catch (error) {
      // The room and location fields also accept new places directly.
    }
  },

  async refreshLocations(room) {
    const item = this.data.item
    if (!room || !item || !this.data.moving) return
    try {
      const { locations } = await listLocations(item.familyId, room)
      if (!this.closed && this.data.moving && this.data.item?._id === item._id && room === this.data.moveRoom.trim()) {
        this.setData({ locationOptions: locations })
      }
    } catch (error) {
      // Manual entry is available while location suggestions are offline.
    }
  },

  updateMove(event) {
    const field = event.currentTarget.dataset.field
    const value = event.detail.value
    this.setData({ [field]: value, moveError: '' })
    if (field === 'moveRoom') {
      clearTimeout(this.locationTimer)
      this.setData({ locationOptions: [] })
      this.locationTimer = setTimeout(() => this.refreshLocations(value.trim()), 240)
    }
  },

  pickMoveRoom(event) {
    clearTimeout(this.locationTimer)
    const room = event.currentTarget.dataset.room
    this.setData({ moveRoom: room, locationOptions: [], moveError: '' })
    this.refreshLocations(room)
  },

  pickMoveLocation(event) {
    this.setData({ moveLocation: event.currentTarget.dataset.location, moveError: '' })
  },

  cancelMove() {
    if (!this.data.savingMove) this.setData({ moving: false, returning: false, moveError: '' })
  },

  async confirmMove() {
    const { item, savingMove } = this.data
    if (!item || savingMove || !this.data.moving) return
    const room = this.data.moveRoom.trim()
    const location = this.data.moveLocation.trim()
    if (!room || !location) return this.setData({ moveError: '请填写房间和具体位置' })
    if (this.data.returning) return this.applyStatus('return', { room, location, keepBox: Boolean(item.boxId && room === item.room && location === item.location) })
    if (item.boxId) return this.applyStatus('unpack', { room, location })
    if (room === item.room && location === item.location) return this.cancelMove()
    if (!this.moveAttempt || this.moveAttempt.room !== room || this.moveAttempt.location !== location) {
      this.moveAttempt = { editorId: newId(), room, location }
    }
    this.setData({ savingMove: true, moveError: '' })
    try {
      await saveItem({
        ...this.moveAttempt, id: item._id, name: item.name, familyId: item.familyId,
        photo: null, sequence: 1, baseRevision: item.revision, base: item
      })
      getApp().globalData.recordsVersion += 1
      if (!this.closed) {
        await this.loadRecord()
        wx.showToast({ title: '位置已更新', icon: 'success' })
      }
    } catch (error) {
      if (this.closed) return
      if (error.latest && error.conflicts?.includes('place')) {
        const latest = error.latest
        const { confirm } = await wx.showModal({ title: '存放位置已变更',
          content: '我的位置：' + room + ' › ' + location + '\n最新位置：' + latest.room + ' › ' + latest.location,
          confirmText: '用我的', cancelText: '用最新的' })
        if (this.closed) return
        if (confirm) {
          this.moveAttempt = null
          this.setData({ item: { ...item, ...latest }, moveError: '已选择我的位置，点保存确认' })
        } else await this.loadRecord()
      } else this.setData({ moveError: error.message || '移位失败，请重试' })
    } finally {
      if (!this.closed) this.setData({ savingMove: false })
    }
  },

  startLend() {
    const today = formatTime(Date.now()).slice(0, 10).replace(/\//g, '-')
    this.setData({ lending: true, moving: false, borrower: '', loanDate: today, statusError: '' })
  },

  updateLoan(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, statusError: '' })
  },

  cancelLend() {
    if (!this.data.statusBusy) this.setData({ lending: false, statusError: '' })
  },

  lend() {
    const borrower = this.data.borrower.trim()
    if (!borrower) return this.setData({ statusError: '请填写借用人' })
    return this.applyStatus('lend', { borrower, date: this.data.loanDate })
  },

  async toggleArchive() {
    if (this.data.statusBusy || !this.data.item) return
    const archive = !this.data.item.archive
    const { confirm } = await wx.showModal({
      title: archive ? '归档这件物品？' : '恢复到日常清单？',
      content: archive ? '归档后可以在「查看归档」中找到并恢复这件物品。' : '恢复后可以在原清单中搜索和编辑。',
      confirmText: archive ? '归档' : '恢复'
    })
    if (confirm && !this.closed) await this.applyStatus(archive ? 'archive' : 'restore', {})
  },

  async applyStatus(action, fields) {
    const item = this.data.item
    if (!item || this.data.statusBusy) return
    const signature = JSON.stringify([action, item.revision, fields])
    if (this.statusAttempt?.signature !== signature) this.statusAttempt = { signature, id: newId() }
    this.setData({ statusBusy: true, statusError: '' })
    try {
      await changeStatus(action, { ...fields, id: item._id, baseRevision: item.revision, operationId: this.statusAttempt.id })
      getApp().globalData.recordsVersion += 1
      if (!this.closed) {
        await this.loadRecord()
        const titles = { lend: '已登记借出', return: '已归还', archive: '已归档', restore: '已恢复', unpack: '已取出' }
        wx.showToast({ title: titles[action], icon: 'success' })
      }
    } catch (error) {
      if (!this.closed) this.setData({ statusError: error.message || '操作失败，请重试' })
    } finally {
      if (!this.closed) this.setData({ statusBusy: false })
    }
  },

  packItem() {
    const item = this.data.item
    wx.navigateTo({ url: '/pages/boxes/index?pack=' + item._id + '&familyId=' + item.familyId })
  },

  addHere() {
    wx.navigateTo({ url: '/pages/editor/index?fromItem=' + encodeURIComponent(this.recordId) })
  },

  toggleHistory() {
    this.setData({ showHistory: !this.data.showHistory })
  },

  async shareToFamily() {
    const item = this.data.item
    if (!item || item.familyId || this.data.sharing) return
    this.setData({ sharing: true, shareError: '' })
    try {
      const { family } = await familyStatus()
      if (this.closed) return
      if (!family) {
        wx.navigateTo({ url: '/pages/family/index' })
        return
      }
      const { confirm } = await wx.showModal({
        title: '移入家庭物品？',
        content: '家人将看到物品、照片、借用人和已有移位记录，并可更新存放位置。',
        confirmText: '移入家庭'
      })
      if (!confirm || this.closed) return
      await shareItem(item._id, family.id, item.revision)
      getApp().globalData.recordsVersion += 1
      if (!this.closed) await this.loadRecord()
    } catch (error) {
      if (!this.closed) this.setData({ shareError: error.message || '共享失败，请重试' })
    } finally {
      if (!this.closed) this.setData({ sharing: false })
    }
  },

  edit() {
    if (this.data.item) wx.navigateTo({ url: `/pages/editor/index?id=${encodeURIComponent(this.recordId)}` })
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  }
})
