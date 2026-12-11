const { loadPhoto } = require('../../services/items')

Component({
  properties: {
    recordId: String,
    revision: String,
    tempPath: String,
    label: String,
    emptyLabel: String,
    lazy: Boolean,
    retryable: Boolean,
    mode: { type: String, value: 'aspectFill' }
  },
  data: { src: '', failed: false },
  observers: {
    'recordId,revision,tempPath'() {
      if (this.visible) this.loadPhoto()
    }
  },
  lifetimes: {
    ready() {
      if (!this.properties.lazy) {
        this.visible = true
        this.loadPhoto()
        return
      }
      this.observer = this.createIntersectionObserver()
      this.observer.relativeToViewport({ top: 120, bottom: 160 }).observe('.photo', entry => {
        if (entry.intersectionRatio <= 0) return
        this.observer.disconnect()
        this.visible = true
        this.loadPhoto()
      })
    },
    detached() {
      if (this.observer) this.observer.disconnect()
      this.loadVersion = -1
    }
  },
  methods: {
    async loadPhoto() {
      const version = (this.loadVersion || 0) + 1
      this.loadVersion = version
      const { recordId, tempPath } = this.properties
      this.setData({ src: tempPath || '', failed: false })
      if (tempPath || !recordId) return

      try {
        const src = await loadPhoto(recordId)
        if (this.loadVersion === version) this.setData({ src })
      } catch (error) {
        if (this.loadVersion === version) this.setData({ failed: true })
      }
    },
    imageError() {
      this.setData({ src: '', failed: true })
    }
  }
})
