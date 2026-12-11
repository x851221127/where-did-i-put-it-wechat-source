const { familyStatus, createFamily, joinFamily, inviteFamily, leaveFamily, removeMember } = require('../../services/items')

Page({
  data: { family: null, invite: '', outgoing: '', name: '', busy: false, loading: true, error: '', loadError: '' },

  onLoad(options) {
    this.setData({ invite: options.invite || '' })
  },

  onShow() {
    if (!this.data.busy) this.refresh()
  },

  onUnload() {
    this.closed = true
  },

  async refresh() {
    const version = (this.version || 0) + 1
    this.version = version
    this.setData({ loading: true, loadError: '' })
    try {
      const { family } = await familyStatus()
      if (this.closed || this.version !== version) return
      this.setData({ family, outgoing: this.data.family?.id === family?.id ? this.data.outgoing : '' })
    } catch (error) {
      if (!this.closed && this.version === version) this.setData({ loadError: error.message || '无法读取家庭信息' })
    } finally {
      if (!this.closed && this.version === version) this.setData({ loading: false })
    }
  },

  updateName(event) {
    this.setData({ name: event.detail.value, error: '' })
  },

  async act(event) {
    if (this.data.busy || this.data.loading || this.data.loadError) return
    const { action, key } = event.currentTarget.dataset
    const { family, invite } = this.data
    const name = this.data.name.trim()
    this.setData({ busy: true, error: '' })
    try {
      let result
      if (action === 'create' || action === 'join') {
        if (!name) throw new Error('请填写你在家里的称呼')
        result = action === 'create' ? await createFamily(name) : await joinFamily(name, invite)
      } else if (action === 'invite') {
        const result = await inviteFamily(family.id)
        if (!this.closed) this.setData({ outgoing: result.invite })
        return
      } else {
        const leaving = action === 'leave'
        const member = family.members.find(person => person.key === key)
        const { confirm } = await wx.showModal({
          title: leaving ? '退出家庭？' : '移除这位成员？',
          content: leaving ? '退出后，你将无法查看或编辑家庭物品。已共享的物品会留在家庭清单中。' :
            '移除后，' + member.name + '将无法查看或编辑家庭物品。',
          confirmText: leaving ? '退出家庭' : '移除成员'
        })
        if (!confirm || this.closed) return
        result = leaving ? await leaveFamily(family.id) : await removeMember(family.id, key)
      }
      const app = getApp()
      app.globalData.activeFamilyId = result.family?.id || ''
      app.globalData.recordsVersion += 1
      if (!this.closed) this.setData({ family: result.family, outgoing: '', invite: '', name: '' })
    } catch (error) {
      if (!this.closed) this.setData({ error: error.message || '操作失败，请重试' })
    } finally {
      if (!this.closed) this.setData({ busy: false })
    }
  },

  onShareAppMessage(event) {
    if (event.from === 'button' && this.data.outgoing && this.data.family?.isOwner) {
      return { title: '邀请你一起记录家里的物品', path: '/pages/family/index?invite=' + this.data.outgoing }
    }
    return { title: '收哪儿了', path: '/pages/home/index' }
  },

  openItems() {
    getApp().globalData.activeFamilyId = this.data.family.id
    wx.reLaunch({ url: '/pages/home/index' })
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  }
})
