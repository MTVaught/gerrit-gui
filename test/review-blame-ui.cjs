// Build first. On Linux with xdotool and Electron's sandbox available, run:
// xvfb-run -a -s '-screen 0 1440x900x24' pnpm exec electron test/review-blame-ui.cjs
// Set BLAME_THEME=dark for dark mode and BLAME_VIDEO_DIR to record with FFmpeg.
const { app, BrowserWindow, nativeTheme } = require('electron')
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const theme = process.env.BLAME_THEME ?? 'light'
const videoDir = process.env.BLAME_VIDEO_DIR
const imageText = '![Build diagram](https://images.example.test/diagram.png)'
const message = `Bound telemetry batches\n\n${imageText}\nKeep the queue limit.`
process.env.REVIEW_BLAME_MESSAGE = message
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gerrit-blame-ui-'))
app.setPath('userData', profile)
app.disableHardwareAcceleration()
nativeTheme.themeSource = theme

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const input = (...args) => execFileSync('xdotool', args.map(String), { encoding: 'utf8' })
const timeout = setTimeout(() => { console.error('Blame hover test timed out'); void finish(2) }, 60000)
let recorder

async function finish(code) {
  clearTimeout(timeout)
  if (recorder && recorder.exitCode === null) {
    const closed = new Promise(resolve => recorder.once('close', resolve))
    recorder.stdin.end('q')
    if (await closed !== 0) code = 1
  }
  BrowserWindow.getAllWindows().forEach(win => win.destroy())
  fs.rmSync(profile, { force: true, recursive: true })
  app.exit(code)
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ x: 0, y: 0, width: 1440, height: 900, frame: false,
    webPreferences: { sandbox: true, preload: path.join(__dirname, 'fixtures/local-review-preload.cjs') },
  })
  const externalRequests = []
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (request, respond) => {
    externalRequests.push(request.url)
    respond({ cancel: true })
  })

  const run = script => win.webContents.executeJavaScript(script)
  async function until(script, label) {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await run(script)) return
      await delay(100)
    }
    throw new Error(`Timed out waiting for ${label}`)
  }

  async function pointAt(element, { click = false, pace = true } = {}) {
    const rect = await run(`(${element}).getBoundingClientRect().toJSON()`)
    assert.ok(rect.width && rect.height, 'input target is visible')
    const bounds = win.getContentBounds()
    const x = Math.round(bounds.x + rect.x + rect.width / 2)
    const y = Math.round(bounds.y + rect.y + rect.height / 2)
    if (videoDir && pace) {
      const start = input('getmouselocation', '--shell')
      const sx = Number(start.match(/^X=(\d+)/m)[1])
      const sy = Number(start.match(/^Y=(\d+)/m)[1])
      for (let step = 1; step <= 15; step++) {
        input('mousemove', Math.round(sx + (x - sx) * step / 15), Math.round(sy + (y - sy) * step / 15))
        await delay(45)
      }
      if (click) await delay(2000)
    } else {
      input('mousemove', x, y)
    }
    if (click) input('click', 1)
  }

  async function caption(text) {
    if (!videoDir) return
    await run(`(() => {
      let caption = document.getElementById('capture-caption');
      if (!caption) {
        caption = document.createElement('div');
        caption.id = 'capture-caption';
        caption.style.cssText = 'position:fixed;bottom:12px;left:295px;right:12px;z-index:99999;background:#182330;color:white;padding:12px 18px;font:18px sans-serif;border:1px solid #8da0b5;pointer-events:none';
      }
      const dialog = document.querySelector('.review-send-dialog[open]') ?? document.querySelector('.local-review');
      dialog.append(caption);
      caption.textContent = ${JSON.stringify(text)};
    })()`)
    await delay(700)
  }

  await win.loadFile(path.join(__dirname, '../out/renderer/index.html'))
  await until(`Boolean(document.querySelector('.review-main'))`, 'review button')
  await pointAt(`document.querySelector('.review-main')`, { click: true, pace: false })
  await until(`document.querySelector('.review-editor')?.dataset.reviewReady === 'true'`, 'diff')
  await until(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`, 'theme')
  if (videoDir) {
    fs.mkdirSync(videoDir, { recursive: true })
    recorder = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '1', '-framerate', '25',
      '-video_size', '1440x900', '-i', process.env.DISPLAY, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(videoDir, `blame-hover-${theme}.mp4`),
    ], { stdio: ['pipe', 'ignore', 'inherit'] })
  }

  await caption('Open More and select Blame in this simulated Gerrit review.')
  await pointAt(`document.querySelector('[aria-label="More review actions"]')`, { click: true })
  await until(`Boolean(document.querySelector('.review-menu[open]'))`, 'review menu')
  await pointAt(`[...document.querySelectorAll('.local-review button')].find(button => button.textContent === 'Blame')`, { click: true })
  await until(`document.querySelector('.review-outline button')?.textContent.includes('Sam Chen')`, 'blame details')
  await caption('Select the commit to return to its lines in the diff.')
  await pointAt(`document.querySelector('.review-outline button')`, { click: true })
  const revision = '.modified-in-monaco-diff-editor'
  const gutter = `document.querySelector('${revision} .review-blame-gutter')`
  await until(`!document.querySelector('.review-send-dialog') && Boolean(${gutter})`, 'blame gutter')
  assert.equal(await run(`${gutter}.title`), `Sam Chen · abc12345\n${message}`)
  await caption('Hover over the revision to read the commit message.')
  await pointAt(`document.querySelector('${revision} .view-line span span')`)
  const hover = `document.querySelector('.monaco-hover .markdown-hover .hover-contents')`
  await until(`${hover}?.textContent.includes('Bound telemetry batches')`, 'Monaco blame hover')
  await delay(750)
  assert.deepEqual(externalRequests, [], 'opening blame makes no external requests')
  assert.equal(await run(`Boolean(${hover}.querySelector('img, a'))`), false, 'the hover contains literal text')
  assert.match(await run(`${hover}.innerText`), /Sam Chen · abc12345/)
  assert.ok((await run(`${hover}.innerText`)).includes(`${imageText}\nKeep the queue limit.`), 'commit text and line break are visible')
  await caption('The image syntax stays visible as text. The test observed 0 external requests.')
  if (videoDir) await delay(3500)
  console.log(`Blame hover (${theme}): commit text visible, 0 external requests`)
  await finish(0)
}).catch(async error => {
  console.error(error)
  await finish(1)
})
