const { cloudEnvId } = require('./config')

App({
  globalData: {
    cloudError: '',
    activeFamilyId: '',
    recordsVersion: 0
  },

  onLaunch() {
    if (!cloudEnvId || cloudEnvId === 'YOUR_CLOUDBASE_ENV_ID') {
      this.globalData.cloudError = '请配置云环境后使用'
      return
    }
    if (!wx.cloud) {
      this.globalData.cloudError = '请更新微信后使用云开发'
      return
    }
    try {
      wx.cloud.init({ env: cloudEnvId })
    } catch (error) {
      this.globalData.cloudError = '云开发初始化失败，请检查云环境配置'
    }
  }
})
