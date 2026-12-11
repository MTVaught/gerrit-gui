import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateBadgePayload } from './badge-validation.ts'

const PNG = 'data:image/png;base64,iVBORw0KGgo='

function validPayload() {
  return {
    counts: { review: 1, fix: 0, ready: 2, merge: 0 },
    menu: {
      review: [{
        subject: 'Fix race',
        owner: 'Alice',
        members: [{ number: 42, branch: 'main', link: { id: 42, project: 'demo', patchSet: 3 }, actionable: true, note: '' }],
      }],
      fix: [],
      ready: [],
      merge: [],
    },
    style: 'color' as const,
    showZeroCounts: false,
    showAppBadge: true,
    showTrayCounts: true,
    iconDataUrl: PNG,
    strip: { light: { dataUrl: PNG, width: 48, height: 22 }, dark: { dataUrl: PNG, width: 48, height: 22 } },
    connection: 2,
  }
}

test('validateBadgePayload accepts well-formed payloads and rejects malformed/oversized inputs', () => {
  const ok = validateBadgePayload(validPayload())
  assert.ok(ok)
  assert.equal(ok.connection, 2)
  assert.equal(ok.counts.review, 1)

  for (const bad of [
    null,
    undefined,
    [],
    { ...validPayload(), counts: null },
    { ...validPayload(), counts: { review: -1, fix: 0, ready: 0, merge: 0 } },
    { ...validPayload(), counts: { review: 1.5, fix: 0, ready: 0, merge: 0 } },
    { ...validPayload(), style: 'emoji' },
    { ...validPayload(), iconDataUrl: 'javascript:alert(1)' },
    { ...validPayload(), iconDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
    { ...validPayload(), strip: { light: { dataUrl: PNG, width: 999999, height: 22 }, dark: { dataUrl: PNG, width: 48, height: 22 } } },
    { ...validPayload(), strip: { light: { dataUrl: PNG, width: 0, height: 22 }, dark: { dataUrl: PNG, width: 48, height: 22 } } },
    { ...validPayload(), menu: { review: [{ subject: 'x', owner: 'y', members: [] }], fix: [], ready: [], merge: [] } },
    { ...validPayload(), menu: { review: [{ subject: 'x', owner: 'y', members: [{ number: 1, branch: 'main', link: { id: 0, project: 'demo' }, actionable: true, note: '' }] }], fix: [], ready: [], merge: [] } },
    { ...validPayload(), connection: -1 },
  ]) {
    assert.equal(validateBadgePayload(bad), null, JSON.stringify(bad))
  }

  // Revisionless sibling (patchSet: 0) and long Gerrit subjects are normalized rather than dropping the badge.
  const normalized = validateBadgePayload({
    ...validPayload(),
    menu: {
      review: [{
        subject: 'S'.repeat(800),
        owner: 'Alice',
        members: [{ number: 42, branch: 'main', link: { id: 42, project: 'demo', patchSet: 0, basePatchSet: 0 }, actionable: false, note: 'no revision' }],
      }],
      fix: [],
      ready: [],
      merge: [],
    },
  })
  assert.ok(normalized)
  assert.equal(normalized.menu.review[0]!.subject.length, 500)
  assert.deepEqual(normalized.menu.review[0]!.members[0]!.link, { id: 42, project: 'demo' })
})
