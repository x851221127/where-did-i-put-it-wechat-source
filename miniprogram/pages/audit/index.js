const { call, newId, listRooms } = require('../../services/items')

Page({
  data: { rooms: [], room: '', roomIndex: 0, head: null, rows: [], page: 0, busy: false, error: '' },
  onLoad(options) {
    this.familyId = options.familyId || ''
    this.setData({ room: decodeURIComponent(options.room || '') })
  },
  onShow() { this.refresh() },
  onUnload() { this.closed = true },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },

  async run(work) {
    if (this.data.busy) return
    this.setData({ busy: true, error: '' })
    try { await work() }
    catch (error) { if (!this.closed) this.setData({ error: error.message || '盘点读取失败，请重试' }) }
    finally { if (!this.closed) this.setData({ busy: false }) }
  },
  request(action, other = {}) {
    return call(action, { familyId: this.familyId, room: this.data.room, ...other })
  },
  async refresh() {
    return this.run(async () => {
      const [current, past] = await Promise.all([listRooms(this.familyId), this.request('auditRooms')])
      if (this.closed) return
      const rooms = [...new Set([...current.rooms, ...past.rooms])].sort((a, b) => a.localeCompare(b, 'zh-CN'))
      const room = rooms.includes(this.data.room) ? this.data.room : rooms[0] || ''
      this.setData({ rooms, room, roomIndex: Math.max(0, rooms.indexOf(room)) })
      if (room) await this.read(0)
      else this.setData({ head: null, rows: [], page: 0 })
    })
  },
  selectRoom(event) {
    const room = this.data.rooms[Number(event.detail.value)]
    if (!room || this.data.busy) return
    this.setData({ room, roomIndex: Number(event.detail.value), head: null, rows: [], page: 0 })
    return this.run(() => this.read(0))
  },
  async build(head) {
    while (!this.closed && head?.status === 'building') {
      this.setData({ head, rows: [] })
      head = (await this.request('auditBuild', { session: head.session })).head
    }
  },
  async read(page, direction = 1) {
    let result = await this.request('auditRead', { page })
    if (this.closed) return
    if (result.head?.status === 'building') {
      await this.build(result.head)
      if (this.closed) return
      result = await this.request('auditRead', { page: 0 })
    }
    if (this.closed) return
    const { head } = result
    if (head?.status === 'done') {
      const step = direction
      let missing = result.rows.filter(row => !row.found)
      while (!missing.length && head.found < head.total && !this.closed) {
        const next = result.page + step
        if (next < 0 || next >= head.pages) break
        result = await this.request('auditRead', { session: head.session, page: next })
        missing = result.rows.filter(row => !row.found)
      }
      if (!this.closed) this.setData({ head, rows: missing, page: result.page })
    } else this.setData({ head, rows: result.rows, page: result.page })
  },
  changePage(event) {
    const delta = Number(event.currentTarget.dataset.delta)
    return this.run(() => this.read(this.data.page + delta, delta))
  },
  start() {
    return this.run(async () => {
      if (this.data.head?.status === 'done') {
        const { confirm } = await wx.showModal({ title: '重新盘点这个房间？', content: '新清单将替换本房间上次盘点结果。', confirmText: '开始盘点' })
        if (!confirm || this.closed) return
      }
      const { head } = await this.request('auditStart', { session: newId(), previous: this.data.head?.session || '' })
      if (this.closed) return
      await this.build(head)
      if (!this.closed) await this.read(0)
    })
  },
  mark(event) {
    const row = this.data.rows.find(item => item.id === event.currentTarget.dataset.id)
    if (!row || this.data.head?.status !== 'active') return
    return this.run(async () => {
      const { head, rows } = await this.request('auditMark', { session: this.data.head.session,
        page: this.data.page, id: row.id, found: !row.found, version: row.version || 0 })
      if (!this.closed) this.setData({ head, rows })
    })
  },
  finish() {
    return this.run(async () => {
      const { confirm } = await wx.showModal({ title: '结束本次盘点？', content: '未勾选的物品将列入待核对清单。', confirmText: '结束盘点' })
      if (!confirm || this.closed) return
      await this.request('auditFinish', { session: this.data.head.session })
      if (!this.closed) await this.read(0)
    })
  },
  goBack() { wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) }) }
})
