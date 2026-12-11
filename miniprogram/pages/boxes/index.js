const { boxes, boxItems, saveBox, getItem, changeStatus, newId } = require('../../services/items')

const { toggleSelection } = require('../../services/selection')

Page({
  data: {
    familyId: '', boxes: [], box: null, items: [], more: false, loading: true, busy: false,
    form: false, name: '', room: '', packing: false, packCount: 0, reselect: false, error: '',
    selecting: false, selected: {}, count: 0, unpackForm: false, toRoom: '', toLocation: '', batchError: ''
  },

  onLoad(options) {
    this.target = options.pack || ''
    this.boxId = options.id || ''
    this.batchPack = options.batchPack === '1'
    this.setData({ familyId: options.familyId || '', packing: Boolean(this.target || this.batchPack) })
    if (this.batchPack) {
      this.channel = this.getOpenerEventChannel()
      this.channel?.on?.('packSelection', entries => {
        this.entries = entries
        this.setData({ packCount: entries.length })
      })
    }
  },

  onShow() { if (!this.data.form && !this.data.selecting) return this.refresh() },
  onUnload() { this.closed = true; this.version = (this.version || 0) + 1 },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (!this.data.unpackForm) this.loadMore() },

  async refresh() {
    if (this.data.busy) return
    const version = (this.version || 0) + 1
    this.version = version
    this.resetUnpack()
    this.cursor = null
    this.packItem = null
    this.setData({ loading: true, error: '', reselect: false, more: false, items: [], box: null })
    try {
      const all = await boxes(this.data.familyId)
      if (this.version !== version) return
      const box = all.find(entry => entry.id === this.boxId) || null
      this.setData({ boxes: all, box })
      if (this.target) {
        const { item } = await getItem(this.target)
        if (this.version !== version) return
        if (item.familyId !== this.data.familyId || item.loan || item.archive) throw new Error('物品状态已变更')
        this.packItem = item
      }
      if (box) await this.fetchItems(version)
    } catch (error) {
      if (this.version === version) this.setData({ error: error.message || '加载失败，请重试' })
    } finally {
      if (this.version === version) this.setData({ loading: false })
    }
  },

  async fetchItems(version) {
    const { familyId, box } = this.data
    const { items, cursor } = await boxItems(familyId, box.id, this.cursor)
    if (this.version !== version) return
    this.cursor = cursor
    this.setData({ items: this.data.items.concat(items), more: Boolean(cursor) })
  },

  async loadMore() {
    if (!this.cursor || this.data.loading || this.data.busy) return
    this.setData({ busy: true, error: '' })
    try { await this.fetchItems(this.version) }
    catch (error) { if (!this.closed) this.setData({ error: error.message || '加载失败' }) }
    finally { if (!this.closed) this.setData({ busy: false }) }
  },

  async selectBox(event) {
    if (this.data.busy || this.data.loading) return
    const id = event.currentTarget.dataset.id
    if (!this.data.packing) { this.boxId = id; return this.refresh() }
    if (this.batchPack && !this.entries?.length) return this.setData({ error: '请返回清单重新勾选物品' })
    if (!this.batchPack && !this.packItem) return this.refresh()
    this.setData({ busy: true, error: '' })
    try {
      const box = this.data.boxes.find(entry => entry.id === id)
      const subject = this.batchPack ? '选中的 ' + this.entries.length + ' 件物品' : this.packItem.name
      const { confirm } = await wx.showModal({ title: '确认装箱？', content: subject + '将放入「' + box.room + ' › ' + box.name + '」。', confirmText: '放入箱中' })
      if (!confirm || this.closed) return
      if (this.batchPack) {
        await changeStatus('packMany', { familyId: this.data.familyId, entries: this.entries, boxId: id, boxRevision: box.revision })
      } else {
        if (this.lastPack !== id) { this.lastPack = id; this.packOp = newId() }
        await changeStatus('pack', { id: this.target, boxId: id, operationId: this.packOp, baseRevision: this.packItem.revision })
      }
      getApp().globalData.recordsVersion += 1
      if (this.batchPack) this.channel.emit('packed')
      if (!this.closed) wx.navigateBack({ success: () => wx.showToast({ title: '已装箱', icon: 'success' }) })
    } catch (error) {
      if (!this.closed) this.setData({ error: error.message || '装箱失败', reselect: this.batchPack && !!error.reselect })
    } finally { if (!this.closed) this.setData({ busy: false }) }
  },

  reselectItems() {
    if (this.data.busy) return
    this.channel.emit('reselect')
    wx.navigateBack()
  },

  startForm() {
    const box = this.data.box
    this.formId = box?.id || newId()
    this.baseRevision = box?.revision || ''
    this.attempt = null
    this.setData({ form: true, name: box?.name || '', room: box?.room || '', error: '' })
  },

  input(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: '', batchError: '' }) },

  async save() {
    if (this.data.busy) return
    const name = this.data.name.trim(), room = this.data.room.trim()
    if (!name || !room) return this.setData({ error: '请填写箱名和所在房间或区域' })
    const signature = JSON.stringify([this.formId, this.baseRevision, name, room])
    if (this.attempt?.signature !== signature) this.attempt = { signature, id: newId() }
    this.setData({ busy: true, error: '' })
    try {
      const { box } = await saveBox({ id: this.formId, baseRevision: this.baseRevision, operationId: this.attempt.id,
        familyId: this.data.familyId, name, room })
      getApp().globalData.recordsVersion += 1
      if (this.closed) return
      this.boxId = this.data.packing ? '' : box.id
      this.setData({ form: false })
    } catch (error) {
      if (!this.closed) this.setData({ error: error.message || '保存失败，请重试' })
      return
    } finally { if (!this.closed) this.setData({ busy: false }) }
    if (!this.closed) await this.refresh()
  },

  newItem() {
    wx.navigateTo({ url: '/pages/editor/index?boxId=' + this.boxId + '&familyId=' + this.data.familyId })
  },

  startUnpack() {
    if (!this.data.box || this.data.busy) return
    this.setData({ selecting: true, error: '', toRoom: this.data.box.room, toLocation: '' })
  },

  resetUnpack() {
    this.setData({ selecting: false, selected: {}, count: 0, unpackForm: false, batchError: '', toRoom: '', toLocation: '' })
  },

  showUnpackForm() {
    if (this.data.count && !this.data.busy) this.setData({ unpackForm: true, batchError: '' })
  },

  async unpackSelected() {
    const { box, familyId, selected, unpackForm, busy, count } = this.data
    if (busy || !box || !unpackForm || !count) return
    const room = this.data.toRoom.trim()
    const location = this.data.toLocation.trim()
    if (!room || !location) return this.setData({ batchError: '请填写取出后的房间和具体位置' })
    this.setData({ busy: true, batchError: '' })
    try {
      await changeStatus('unpackMany', { familyId, boxId: box.id, boxRevision: box.revision, entries: Object.values(selected), room, location })
      getApp().globalData.recordsVersion += 1
    } catch (error) {
      if (!this.closed) this.setData({ batchError: error.message || '取出失败，请重试' })
      return
    } finally {
      if (!this.closed) this.setData({ busy: false })
    }
    if (!this.closed) {
      this.setData({ undoVersion: (this.data.undoVersion || 0) + 1 })
      await this.refresh()
      if (!this.closed) wx.showToast({ title: '已取出 ' + count + ' 件', icon: 'success' })
    }
  },

  openItem(event) {
    if (this.data.busy) return
    const id = event.currentTarget.dataset.id
    if (this.data.selecting) return toggleSelection(this, this.data.items.find(item => item._id === id))
    wx.navigateTo({ url: '/pages/detail/index?id=' + id })
  },

  goBack() {
    if (this.data.busy) return
    if (this.data.unpackForm) return this.setData({ unpackForm: false, batchError: '' })
    if (this.data.selecting) return this.resetUnpack()
    if (this.data.form) { this.setData({ form: false }); return this.refresh() }
    if (this.boxId) { this.boxId = ''; return this.refresh() }
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  }
})
