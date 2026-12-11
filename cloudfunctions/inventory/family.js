const { randomBytes } = require('crypto')

const FAMILY_ID = /^[a-f0-9]{24}$/
const INVITE = /^([a-f0-9]{24})\.([a-f0-9]{32})$/

function memberDoc(db, openid) {
  return db.collection('families').doc('m-' + openid)
}

function familyDoc(db, id) {
  return db.collection('families').doc('f-' + id)
}

async function belongs(db, openid, familyId) {
  if (typeof familyId !== 'string' || !FAMILY_ID.test(familyId)) return false
  const { data } = await memberDoc(db, openid).get()
  return data?.familyId === familyId
}

function publicFamily(family, openid) {
  return {
    id: family._id.slice(2),
    isOwner: family.owner === openid,
    members: family.members.map(person => ({
      key: person.key, name: person.name, self: person.openid === openid, owner: person.openid === family.owner
    }))
  }
}

async function familyAction(db, event, openid) {
  return db.runTransaction(async tx => {
    const membership = memberDoc(tx, openid)
    const { data: current } = await membership.get()
    const action = event.action
    if (action === 'familyCreate' || action === 'familyJoin') {
      const name = typeof event.name === 'string' ? event.name.trim() : ''
      if (!name || name.length > 16) return { ok: false, message: '请填写 1 至 16 个字的家庭称呼' }
      const invite = typeof event.invite === 'string' && INVITE.exec(event.invite)
      if (action === 'familyJoin' && !invite) return { ok: false, message: '邀请无效，请家人重新发送' }
      if (current) {
        if (action === 'familyJoin' && current.familyId !== invite[1]) return { ok: false, message: '你已加入其他家庭' }
        const { data: family } = await familyDoc(tx, current.familyId).get()
        return { ok: true, family: publicFamily(family, openid) }
      }
      const id = invite && action === 'familyJoin' ? invite[1] : randomBytes(12).toString('hex')
      const doc = familyDoc(tx, id)
      const person = { openid, name, key: randomBytes(12).toString('hex') }
      let family
      if (action === 'familyJoin') {
        const { data } = await doc.get()
        if (!data || data.invite !== invite[2] || data.expiresAt <= Date.now()) {
          return { ok: false, message: '邀请已失效，请家人重新发送' }
        }
        family = { ...data, members: [...data.members, person] }
        await doc.update({ data: { members: family.members, invite: '', expiresAt: 0 } })
      } else {
        family = { owner: openid, members: [person] }
        await doc.set({ data: family })
      }
      await membership.set({ data: { familyId: id } })
      return { ok: true, family: publicFamily({ ...family, _id: 'f-' + id }, openid) }
    }

    if (!current) return action === 'familyStatus' ? { ok: true, family: null } : { ok: false, message: '你尚未加入家庭' }
    const doc = familyDoc(tx, current.familyId)
    const { data: family } = await doc.get()
    if (action === 'familyStatus') return { ok: true, family: publicFamily(family, openid) }
    if (event.familyId !== current.familyId) return { ok: false, message: '家庭已变更，请刷新' }

    if (action === 'familyInvite' && family.owner === openid) {
      const token = randomBytes(16).toString('hex')
      await doc.update({ data: { invite: token, expiresAt: Date.now() + 24 * 60 * 60 * 1000 } })
      return { ok: true, invite: current.familyId + '.' + token }
    }
    const leaving = action === 'familyLeave'
    const member = leaving ? family.members.find(p => p.openid === openid) : family.members.find(p => p.key === event.key)
    if ((!leaving && (action !== 'familyRemove' || family.owner !== openid)) || !member || member.openid === family.owner) {
      return { ok: false, message: '无法进行这项家庭成员操作' }
    }
    await memberDoc(tx, member.openid).remove()
    const members = family.members.filter(p => p.key !== member.key)
    await doc.update({ data: { members, invite: '', expiresAt: 0 } })
    return { ok: true, family: leaving ? null : publicFamily({ ...family, members }, openid) }
  })
}

module.exports = { familyAction, belongs, familyDoc }
