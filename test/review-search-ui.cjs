// Built renderer, simulated Gerrit responses, real X11 pointer and keyboard input.
// Run with a 1280x960 Xvfb display. Set SEARCH_RECORDINGS=1 for paired videos.
const { app, BrowserWindow, nativeTheme } = require('electron')
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'review-search-')))
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const evidence = path.resolve(__dirname, '../docs/evidence/review-search')
fs.mkdirSync(evidence, { recursive: true })
const recording = process.env.SEARCH_RECORDINGS === '1'
const xd = (...args) => execFileSync('xdotool', args.map(String)).toString()
let recorder
const timeout = setTimeout(() => { recorder?.kill('SIGINT'); app.exit(2) }, 180000)
app.whenReady().then(async () => {
  for (const theme of ['light', 'dark']) {
    console.log('Checking', theme)
    nativeTheme.themeSource = theme
    const win = new BrowserWindow({ x: 0, y: 0, width: 1280, height: 960, frame: false, useContentSize: true,
      webPreferences: { contextIsolation: true, sandbox: false, preload: path.join(__dirname, 'fixtures/review-search-preload.cjs') } })
    const errors = []
    win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message) })
    const run = script => win.webContents.executeJavaScript(script)
    async function until(script) {
      for (let i = 0; i < 100; i++) { if (await run(script)) return; await delay(50) }
      fs.writeFileSync(path.join(evidence, `failure-${theme}.png`), (await win.webContents.capturePage()).toPNG())
      console.error(await run(`({value:document.querySelector('input[type="search"]')?.value,focus:document.activeElement?.outerHTML})`))
      throw new Error('Timed out: ' + script)
    }
    async function caption(text) {
      await run(`(() => { let e=document.getElementById('evidence-caption'); if (!e) { e=document.createElement('div'); e.id='evidence-caption'; e.style.cssText='position:fixed;bottom:0;left:0;right:0;padding:16px;background:var(--bg);color:var(--fg);border-top:1px solid var(--border);font:16px system-ui;z-index:2000;pointer-events:none';document.body.append(e) } e.textContent=${JSON.stringify(text)} })()`)
    }
    async function click(selector) {
      const p = await run(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()`)
      const current = xd('getmouselocation', '--shell')
      const x = Number(/X=(\d+)/.exec(current)[1]), y = Number(/Y=(\d+)/.exec(current)[1])
      for (let i = 1; i <= 20; i++) {
        xd('mousemove', Math.round(x+(p.x-x)*i/20), Math.round(y+(p.y-y)*i/20))
        if (recording) await delay(30)
      }
      await delay(recording ? 2000 : 50)
      xd('click', 1)
      await delay(100)
    }
    async function search(value, expected) {
      await click('input[type="search"]')
      xd('key', '--clearmodifiers', 'ctrl+a')
      await delay(150)
      xd('type', '--clearmodifiers', '--delay', recording ? 65 : 30, value)
      await until(`document.querySelector('input[type="search"]').value === ${JSON.stringify(value)}`)
      await until(`JSON.stringify(Array.from(document.querySelectorAll('[data-change-number]')).map(e=>Number(e.dataset.changeNumber)).sort((a,b)=>a-b)) === ${JSON.stringify(JSON.stringify(expected))}`)
      if (recording) await delay(2000)
    }
    await win.loadFile(path.join(__dirname, '../out/renderer/index.html'), { hash: 'tab=mine' })
    await until(`document.querySelectorAll('[data-change-number]').length === 3 && document.documentElement.dataset.theme === '${theme}'`)
    win.focus(); win.webContents.focus()
    xd('mousemove', 30, 150)
    await caption('Linux Electron. Simulated Gerrit data. Open View to search reviews by ID.')
    let finished
    if (recording) {
      recorder = spawn('ffmpeg', ['-y', '-f', 'x11grab', '-draw_mouse', '1', '-framerate', '25', '-video_size', '1280x960', '-i', process.env.DISPLAY,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(evidence, `review-search-${theme}.mp4`)], { stdio: ['pipe', 'ignore', 'pipe'] })
      recorder.stderr.on('data', () => {})
      finished = new Promise((resolve, reject) => { recorder.on('error', reject); recorder.on('exit', code => code === 0 ? resolve() : reject(new Error('FFmpeg exit ' + code))) })
      await delay(1200)
    }
    await click('.view .split-main')
    await until(`Boolean(document.querySelector('input[type="search"]'))`)
    assert.equal(await run(`document.querySelector('input[type="search"]').getAttribute('aria-label')`), 'Search titles, Gerrit IDs or Change-Ids')
    await caption('Enter Gerrit number 12345. Ctrl+A replaces the previous search.')
    await search('12345', [12345, 12346]) // Family context stays visible; #123450 must be excluded.
    assert.match(await run(`document.querySelector('.filter-summary').textContent`), /1 of 2/)
    await caption('A number copied with # also finds the review. Ctrl+A replaces the search.')
    await search('#12345', [12345, 12346])
    await caption('A full Change-Id finds both branches. Ctrl+A replaces the search.')
    await search('Iabcdef0123456789abcdef0123456789abcdef0123', [12345, 12346])
    assert.match(await run(`document.querySelector('.filter-summary').textContent`), /1 of 2/)
    await caption('A short Change-Id prefix also finds both branches, regardless of case.')
    await search('iAbCdEf0', [12345, 12346])
    fs.writeFileSync(path.join(evidence, `review-search-${theme}.png`), (await win.webContents.capturePage()).toPNG())
    if (recording) { recorder.stdin.write('q'); await finished; recorder = null }
    await search('demo~main~Iabcdef0123456789abcdef0123456789abcdef0123', [12345, 12346])
    assert.match(await run(`document.querySelector('.filter-summary').textContent`), /1 of 2/)
    await search('unknown-change', [])
    assert.ok(await run(`document.body.textContent.includes('No change on this tab matches the filter')`))
    assert.deepEqual(errors, [])
    console.log(`${theme}: number, #number, full/prefix Change-Id, compound ID and no match passed`)
    win.destroy()
  }
  clearTimeout(timeout)
  app.quit()
}).catch(error => { recorder?.kill('SIGINT'); console.error(error); app.exit(1) })
