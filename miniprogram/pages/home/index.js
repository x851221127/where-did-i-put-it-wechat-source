const { listItems, listRooms, familyStatus, shareMany } = require('../../services/items')

const { toggleSelection } = require('../../services/selection')
const drafts = require('../../services/drafts')

Page({
  data: {
    archived: false,
    rooms: [],
    drafts: [],
    room: '',
    roomsError: '',
    selecting: false,
    selectionMode: '',
    selected: {},
    count: 0,
    sharing: false,
    batchError: '',
    query: '',
    familyId: '',
    items: [],
    loading: true,
    moreLoading: false,
    error: ''
  },

  onShow() {
    const { recordsVersion, activeFamilyId } = getApp().globalData
    if (this.pickingBox) {
      this.pickingBox = false
      if (this.data.selecting && activeFamilyId === this.data.familyId) return
    }
    this.refreshDrafts(activeFamilyId)
    if (this.data.familyId !== activeFamilyId || activeFamilyId || this.seenVersion !== recordsVersion) {
      this.seenVersion = recordsVersion
      this.refreshScope(activeFamilyId)
    }
  },

  refreshDrafts(familyId) {
    try { this.setData({ drafts: drafts.list(familyId) }) } catch (error) { this.setData({ drafts: [] }) }
  },

  resumeDraft(event) {
    wx.navigateTo({ url: '/pages/editor/index?draft=' + encodeURIComponent(event.currentTarget.dataset.id) })
  },

  openOrganizer(event) {
    const page = event.currentTarget.dataset.page
    wx.navigateTo({ url: '/pages/' + page + '/index?familyId=' + encodeURIComponent(this.data.familyId) +
      '&room=' + encodeURIComponent(this.data.room) })
  },

  onUndone() { this.refreshScope(this.data.familyId) },

  openBoxes() {
    wx.navigateTo({ url: '/pages/boxes/index?familyId=' + encodeURIComponent(this.data.familyId) })
  },

  refreshScope(familyId) {
    this.refreshDrafts(familyId)
    this.cancelSelection()
    if (familyId !== this.data.familyId) this.setData({ familyId, archived: false, rooms: [], room: '' })
    return Promise.all([this.refreshRooms(), this.reload()])
  },

  async refreshRooms() {
    const version = (this.roomsVersion || 0) + 1
    this.roomsVersion = version
    this.setData({ roomsError: '' })
    try {
      const { rooms } = await listRooms(this.data.familyId, this.data.archived)
      if (version !== this.roomsVersion) return
      this.setData({ rooms })
      if (this.data.room && !rooms.includes(this.data.room)) {
        this.setData({ room: '' })
        await this.reload()
      }
    } catch (error) {
      if (version === this.roomsVersion) this.setData({ roomsError: error.message || '房间加载失败' })
    }
  },

  openFamily() {
    if (this.data.sharing) return
    wx.navigateTo({ url: '/pages/family/index' })
  },

  async selectScope(event) {
    if (this.data.sharing) return
    const family = event.currentTarget.dataset.scope === 'family'
    const version = (this.scopeVersion || 0) + 1
    this.scopeVersion = version
    let familyId = ''
    if (family) {
      try {
        const result = await familyStatus()
        if (this.scopeVersion !== version) return
        if (!result.family) return this.openFamily()
        familyId = result.family.id
      } catch (error) {
        if (this.scopeVersion === version) wx.showToast({ title: error.message || '无法读取家庭', icon: 'none' })
        return
      }
    }
    getApp().globalData.activeFamilyId = familyId
    return this.refreshScope(familyId)
  },

  onHide() {
    this.scopeVersion = (this.scopeVersion || 0) + 1
  },

  onUnload() {
    clearTimeout(this.searchTimer)
    this.requestVersion = -1
    this.roomsVersion = -1
    this.closed = true
  },

  onPullDownRefresh() {
    if (this.data.sharing) return wx.stopPullDownRefresh()
    this.refreshScope(this.data.familyId).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (!this.data.error) this.loadMore()
  },

  search(event) {
    if (this.data.sharing) return
    if (this.data.selectionMode !== 'pack') this.cancelSelection()
    this.setData({ query: event.detail.value })
    clearTimeout(this.searchTimer)
    this.requestVersion = (this.requestVersion || 0) + 1
    this.setData({ loading: true, moreLoading: false, error: '' })
    this.searchTimer = setTimeout(() => this.reload(), 240)
  },

  clearSearch() {
    if (this.data.sharing) return
    if (this.data.selectionMode !== 'pack') this.cancelSelection()
    this.setData({ query: '' })
    this.reload()
  },

  toggleArchive() {
    if (this.data.sharing) return
    this.setData({ archived: !this.data.archived, room: '', rooms: [], query: '' })
    this.refreshScope(this.data.familyId)
  },

  selectRoom(event) {
    const room = event.currentTarget.dataset.room || ''
    if (room === this.data.room || this.data.sharing) return
    if (this.data.selectionMode !== 'pack') this.cancelSelection()
    this.setData({ room })
    this.reload()
  },

  reload() {
    clearTimeout(this.searchTimer)
    this.cursor = null
    this.requestVersion = (this.requestVersion || 0) + 1
    this.setData({ items: [], loading: true, moreLoading: false, error: '' })
    return this.fetchItems(false)
  },

  loadMore() {
    if (!this.cursor || this.data.loading || this.data.moreLoading) return
    this.setData({ moreLoading: true, error: '' })
    this.fetchItems(true)
  },

  async fetchItems(append) {
    const version = this.requestVersion
    const { room, query } = this.data
    try {
      const { items, cursor } = await listItems(room, query.trim(), this.cursor, this.data.familyId, this.data.archived)
      if (version !== this.requestVersion) return
      this.cursor = cursor
      this.setData({ items: append ? this.data.items.concat(items) : items })
    } catch (error) {
      if (version === this.requestVersion) this.setData({ error: error.message || '加载失败，请重试' })
    } finally {
      if (version === this.requestVersion) this.setData({ loading: false, moreLoading: false })
    }
  },

  cancelSelection() {
    if (this.data.sharing) return
    this.setData({ selecting: false, selectionMode: '', selected: {}, count: 0, batchError: '' })
  },

  startSelection(event) {
    if (this.data.archived || this.data.sharing || this.data.selecting) return
    const mode = event.currentTarget.dataset.mode || (this.data.familyId ? 'pack' : 'share')
    if (mode === 'share' && this.data.familyId) return
    this.scopeVersion = (this.scopeVersion || 0) + 1
    this.setData({ selecting: true, selectionMode: mode })
    if (event.currentTarget.dataset.id) this.toggleItem(event.currentTarget.dataset.id)
  },

  toggleItem(id) {
    if (this.data.sharing) return
    const item = this.data.items.find(entry => entry._id === id)
    toggleSelection(this, item, this.data.selectionMode === 'share')
  },

  choosePackBox() {
    if (this.pickingBox || this.data.selectionMode !== 'pack' || !this.data.count) return
    const entries = Object.values(this.data.selected)
    this.pickingBox = true
    wx.navigateTo({
      url: '/pages/boxes/index?batchPack=1&familyId=' + encodeURIComponent(this.data.familyId),
      success: ({ eventChannel }) => eventChannel.emit('packSelection', entries),
      events: { packed: () => this.finishPackSelection(), reselect: () => this.finishPackSelection() },
      fail: () => {
        this.pickingBox = false
        this.setData({ batchError: '无法打开收纳箱，请重试' })
      }
    })
  },

  finishPackSelection() {
    if (this.closed) return
    this.cancelSelection()
    this.seenVersion = undefined
    if (!this.pickingBox) this.refreshScope(this.data.familyId)
  },

  async shareSelected() {
    const { count, selected, sharing, familyId } = this.data
    if (sharing || !count || familyId || this.data.selectionMode !== 'share') return
    this.setData({ sharing: true, batchError: '' })
    let completed = false
    try {
      const { family } = await familyStatus()
      if (this.closed) return
      if (!family) {
        this.setData({ batchError: '请先到家庭管理创建或加入家庭' })
        return
      }
      const { confirm } = await wx.showModal({
        title: '将 ' + count + ' 件物品移入家庭？',
        content: '家人将看到物品、照片、借用人和已有移位记录，并可更新存放位置。',
        confirmText: '移入家庭'
      })
      if (!confirm || this.closed) return
      const entries = Object.values(selected)
      await shareMany(family.id, entries)
      getApp().globalData.recordsVersion += 1
      completed = true
    } catch (error) {
      if (!this.closed) this.setData({ batchError: error.message || '共享失败，请重试' })
    } finally {
      if (!this.closed) this.setData({ sharing: false })
    }
    if (completed && !this.closed) {
      await this.refreshScope('')
      wx.showToast({ title: '已移入家庭', icon: 'success' })
    }
  },

  openItem(event) {
    if (this.data.selecting) return this.toggleItem(event.currentTarget.dataset.id)
    wx.navigateTo({ url: `/pages/detail/index?id=${encodeURIComponent(event.currentTarget.dataset.id)}` })
  },

  addItem() {
    wx.navigateTo({ url: '/pages/editor/index?familyId=' + encodeURIComponent(this.data.familyId) })
  }
})
