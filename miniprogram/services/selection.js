function toggleSelection(page, item, allowLoan = false) {
  if (!item || item.archive) return
  const selected = { ...page.data.selected }
  const id = item._id
  if (Object.prototype.hasOwnProperty.call(selected, id)) {
    delete selected[id]
  } else {
    if (item.loan && !allowLoan) return wx.showToast({ title: '请先登记归还', icon: 'none' })
    if (page.data.count >= 20) return wx.showToast({ title: '每次最多选择 20 件', icon: 'none' })
    selected[id] = { id, baseRevision: item.revision || '' }
  }
  page.setData({ selected, count: Object.keys(selected).length, batchError: '' })
}

module.exports = { toggleSelection }
