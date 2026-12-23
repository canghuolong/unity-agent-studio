// The empty preference inherits Codex settings. "default" explicitly requests Standard.
export const speeds = ['', 'default', 'priority', 'ultrafast']
export const isSpeed = tier => speeds.includes(tier)
export const accelerated = tier => tier === 'priority' || tier === 'ultrafast'

export function supportsSpeed(tier, model) {
  if (!accelerated(tier)) return isSpeed(tier)
  return Array.isArray(model?.serviceTiers) && model.serviceTiers.includes(tier)
}

// Project overrides apply only when the role actually runs inside the project.
// A null override means Codex could not resolve the project model reliably.
export function defaultSpeedModel(catalog, access) {
  const id = access === 'isolated' ? undefined : catalog?.projectDefaultModel
  const matches = catalog?.models?.filter(m => id === undefined ? m.isDefault : m.id === id)
  if (matches?.length === 1 && matches[0].enabled !== false && matches[0].disabled !== true) return matches[0]
}

export function speedLabel(tier, model) {
  switch (tier) {
    case 'default': return '标准速度'
    case 'priority': return model?.fastMultiplier ? model.fastMultiplier + ' 倍速 · Fast' : 'Fast'
    case 'ultrafast': return 'Ultrafast'
    default: return '跟随 Codex 默认'
  }
}
