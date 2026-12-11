const { call, newId } = require('../../services/items')

Page({
  data: { places: [], source: null, sourceIndex: 0, toRoom: '', toLocation: '', job: null, busy: false, error: '' },
  onLoad(options) { this.familyId = options.familyId || ''; this.preferredRoom = decodeURIComponent(options.room || '') },
  onShow() { this.refresh() },
  onUnload() { this.closed = true },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },
  request(action, data = {}) { return call(action, { familyId: this.familyId, ...data }) },
  async run(work) {
    if (this.data.busy) return
    this.setData({ busy: true, error: '' })
    try { await work() }
    catch (error) { if (!this.closed) this.setData({ error: error.message || '读取失败，请重试' }) }
    finally { if (!this.closed) this.setData({ busy: false }) }
  },
  async catalog() {
    const places = []
    let more = true
    while (more && !this.closed) {
      const page = await this.request('mergeCatalog', { offset: places.length })
      places.push(...page.places.map(p => ({ ...p, label: p.room + ' › ' + p.location })))
      more = page.more
    }
    if (this.closed) return
    const index = Math.max(0, places.findIndex(p => p.room === this.preferredRoom))
    const source = places[index] || null
    this.setData({ places, source, sourceIndex: index, toRoom: source?.room || '', toLocation: '' })
  },
  refresh() {
    return this.run(async () => {
      const { job } = await this.request('mergeRead')
      if (this.closed) return
      this.setData({ job })
      if (job?.status !== 'running') await this.catalog()
    })
  },
  sourceChanged(event) {
    const sourceIndex = Number(event.detail.value)
    const source = this.data.places[sourceIndex]
    this.setData({ source, sourceIndex, toRoom: source.room, toLocation: '', error: '' })
  },
  targetChanged(event) {
    const target = this.data.places[Number(event.detail.value)]
    this.setData({ toRoom: target.room, toLocation: target.location, error: '' })
  },
  input(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: '' }) },
  async apply(job) {
    while (!this.closed && job.status === 'running') {
      this.setData({ job })
      job = (await this.request('mergeStep', { id: job.id })).job
      getApp().globalData.recordsVersion++
    }
    if (!this.closed) {
      this.setData({ job })
      await this.catalog()
    }
  },
  resume() { return this.run(() => this.apply(this.data.job)) },
  merge() {
    return this.run(async () => {
      const { source } = this.data
      const toRoom = this.data.toRoom.trim(), toLocation = this.data.toLocation.trim()
      if (!source || !toRoom || !toLocation || (source.room === toRoom && source.location === toLocation)) {
        this.setData({ error: '请选择原位置，再填写不同的目标位置' })
        return
      }
      const { confirm } = await wx.showModal({ title: '确认合并位置？',
        content: '「' + source.label + '」当前有 ' + source.count + ' 件物品，将统一记为「' + toRoom + ' › ' + toLocation + '」。',
        confirmText: '合并位置' })
      if (!confirm || this.closed) return
      const { job } = await this.request('mergeStart', { id: newId(), previous: this.data.job?.id || '',
        room: source.room, location: source.location, toRoom, toLocation })
      if (!this.closed) await this.apply(job)
    })
  },
  goBack() { wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) }) }
})
