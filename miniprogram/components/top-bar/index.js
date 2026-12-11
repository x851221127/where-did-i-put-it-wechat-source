Component({
  properties: {
    title: String,
    brand: Boolean,
    back: Boolean,
    action: String,
    locked: Boolean
  },
  data: { inset: 52 },
  lifetimes: {
    attached() {
      const { statusBarHeight } = wx.getWindowInfo()
      const capsule = wx.getMenuButtonBoundingClientRect()
      this.setData({ inset: (capsule.bottom || (statusBarHeight || 20) + 32) + 2 })
    }
  },
  methods: {
    goBack() {
      if (!this.properties.locked) this.triggerEvent('back')
    },
    act() {
      if (!this.properties.locked) this.triggerEvent('action')
    }
  }
})
