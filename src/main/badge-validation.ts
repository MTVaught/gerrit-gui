import type { ActionCategory, ActionCounts, ActionMenu, ActionMenuFamily, ActionMenuMember, BadgePayload, TrayStrip } from '../shared/types.ts'
import { normalizeTrayCategories } from '../shared/model.ts'
import { validateReviewLink } from './review-windows.ts'

const CATEGORIES: readonly ActionCategory[] = ['review', 'fix', 'ready', 'merge']
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/
const MAX_DATA_URL_LENGTH = 256 * 1024
const MAX_STRIP_DIMENSION = 512
const MAX_FAMILIES = 1000
const MAX_MEMBERS = 200
const MAX_TEXT = 500

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
}

function validPngDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_DATA_URL_LENGTH && PNG_DATA_URL.test(value)
}

function validateStrip(value: unknown): TrayStrip | null {
  if (!isPlainObject(value)) return null
  if (!validPngDataUrl(value.dataUrl)) return null
  if (typeof value.width !== 'number' || !Number.isSafeInteger(value.width) || value.width < 1 || value.width > MAX_STRIP_DIMENSION) return null
  if (typeof value.height !== 'number' || !Number.isSafeInteger(value.height) || value.height < 1 || value.height > MAX_STRIP_DIMENSION) return null
  return { dataUrl: value.dataUrl, width: value.width, height: value.height }
}

function validateMember(value: unknown): ActionMenuMember | null {
  if (!isPlainObject(value)) return null
  if (typeof value.number !== 'number' || !Number.isSafeInteger(value.number) || value.number < 1) return null
  if (typeof value.branch !== 'string') return null
  if (typeof value.actionable !== 'boolean') return null
  if (typeof value.note !== 'string') return null
  if (!isPlainObject(value.link)) return null
  const rawLink = value.link
  if (typeof rawLink.id !== 'number' || !Number.isSafeInteger(rawLink.id) || rawLink.id < 1) return null
  if (typeof rawLink.project !== 'string' || !rawLink.project.trim()) return null
  const normalizePatchSet = (ps: unknown): number | undefined | null => {
    if (ps === undefined || ps === 0) return undefined
    if (typeof ps === 'number' && Number.isSafeInteger(ps) && ps >= 1) return ps
    return null
  }
  const patchSet = normalizePatchSet(rawLink.patchSet)
  const basePatchSet = normalizePatchSet(rawLink.basePatchSet)
  if (patchSet === null || basePatchSet === null) return null
  const link: ActionMenuMember['link'] = {
    id: rawLink.id,
    project: rawLink.project.slice(0, MAX_TEXT),
    ...(patchSet !== undefined ? { patchSet } : {}),
    ...(basePatchSet !== undefined ? { basePatchSet } : {}),
  }
  try {
    validateReviewLink(link)
  } catch {
    return null
  }
  return {
    number: value.number,
    branch: value.branch.slice(0, MAX_TEXT),
    link,
    actionable: value.actionable,
    note: value.note.slice(0, MAX_TEXT),
  }
}

function validateFamily(value: unknown): ActionMenuFamily | null {
  if (!isPlainObject(value)) return null
  if (typeof value.subject !== 'string') return null
  if (typeof value.owner !== 'string') return null
  if (value.sequence !== undefined && typeof value.sequence !== 'boolean') return null
  if (!Array.isArray(value.members) || value.members.length === 0 || value.members.length > MAX_MEMBERS) return null
  const members: ActionMenuMember[] = []
  for (const item of value.members) {
    const member = validateMember(item)
    if (!member) return null
    members.push(member)
  }
  return {
    subject: value.subject.slice(0, MAX_TEXT),
    owner: value.owner.slice(0, MAX_TEXT),
    ...(value.sequence !== undefined ? { sequence: value.sequence } : {}),
    members,
  }
}

/** Validates and normalizes an untrusted renderer BadgePayload before mutating tray state. */
export function validateBadgePayload(input: unknown): BadgePayload | null {
  if (!isPlainObject(input)) return null
  if (!isPlainObject(input.counts) || !isPlainObject(input.menu)) return null
  const counts = {} as ActionCounts
  const menu = {} as ActionMenu
  for (const category of CATEGORIES) {
    const count = input.counts[category]
    if (!validCount(count)) return null
    counts[category] = count
    const rawFamilies = input.menu[category]
    if (!Array.isArray(rawFamilies) || rawFamilies.length > MAX_FAMILIES) return null
    const families: ActionMenuFamily[] = []
    for (const item of rawFamilies) {
      const family = validateFamily(item)
      if (!family) return null
      families.push(family)
    }
    menu[category] = families
  }
  if (input.style !== 'color' && input.style !== 'glyph') return null
  if (typeof input.showZeroCounts !== 'boolean' || typeof input.showAppBadge !== 'boolean' || typeof input.showTrayCounts !== 'boolean') return null
  if (!validPngDataUrl(input.iconDataUrl)) return null
  let strip: BadgePayload['strip'] = null
  if (input.strip !== null) {
    if (!isPlainObject(input.strip)) return null
    const light = validateStrip(input.strip.light)
    const dark = validateStrip(input.strip.dark)
    if (!light || !dark) return null
    strip = { light, dark }
  }
  let trayCategories: ActionCategory[] | undefined
  if (input.trayCategories !== undefined) {
    if (!Array.isArray(input.trayCategories) || input.trayCategories.length > 20 || input.trayCategories.some(v => typeof v !== 'string')) {
      return null
    }
    trayCategories = normalizeTrayCategories(input.trayCategories)
  }
  if (input.connection !== undefined && (typeof input.connection !== 'number' || !Number.isSafeInteger(input.connection) || input.connection < 0)) {
    return null
  }
  return {
    counts,
    menu,
    style: input.style,
    showZeroCounts: input.showZeroCounts,
    ...(trayCategories !== undefined ? { trayCategories } : {}),
    showAppBadge: input.showAppBadge,
    showTrayCounts: input.showTrayCounts,
    iconDataUrl: input.iconDataUrl,
    strip,
    ...(input.connection !== undefined ? { connection: input.connection } : {}),
  }
}
