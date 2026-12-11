// Isolated Linux desktop, production Electron app/preload, simulated high-latency Gerrit (1,200ms writes), real X11 input.
// Run once per theme under a 1920x1080 Xvfb display and a separate D-Bus session.
const { app, BrowserWindow, nativeTheme } = require('electron')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { startResponsivenessServer } = require('./fixtures/dashboard-responsiveness-server.cjs')

const theme = process.env.RESPONSIVENESS_THEME || 'light'
assert.ok(theme === 'light' || theme === 'dark', `Invalid RESPONSIVENESS_THEME: ${theme}`)
const output = path.resolve(__dirname, '../docs/screenshots/dashboard-responsiveness')
fs.mkdirSync(output, { recursive: true })
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `dashboard-responsiveness-${theme}-`))
app.setPath('userData', scratch)
app.disableHardwareAcceleration()
nativeTheme.themeSource = theme
process.env.GERRIT_GUI_USER_DATA = scratch
process.env.GERRIT_GUI_ALLOW_LOCAL_TEST_HTTP = '1'
process.env.GERRIT_GUI_TAB = 'mine'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const input = (...args) => promisify(execFile)('xdotool', args.map(String)).then(result => result.stdout)
const run = (win, script) => win.webContents.executeJavaScript(script)

async function until(check, label, maxSteps = 250, intervalMs = 50) {
  for (let i = 0; i < maxSteps; i++) {
    if (await check()) return
    await delay(intervalMs)
  }
  throw new Error('Timed out: ' + label)
}

async function focus(win) {
  const id = win.getNativeWindowHandle().readUInt32LE()
  await input('windowactivate', '--sync', id)
  await delay(200)
}

async function move(x, y, hoverMs = 1900) {
  const current = await input('getmouselocation', '--shell')
  const sx = Number(current.match(/^X=(\d+)/m)[1])
  const sy = Number(current.match(/^Y=(\d+)/m)[1])
  for (let step = 1; step <= 14; step++) {
    await input('mousemove', Math.round(sx + (x - sx) * step / 14), Math.round(sy + (y - sy) * step / 14))
    await delay(35)
  }
  if (hoverMs > 0) await delay(hoverMs)
}

async function click(win, expression, hoverMs = 1900) {
  await focus(win)
  const rect = await run(win, `(${expression})?.getBoundingClientRect().toJSON()`)
  assert.ok(rect?.width && rect?.height, 'visible target: ' + expression)
  const content = win.getContentBounds()
  await move(content.x + Math.round(rect.x + rect.width / 2), content.y + Math.round(rect.y + rect.height / 2), hoverMs)
  const clickedAt = Date.now()
  await input('click', 1)
  return clickedAt
}

let fixture, caption, recorder, openbox
const timeout = setTimeout(() => { recorder?.stdin.write('q'); openbox?.kill(); app.exit(2) }, 300000)

async function say(text, holdMs = 900) {
  console.log(`${theme}: ${text}`)
  await run(caption, `document.querySelector('p').textContent=${JSON.stringify(text)}`)
  if (holdMs > 0) await delay(holdMs)
}

