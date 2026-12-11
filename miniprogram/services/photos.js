const TARGET_BYTES = 200 * 1024
const MAX_BYTES = 320 * 1024
const PASSES = [
  [1600, 78], [1200, 68], [960, 62], [720, 58], [512, 52], [360, 48], [240, 48]
]

function fileSize(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().stat({
      path: filePath,
      success: ({ stats }) => resolve(stats.size),
      fail: reject
    })
  })
}

async function preparePhoto(file) {
  const source = file.tempFilePath
  const size = file.size || await fileSize(source)
  let info = {}
  try {
    info = await wx.getImageInfo({ src: source })
  } catch (error) {
    // Some devices can compress an image even when metadata is unavailable.
  }
  let best = { path: source, size }
  if (size <= TARGET_BYTES) return best

  for (const [maxSide, quality] of PASSES) {
    try {
      const dimensions = {}
      if (info.width && info.height) {
        const scale = Math.min(1, maxSide / Math.max(info.width, info.height))
        dimensions.compressedWidth = Math.max(1, Math.round(info.width * scale))
        dimensions.compressedHeight = Math.max(1, Math.round(info.height * scale))
      }
      const { tempFilePath } = await wx.compressImage({ src: source, quality, ...dimensions })
      const bytes = await fileSize(tempFilePath)
      if (bytes >= best.size) continue

      best = { path: tempFilePath, size: bytes }
      if (bytes <= TARGET_BYTES) break
    } catch (error) {
      // The original temporary image remains available if native compression fails.
    }
  }

  return best
}

async function encodePhoto(file) {
  const { path, size } = await preparePhoto(file)
  if (size > MAX_BYTES) throw new Error('这张照片压缩后仍过大，请重新选择')
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: ({ data }) => resolve(data),
      fail: reject
    })
  })
}

module.exports = { encodePhoto }
