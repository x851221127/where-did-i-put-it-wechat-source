const { call } = require('../../services/items')

Component({
  properties: { familyId: String, version: Number },
  data: { batch: null, busy: false, error: '' },
  lifetimes: {
    attached() { this.readyToLoad = true; this.refresh() },
    detached() { this.readyToLoad = false; this.request++ }
  },
  pageLifetimes: { show() { this.refresh() } },
  observers: { 'familyId,version': function () { if (this.readyToLoad) this.refresh() } },
  methods: {
    async refresh() {
      if (!this.readyToLoad) return
      const request = this.request = (this.request || 0) + 1
      const familyId = this.data.familyId || ''
      this.setData({ batch: null, error: '' })
      try {
        const { batch } = await call('lastBatch', { familyId })
        if (request === this.request) this.setData({ batch })
      } catch (error) { /* Other inventory actions remain available offline. */ }
    },
    async undo() {
      if (!this.data.batch || this.data.busy) return
      const { batch, familyId } = this.data
      this.setData({ busy: true, error: '' })
      try {
        const { confirm } = await wx.showModal({ title: '撤销上次' + (batch.packing ? '装箱' : '取出') + '？',
          content: '本次涉及 ' + batch.count + ' 件物品。已另行移动、借出或归档的物品将保留现状。', confirmText: '撤销操作' })
        if (!confirm || !this.readyToLoad || this.data.familyId !== familyId) return
        const { restored, skipped } = await call('undoBatch', { familyId, revision: batch.revision })
        getApp().globalData.recordsVersion++
        if (!this.readyToLoad || this.data.familyId !== familyId) return
        this.setData({ batch: null })
        this.triggerEvent('undone')
        await wx.showModal({ title: '撤销结果', content: '已恢复 ' + restored + ' 件，保留现状 ' + skipped + ' 件。', showCancel: false })
      } catch (error) {
        if (this.readyToLoad && this.data.familyId === familyId) this.setData({ error: error.message || '撤销失败，请重试' })
      } finally { if (this.readyToLoad) this.setData({ busy: false }) }
    }
  }
})