;(async () => {
  openbox = spawn('openbox', [], { stdio: ['ignore', 'ignore', fs.openSync(path.join(scratch, 'openbox.log'), 'w')] })
  await delay(600)
  fixture = await startResponsivenessServer({ writeDelayMs: 1200, detailDelayMs: 350 })
  fs.writeFileSync(path.join(scratch, 'settings.json'), JSON.stringify({
    serverUrl: fixture.url,
    username: 'alice',
    password: 'simulated-only',
    theme,
    diffTheme: 'application',
    projects: ['platform'],
    teams: [{ name: 'Core', members: ['alice', 'bob', 'carol', 'dave'], watched: true }],
    primaryTeam: 'Core',
    mergers: [{ project: '*', people: ['dave'] }],
    showAppBadge: false,
    showTrayCounts: false,
  }))

  await app.whenReady()
  caption = new BrowserWindow({
    title: 'Evidence caption',
    x: 0, y: 980, width: 1920, height: 100,
    frame: false, focusable: false, alwaysOnTop: true, skipTaskbar: true,
    webPreferences: { sandbox: true },
  })
  await caption.loadURL('data:text/html,' + encodeURIComponent(
    '<body style="margin:0;background:#132135;color:#fff;font:23px/1.4 sans-serif;padding:18px 28px"><p style="margin:0"></p></body>',
  ))

  app.on('browser-window-created', (_event, win) => {
    if (win === caption) return
    win.once('ready-to-show', () => win.setBounds({ x: 110, y: 48, width: 1700, height: 900 }))
  })

  require('../out/main/index.js')
  await until(() => BrowserWindow.getAllWindows().some(w => w !== caption), 'board window created')
  const board = BrowserWindow.getAllWindows().find(w => w !== caption)
  const consoleErrors = []
  board.webContents.on('console-message', details => { if (details.level === 'error') consoleErrors.push(details.message) })

  await until(() => run(board, `document.querySelectorAll('[data-change-number]').length === 3`), 'all 3 changes rendered')
  // Wait for team member names (Bob Lin, Carol Diaz, Dave Kim) to finish initial lookup.
  await until(() => fixture.state.requests.some(r => r.path === '/a/accounts/'), 'team names resolved')
  await delay(300)
  await focus(board)

  const video = path.join(output, `dashboard-responsiveness-${theme}.mp4`)
  recorder = spawn('ffmpeg', [
    '-y', '-f', 'x11grab', '-draw_mouse', '1', '-framerate', '25', '-video_size', '1920x1080',
    '-i', process.env.DISPLAY, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', video,
  ], { stdio: ['pipe', 'ignore', fs.openSync(path.join(scratch, 'ffmpeg.log'), 'w')] })
  const recorded = new Promise((resolve, reject) => {
    recorder.on('error', reject)
    recorder.on('exit', code => code === 0 ? resolve() : reject(new Error('ffmpeg exited ' + code)))
  })

  await say(`Linux Electron (${theme} mode) · Simulated Gerrit with 1,200 ms write latency. Change #4101 has no primary reviewers yet.`, 1400)

  // 1. Open "+" on #4101, pick Bob Lin and Carol Diaz, click "Add 2 as primary".
  await say('Add two primary reviewers (Bob Lin and Carol Diaz) to #4101 — UI updates immediately while Gerrit syncs.', 400)
  await click(board, `document.querySelector('[data-change-number="4101"] .chip.add')`)
  await until(() => run(board, `Boolean(document.querySelector('.picker[aria-label="Add reviewers"]'))`), 'reviewer picker opened')
  await click(board, `Array.from(document.querySelectorAll('.picker label.opt')).find(el => el.textContent.includes('Bob Lin')).querySelector('input')`, 1000)
  await click(board, `Array.from(document.querySelectorAll('.picker label.opt')).find(el => el.textContent.includes('Carol Diaz')).querySelector('input')`, 1000)

  const addClickedAt = await click(board, `Array.from(document.querySelectorAll('.picker button')).find(b => b.textContent.includes('Add 2 as primary'))`)
  await until(() => run(board, `(() => {
    const row = document.querySelector('[data-change-number="4101"]')
    const text = row?.querySelector('.c-reviewers')?.textContent ?? ''
    const reqBtn = Array.from(row?.querySelectorAll('.c-actions button') ?? []).find(b => b.textContent.includes('Request'))
    return text.includes('Bob Lin') && text.includes('Carol Diaz') && reqBtn && !reqBtn.disabled
  })()`), 'primary reviewers visible and Request enabled', 100, 10)
  const addLatencyMs = Date.now() - addClickedAt
  console.log(`${theme}: addPrimaryReviewers UI latency = ${addLatencyMs}ms (inFlightWrites=${fixture.state.inFlightWrites})`)
  assert.ok(addLatencyMs < 400, `expected immediate optimistic update (<400ms), got ${addLatencyMs}ms`)
  assert.ok(fixture.state.inFlightWrites >= 1, 'Gerrit write must still be in flight when UI already updated')

  // 2. Immediately click Request (PS 2) on #4101 without waiting for Gerrit!
  await say(`Both chips appeared in ${addLatencyMs} ms (server write still in flight). Request review immediately on #4101.`, 200)
  const reqClickedAt = await click(board, `Array.from(document.querySelectorAll('[data-change-number="4101"] .c-actions button')).find(b => b.textContent.includes('Request (PS 2)'))`, 1600)
  await until(() => run(board, `document.querySelector('[data-change-number="4101"]')?.closest('section')?.querySelector('h3')?.textContent?.includes('Pass Around')`), '#4101 moved to Pass Around', 100, 10)
  const reqLatencyMs = Date.now() - reqClickedAt
  console.log(`${theme}: requestReview UI latency = ${reqLatencyMs}ms`)
  assert.ok(reqLatencyMs < 400, `expected immediate requestReview update (<400ms), got ${reqLatencyMs}ms`)

  // 3. Toggle Priority on #4102 — immediate promotion!
  await say(`#4101 moved to Pass Around in ${reqLatencyMs} ms. Now mark #4102 as Priority.`, 400)
  const prioClickedAt = await click(board, `document.querySelector('[aria-label="Mark #4102 as priority"]')`)
  await until(() => run(board, `document.querySelector('[data-change-number="4102"]')?.closest('section')?.querySelector('h3')?.textContent?.includes('Priority')`), '#4102 promoted to Priority', 100, 10)
  const prioLatencyMs = Date.now() - prioClickedAt
  console.log(`${theme}: priority toggle UI latency = ${prioLatencyMs}ms`)
  assert.ok(prioLatencyMs < 400, `expected immediate priority toggle (<400ms), got ${prioLatencyMs}ms`)

  // Capture screenshot showing instant optimistic results (Priority + Pass Around + 2 reviewers)
  await delay(500)
  fs.writeFileSync(path.join(output, `dashboard-optimistic-${theme}.png`), (await board.webContents.capturePage()).toPNG())

  // 4. Trigger a simulated 403 write failure on #4103 ("Mark active") to prove clean rollback + error banner.
  await say(`#4102 promoted in ${prioLatencyMs} ms. Trigger a simulated 403 on #4103 "Mark active" to verify rollback.`, 600)
  await click(board, `Array.from(document.querySelectorAll('[data-change-number="4103"] .c-wip button')).find(b => b.textContent.includes('Mark active'))`)
  await until(() => run(board, `Boolean(document.querySelector('[role="menuitem"]'))`), 'flags menu opened')
  const wipClickedAt = await click(board, `Array.from(document.querySelectorAll('[role="menuitem"]')).find(b => b.textContent.includes('Mark active'))`, 1200)
  await until(() => run(board, `document.querySelector('[data-change-number="4103"] .c-ci')?.textContent?.trim() === 'Active'`), '#4103 optimistically switched to Active', 100, 10)
  const wipLatencyMs = Date.now() - wipClickedAt
  console.log(`${theme}: setWip optimistic UI latency = ${wipLatencyMs}ms`)
  assert.ok(wipLatencyMs < 400, `expected immediate optimistic setWip (<400ms), got ${wipLatencyMs}ms`)

  await say('Optimistic switch to Active happened immediately; waiting for simulated 403 failure to roll back.', 300)
  await until(() => run(board, `document.querySelector('[data-change-number="4103"] .c-ci')?.textContent?.trim() === 'WIP' && document.querySelector('.banner.error')?.textContent?.includes('403')`), '#4103 rolled back to WIP with error banner', 200, 50)
  await delay(1400)
  fs.writeFileSync(path.join(output, `dashboard-rollback-${theme}.png`), (await board.webContents.capturePage()).toPNG())

  // Wait for all background writes to finish and verify exact backend efficiency!
  await until(() => fixture.state.inFlightWrites === 0, 'all background writes settled', 200, 50)
  await until(() => run(board, `!document.querySelector('[aria-label="Refresh"]').classList.contains('spinning')`), 'board sync finished', 200, 50)
  await say('All background writes settled cleanly. Verified zero redundant account/self lookups and batched hashtags.', 1800)

  // Verify backend efficiency assertions!
  const selfCalls = fixture.state.requests.filter(r => r.path === '/a/accounts/self')
  const accountDetailCalls = fixture.state.requests.filter(r => r.path.startsWith('/a/accounts/') && r.path.endsWith('/detail'))
  const hashtag4101Calls = fixture.state.requests.filter(r => r.method === 'POST' && r.path === '/a/changes/4101/hashtags')
  const detail4101Calls = fixture.state.requests.filter(r => r.method === 'GET' && r.path === '/a/changes/4101/detail')

  console.log(`${theme} stats:`, {
    addLatencyMs, reqLatencyMs, prioLatencyMs, wipLatencyMs,
    selfCalls: selfCalls.length,
    accountDetailCalls: accountDetailCalls.length,
    hashtag4101Calls: hashtag4101Calls.length,
    detail4101Calls: detail4101Calls.length,
  })

  assert.equal(selfCalls.length, 1, 'GET /accounts/self is cached after startup')
  assert.equal(accountDetailCalls.length, 0, 'cached team accounts avoid GET /accounts/{key}/detail')
  assert.equal(hashtag4101Calls.length, 1, 'both primary reviewer hashtags written in one POST')
  assert.deepEqual(hashtag4101Calls[0].body.add, ['reviewer:bob', 'reviewer:carol'])
  assert.equal(detail4101Calls.length, 1, 'rapid addPrimaryReviewers + requestReview share one final detail read with no self-echo duplicate')

  // Verify final Gerrit server state matches dashboard state 100%.
  const c4101 = fixture.state.changes.get(4101)
  assert.deepEqual(c4101.hashtags.slice().sort(), ['reviewer:bob', 'reviewer:carol'])
  assert.deepEqual(c4101.reviewers.REVIEWER.map(r => r.username).sort(), ['bob', 'carol'])
  assert.equal(c4101.custom_keyed_values['review-requested-ps'], '2')
  assert.ok(fixture.state.changes.get(4102).hashtags.includes('priority'))
  assert.equal(fixture.state.changes.get(4103).work_in_progress, true)
  assert.deepEqual(consoleErrors, [])

  recorder.stdin.write('q')
  await recorded
  openbox.kill()
  await fixture.close()
  fs.rmSync(scratch, { recursive: true, force: true })
  clearTimeout(timeout)
  app.exit(0)
})().catch(async error => {
  console.error(error)
  try { recorder?.stdin.write('q') } catch {}
  try { openbox?.kill() } catch {}
  try { await fixture?.close() } catch {}
  try { fs.rmSync(scratch, { recursive: true, force: true }) } catch {}
  clearTimeout(timeout)
  app.exit(1)
})
