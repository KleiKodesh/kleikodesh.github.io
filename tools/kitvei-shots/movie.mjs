#!/usr/bin/env node
/**
 * A walk through Kitvei Hakodesh, recorded as a movie for kitvei-hakodesh.html.
 *
 * Runs in the app's Vite dev server (real .NET service, real Otzaria library), driven by Playwright,
 * like shoot.mjs. A visible mouse moves and clicks, words are typed key by key, and every frame is
 * taken from the page as it is drawn (Chrome's screencast), then made into an mp4 with ffmpeg.
 *
 *   node movie.mjs --url http://localhost:5173 --out <folder> [--sets he-light,en-dark]
 *     --docx-folder <folder> --pdf <file> --pdf-page 8 --pdf-word <word>
 *
 * Writes <out>/<lang>-<mode>.mp4, <lang>-<mode>.jpg (the first frame, the poster) and
 * <lang>-<mode>.json: the chapters, [{ shot, t }] - shot names as in kitvei-hakodesh.html's #slides,
 * t in seconds from the start.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const url = opt('--url', 'http://localhost:5173')
const out = path.resolve(opt('--out', 'movie'))
const sets = opt('--sets', 'he-light,he-dark,en-light,en-dark').split(',')
const pdfFile = opt('--pdf', '')
const pdfPage = opt('--pdf-page', '1')
const pdfWord = opt('--pdf-word', 'תשובה')
const ffmpeg = opt('--ffmpeg', 'ffmpeg')
// Chrome's screencast sends frames at the page's own size, whatever the device scale: so the
// window is 1920 x 1200 and the app's own zoom (Settings: zoom) makes its interface as large as on
// a laptop - the layout of a 1024 x 640 window, filmed sharp. The film itself is 1440 x 900: the
// camera (render below) moves over the recording and zooms in up to 1.33 x with no loss.
const VIEW = { width: 1920, height: 1200 }
const SCALE = 1
const APP_ZOOM = 1.875
const OUT = { width: 1440, height: 900 }
const FPS = 30
const STILL_MAX = 1.6   // seconds: between two things the hand does, the film waits no longer than this

fs.mkdirSync(out, { recursive: true })
const logFile = path.join(out, 'log.txt')
const log = (m) => { const l = `[${new Date().toISOString().slice(11, 19)}] ${m}`; console.log(l); fs.appendFileSync(logFile, l + '\n') }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(what, fn, timeoutMs = 60_000, stepMs = 300) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last } catch (e) { last = e }
    await sleep(stepMs)
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? ': ' + last.message : ''}`)
}

function L(lang, file, key) {
  try {
    let v = JSON.parse(fs.readFileSync(path.join('src', 'i18n', 'locales', lang, `${file}.json`), 'utf8'))
    for (const k of key.split('.')) v = v?.[k]
    return typeof v === 'string' ? v : key
  } catch { return key }
}
function widgetTitle(lang, id) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join('src', 'i18n', 'locales', lang, 'layout.json'), 'utf8'))
    return d.widgets?.[id]?.label ?? d.nav?.[id]?.label ?? id
  } catch { return id }
}

/**
 * Put into every page before its own scripts:
 * - No Name of Hashem in any frame: every text node and input is covered the moment it changes
 *   (a MutationObserver runs before the next paint), letter for letter as the app covers them.
 * - HebrewBooks is not shown: whatever names it is hidden.
 * - A mouse pointer drawn on the page (headless Chrome draws none), with a ring on each click.
 */
function pageAids() {
  const M = '[֑-ׇ]*'
  const names = [
    [new RegExp(`(י${M})ה(${M}ו${M})ה`, 'g'), '$1ק$2ק'],
    [new RegExp(`(א${M}ל${M}(?:ו${M})?)ה(${M}[יו])`, 'g'), '$1ק$2'],
    [new RegExp(`(א${M}ד${M}נ${M}[יָ]?)(?=${M}(?![א-ת]))`, 'g'), (m) => m.replace(/^(א[֑-ׇ]*)/, '$1-')],
    [new RegExp(`(^|[^א-ת֑-ׇ])(ש${M})(ד${M}י${M})(?![א-ת])`, 'g'), '$1$2-$3'],
    [new RegExp(`(צ${M})(ב${M}א${M}ו${M}ת)`, 'g'), '$1-$2'],
  ]
  const cover = (t) => names.reduce((a, [re, to]) => a.replace(re, to), t)
  const hb = /היברו|hebrew\s*books/i
  const hide = (e) => {
    const box = e.closest?.('li, a, button, tr, label, [role="menuitem"], [role="option"], [role="tab"], [role="listitem"], [class*="item"], [class*="tile"], [class*="card"], [class*="row"]') || e
    if (box !== document.body && box !== document.documentElement) box.style.setProperty('display', 'none', 'important')
  }
  const fixText = (n) => {
    const v = n.nodeValue
    if (!v) return
    const c = cover(v)
    if (c !== v) n.nodeValue = c
    if (hb.test(c) && n.parentElement) hide(n.parentElement)
  }
  const fixEl = (e) => {
    for (const a of ['title', 'aria-label', 'alt']) if (hb.test(e.getAttribute?.(a) || '')) { hide(e); break }
    if ((e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') && e.value) { const c = cover(e.value); if (c !== e.value) e.value = c }
  }
  const sweep = (root) => {
    if (root.nodeType === 3) return fixText(root)
    if (root.nodeType !== 1 || root.id === 'kh-cursor') return
    fixEl(root)
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
    while (w.nextNode()) { const n = w.currentNode; n.nodeType === 3 ? fixText(n) : fixEl(n) }
  }
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') fixText(m.target)
      else if (m.type === 'attributes') fixEl(m.target)
      else for (const n of m.addedNodes) sweep(n)
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'aria-label', 'alt'] })
  document.addEventListener('input', (e) => fixEl(e.target), true)

  const pointer = () => {
    if (document.getElementById('kh-cursor')) return
    const c = document.createElement('div')
    c.id = 'kh-cursor'
    c.innerHTML = '<svg width="28" height="36" viewBox="0 0 22 28"><path d="M2 2 L2 22 L7.5 17 L11 25.5 L14.5 24 L11 16 L18.5 16 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
    c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px);filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))'
    document.documentElement.appendChild(c)
    addEventListener('mousemove', (e) => { if (!c.isConnected) document.documentElement.appendChild(c); c.style.transform = `translate(${e.clientX - 2}px,${e.clientY - 2}px)` }, true)
    addEventListener('mousedown', (e) => {
      const r = document.createElement('div')
      r.style.cssText = `position:fixed;left:${e.clientX - 16}px;top:${e.clientY - 16}px;width:32px;height:32px;border-radius:50%;border:3px solid rgba(124,92,255,.85);z-index:2147483646;pointer-events:none;transition:transform .45s ease-out,opacity .45s ease-out;transform:scale(.3);opacity:1`
      document.documentElement.appendChild(r)
      requestAnimationFrame(() => { r.style.transform = 'scale(1.3)'; r.style.opacity = '0' })
      setTimeout(() => r.remove(), 600)
    }, true)
  }
  if (document.documentElement) pointer()
  else document.addEventListener('DOMContentLoaded', pointer)
}

const storeSet = (p, id, values) => p.evaluate(([id, values]) => {
  const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get(id)
  if (!s) throw new Error(`no store ${id}`)
  Object.assign(s, values)
}, [id, values])
const storeCall = (p, id, fn, ...args) => p.evaluate(([id, fn, args]) => {
  const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get(id)
  if (!s) throw new Error(`no store ${id}`)
  return s[fn](...args)
}, [id, fn, args])

const docs = path.join(process.env.USERPROFILE || '', 'Documents')
const lessons = path.join(docs, 'שיעורים'), articles = path.join(docs, 'מאמרים')

async function newContext(browser, lang, mode) {
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE, locale: lang === 'he' ? 'he-IL' : 'en-US' })
  await context.addInitScript(([lang, mode, zoom]) => {
    localStorage.setItem('uiLanguage', lang)
    localStorage.setItem('kitvei-hakodesh.app.setupDone', 'true')
    localStorage.setItem('kitvei-hakodesh.app.termsAccepted', 'true')
    localStorage.setItem('kitvei-hakodesh.app.navSidebar', 'true')
    localStorage.setItem('kitvei-hakodesh.censor.divineNames', JSON.stringify('yudKuf'))
    localStorage.setItem('kitvei-hakodesh.censor.elokimMode', JSON.stringify('kuf'))
    localStorage.setItem('kitvei-hakodesh.censor.otherNamesMode', JSON.stringify(['adnai', 'el', 'shadai', 'yah', 'tzevaot', 'ehyeh']))
    localStorage.setItem('kitvei-hakodesh.bookView.autoSelectTopLine', 'true')
    localStorage.setItem('kitvei-hakodesh.app.zoom', JSON.stringify(zoom))
    localStorage.setItem('kitvei-hakodesh.app.theme', JSON.stringify({ themePreset: `default-${mode}`, readingBackground: 'default' }))
  }, [lang, mode, APP_ZOOM])
  await context.addInitScript(pageAids)
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error') log(`  console: ${m.text().slice(0, 200)}`) })
  page.on('pageerror', (e) => log(`  pageerror: ${String(e).slice(0, 200)}`))
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await waitFor('test hooks', () => page.evaluate(() => !!window.__khTest), 180_000)
  await sleep(4000)
  return { context, page }
}

const openTab = (page, tab) => page.evaluate((t) => { window.__khTest.tabStore.openTab(t) }, tab)
const partialTexts = (lang) => [L(lang, 'fullTextSearch', 'overlay.partial'), 'חלקיות', 'Partial search results']
const hits = (page, scope = '') => page.evaluate((s) => document.querySelectorAll(`${s} mark, ${s} .highlight, ${s} em`).length, scope)

/** Before the first movie: the library index, the catalog and the folder indexes are built, so nothing waits on film. */
async function warmUp(browser) {
  const { context, page } = await newContext(browser, 'he', 'light')
  log('warm-up')
  await page.evaluate(([a, b]) => Promise.all([a, b].map((folder) => window.__khTest.serviceCall('userSpaceFolderIndexAdd', { folder }))), [lessons, articles]).catch((e) => log(`  folder index: ${e.message}`))
  await openTab(page, { route: '/search', title: '' })
  await sleep(2000)
  const input = page.locator('input:visible').first()
  await input.fill('ואהבת לרעך כמוך'); await page.keyboard.press('Enter')
  await waitFor('search results', async () => (await hits(page)) > 3, 25 * 60_000, 5000)
  const partial = () => page.evaluate((ps) => ps.some((p) => document.body.innerText.includes(p)), partialTexts('he'))
  await waitFor('library index', async () => !(await partial()), 120 * 60_000, 15_000).catch((e) => log(`  ${e.message}`))
  log('  library index ready')
  await context.close()
}

async function film(browser, lang, mode) {
  const set = `${lang}-${mode}`
  const { context, page } = await newContext(browser, lang, mode)
  log(`== ${set}`)

  // Off camera: the catalog ready, the personal area's folders and categories in place.
  await openTab(page, { route: '/books', title: '' })
  await sleep(2000)
  await waitFor('catalog', async () => {
    const i = page.locator('input:visible').first()
    await i.fill(''); await i.fill('בראשית')
    await sleep(3000)
    return !(await page.getByText(L(lang, 'bookCatalog', 'noResults'), { exact: true }).first().isVisible().catch(() => false))
  }, 10 * 60_000, 1000)
  for (const f of [lessons, articles]) await storeCall(page, 'userSpace', 'addComputerFolder', f).catch((e) => log(`  add folder: ${e.message}`))
  const top = await page.evaluate(() => window.__khTest.serviceCall('getCategoryContents', { categoryId: null })).catch(() => null)
  for (const re of [/^תנ/, /^הלכה/]) {
    const c = top?.folders?.find((x) => re.test(x.title ?? ''))
    if (c) await storeCall(page, 'userSpace', 'addCatalogCategory', c.id, c.title).catch(() => {})
  }
  await storeSet(page, 'settings', { userSpaceView: 'list' }).catch(() => {})
  await page.locator('input:visible').first().fill('')
  // Opened once off camera, so on film they come up at once: the book, the PDF, the dictionary.
  await page.evaluate((t) => window.__khTest.tabStore.openTab(t), { route: '/', title: '' })
  await page.locator('input:visible').first().fill('בראשית')
  await page.locator('.global-search-dropdown__list .global-search-dropdown__item').first().click({ timeout: 60_000 }).catch((e) => log(`  book warm-up: ${e.message}`))
  await page.locator('.reading-column-line').first().waitFor({ timeout: 60_000 }).catch(() => {})
  if (pdfFile) {
    await page.evaluate((p) => window.__khTest.openLocalFile(p), pdfFile).catch(() => {})
    await waitFor('pdf drawn', () => page.evaluate(() => [...document.querySelectorAll('.pdfViewer .page canvas')].some((c) => c.width > 0)), 90_000, 1000).catch(() => {})
  }
  await openTab(page, { route: '/widget', title: widgetTitle(lang, 'dict'), widgetId: 'dict' })
  await sleep(2000)
  const dictInput = page.locator('.dict-search-input:visible').first()
  await dictInput.fill('חסד').then(() => dictInput.press('Enter')).catch(() => {})
  await sleep(8000)
  await dictInput.fill('').catch(() => {})
  await openTab(page, { route: '/', title: '' })
  await sleep(3000)

  // ---- the camera
  const frameDir = path.join(out, `frames-${set}`)
  fs.rmSync(frameDir, { recursive: true, force: true }); fs.mkdirSync(frameDir, { recursive: true })
  const frames = []
  // A cut: while waiting on something slow, no frames are kept and the clock stands still.
  let cutFrom = 0, cutTotal = 0
  const cut = () => { cutFrom = Date.now() / 1000 }
  const resume = async () => { await sleep(150); cutTotal += Date.now() / 1000 - cutFrom; cutFrom = 0 }
  const cdp = await context.newCDPSession(page)
  cdp.on('Page.screencastFrame', (f) => {
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
    if (cutFrom) return
    const file = path.join(frameDir, `f${String(frames.length).padStart(6, '0')}.jpg`)
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'))
    frames.push({ file, t: f.metadata.timestamp - start - cutTotal })
  })
  await page.mouse.move(VIEW.width / 2, VIEW.height / 2)
  const start = Date.now() / 1000
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: VIEW.width * SCALE, maxHeight: VIEW.height * SCALE, everyNthFrame: 1 })
  // One clock for frames, chapters, the mouse and the camera: seconds of film so far.
  const clock = () => Date.now() / 1000 - start - cutTotal
  const chapters = []
  const chapter = (shot) => { chapters.push({ shot, t: clock() }); log(`  ${shot}`) }
  // The camera's notes: where the mouse is, and how close to be (zoom 1 = the whole window).
  const mouse = [{ t: 0, x: VIEW.width / 2, y: VIEW.height / 2 }]
  const shots = []   // { t, z, until }: the latest that still holds wins; none = the whole window
  // A steady view: the whole window all the time, no zooming in or out.
  const closeUp = () => {}
  const wide = (seconds = 1.5) => closeUp(1, seconds)
  // What the hand does, as times on the clock (a point, or a stretch while typing): the film keeps
  // these at their pace and shortens the waits between them.
  const busy = []
  const act = (seconds = 0) => { const t = clock(); busy.push([t, t + seconds]) }

  // ---- a person at the mouse
  let at = { x: VIEW.width / 2, y: VIEW.height / 2 }
  const glide = async (x, y) => {
    const d = Math.hypot(x - at.x, y - at.y)
    const steps = Math.max(10, Math.min(40, Math.round(d / 14)))
    for (let i = 1; i <= steps; i++) {
      const k = i / steps, e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2
      const p = { x: at.x + (x - at.x) * e, y: at.y + (y - at.y) * e }
      await page.mouse.move(p.x, p.y)
      mouse.push({ t: clock(), ...p })
      act()
      await sleep(14)
    }
    at = { x, y }
  }
  const point = async (loc, o = {}) => {
    await loc.waitFor({ state: 'visible', timeout: o.timeout ?? 15_000 })
    await loc.scrollIntoViewIfNeeded().catch(() => {})
    const b = await loc.boundingBox()
    if (!b) throw new Error('no box')
    await glide(b.x + b.width * (o.fx ?? 0.5), b.y + b.height * (o.fy ?? 0.5))
    return b
  }
  const click = async (loc, o = {}) => {
    await point(loc, o)
    if (o.zoom !== 0) closeUp(o.zoom ?? 1.3, o.hold ?? 1.8)
    act(1)
    await sleep(220)
    await page.mouse.click(at.x, at.y, { button: o.button ?? 'left', clickCount: o.clickCount ?? 1 })
    await sleep(o.after ?? 600)
  }
  // Typing: the camera comes close to the field (the mouse rests on it) for the words and a moment after.
  const type = async (text, delay = 75) => {
    closeUp(1.33, (text.length * delay) / 1000 + 1.6)
    act((text.length * delay) / 1000 + 0.8)
    await page.keyboard.type(text, { delay }); await sleep(400)
  }
  // Scrolling shows the page: the camera stands back.
  const wheel = async (dy, pause) => { wide(pause / 1000 + 0.6); act(0.8); await page.mouse.wheel(0, dy); await sleep(pause) }
  const rail = (key) => page.locator(`.nav-sidebar .nav-btn[title^="${L(lang, 'layout', `nav.${key}.label`)}"]`).first()
  const drift = async () => { await glide(at.x + 60, at.y + 30); await sleep(300) }
  const scene = async (shot, fn) => {
    chapter(shot)
    wide(0.4)
    act()
    try { await fn() } catch (e) { log(`  FAIL ${shot}: ${e.message.split('\n')[0]}`) }
    if (cutFrom) await resume()
  }

  // 0. Opening: a plain desktop with the program's icon; a double click starts it and it loads.
  await scene('home', async () => {
    cut()
    await page.goto('about:blank')
    await page.setContent(`<html dir="${lang === 'he' ? 'rtl' : 'ltr'}"><body style="margin:0;height:100vh;background:${mode === 'dark' ? 'linear-gradient(135deg,#0e1a2b,#1d3354)' : 'linear-gradient(135deg,#3a6ea5,#8fb8de)'};font-family:Segoe UI,Arial,sans-serif">
      <div id="app-icon" style="position:absolute;top:70px;${lang === 'he' ? 'right' : 'left'}:60px;width:150px;text-align:center;color:#fff;font-size:22px;text-shadow:0 1px 3px #0008;padding:12px;border-radius:8px">
        <img src="${url}/favicon.ico" onerror="this.replaceWith(Object.assign(document.createElement('div'),{textContent:'📚',style:'font-size:72px'}))" style="width:80px;height:80px;display:block;margin:0 auto 8px">
        ${lang === 'he' ? 'כתבי הקודש' : 'Kitvei Hakodesh'}</div>
      <div style="position:absolute;bottom:0;left:0;right:0;height:56px;background:#0009"></div></body></html>`)
    await sleep(400)
    await resume()
    await sleep(900)
    const icon = page.locator('#app-icon')
    await point(icon)
    await icon.evaluate((n) => { n.style.background = '#fff3' })
    closeUp(1.3, 1.5); act()
    await page.mouse.dblclick(at.x, at.y)
    await sleep(500)
    await page.goto(url, { waitUntil: 'commit' })
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: VIEW.width * SCALE, maxHeight: VIEW.height * SCALE, everyNthFrame: 1 }).catch(() => {})
    await page.waitForSelector('.nav-sidebar .nav-btn', { timeout: 120_000 })
    await sleep(1500)
  })

  // 1. Home: the start page with its destinations.
  await scene('home', async () => {
    await sleep(1500)
    for (const t of [rail('library'), rail('search'), rail('fileSearch')]) { await point(t); await sleep(450) }
    await glide(VIEW.width * 0.45, VIEW.height * 0.45)
    await sleep(1200)
  })

  // 2. The catalog finds the table of contents too: straight to chapter 3.
  await scene('catalog-search', async () => {
    await click(rail('library'), { after: 1500 })
    await click(page.locator('input:visible').first())
    await type('בראשית פרק ג')
    await sleep(2500)
  })

  // 3. The book: from the catalog's hit, open at its chapter.
  await scene('book', async () => {
    const hit = page.getByText(/פרק ג/).first()
    await click(hit, { after: 1000 })
    await waitFor('book open', () => page.evaluate(() => {
      const s = window.__khTest.tabStore
      return s.tabs.find((t) => t.id === s.activeTabId)?.route === '/book-view'
    }), 60_000)
    await page.locator('.reading-column-line').first().waitFor({ timeout: 30_000 }).catch(() => {})
    await sleep(2500)
    await glide(VIEW.width * 0.5, VIEW.height * 0.55)
    await wheel(260, 1600)
    await wheel(-260, 1000)
  })

  // 4. The commentary beside the text, following the verse picked.
  await scene('book-commentary', async () => {
    await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('side'))
    await sleep(2000)
    await click(page.locator('.reading-column-line').nth(1), { fx: 0.6, fy: 0.3, after: 2000 })
    for (let i = 0; i < 2; i++) { await page.keyboard.press('ArrowDown'); await sleep(1600) }
  })

  // 5. Three commentaries at once.
  await scene('book-three', async () => {
    for (const s of ['bottom', 'side-left']) { await page.evaluate((x) => window.__khTest.bookViewStore.toggleCommentaryPanel(x), s); await sleep(1300) }
    await drift(); await sleep(2500)
    for (const s of ['bottom', 'side-left']) { await page.evaluate((x) => window.__khTest.bookViewStore.toggleCommentaryPanel(x), s); await sleep(1200) }
  })

  // 6. The table of contents.
  await scene('book-toc', async () => {
    const toc = page.locator(`[title="${L(lang, 'bookView', 'toolbar.toc')}"]`).first()
    await click(toc, { after: 2800 })
    await click(toc, { after: 800 })
  })

  // 7. Highlights and notes.
  await scene('book-note', async () => {
    // words in view: the middle of real words on lines inside the window (measured in the page)
    const words = await page.evaluate((H) => {
      const out = []
      for (const line of document.querySelectorAll('.reading-column-line')) {
        const r = line.getBoundingClientRect()
        if (r.top < 160 || r.bottom > H * 0.7 || r.width < 200) continue
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
        for (let n; (n = walker.nextNode());) {
          const m = [...n.data.matchAll(/[\u05D0-\u05EA\u0591-\u05C7a-zA-Z]{3,}/g)]
          for (const w of m.slice(1, 3)) {
            const range = document.createRange(); range.setStart(n, w.index + 1); range.setEnd(n, w.index + 2)
            const q = range.getBoundingClientRect()
            if (q.width && q.top > 160) out.push({ x: q.left + q.width / 2, y: q.top + q.height / 2 })
          }
          if (out.length >= 6) return out
        }
      }
      return out
    }, VIEW.height)
    const addNote = page.getByText(L(lang, 'bookView', 'annotation.addNote'), { exact: true }).last()
    let found = false
    for (const w of words) {
      await glide(w.x, w.y); await sleep(300)
      closeUp(1.33, 6)
      await page.mouse.dblclick(w.x, w.y); await sleep(600)
      await page.mouse.click(w.x, w.y, { button: 'right' }); await sleep(1200)
      if (await addNote.isVisible().catch(() => false)) { found = true; break }
      await page.keyboard.press('Escape'); await sleep(300)
    }
    if (!found) throw new Error(`no add-note in the menu (${words.length} words, selection "${await page.evaluate(() => String(getSelection()).slice(0, 20))}", menus ${await page.evaluate(() => [...document.querySelectorAll('[role=menu],.context-menu')].map((m) => m.textContent.slice(0, 40)).join('|'))})`)
    await click(addNote, { after: 900 })
    await type(lang === 'he' ? 'לעיין ברמב״ן כאן, ובמה שהקשה על רש״י.' : 'See the Ramban here, and his question on Rashi.', 55)
    await sleep(1500)
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await sleep(800)
  })

  // 8. Searching inside the book.
  await scene('book-search', async () => {
    await click(page.locator(`[title="${L(lang, 'bookView', 'toolbar.search')}"]`).first(), { after: 700 })
    await type('אור'); await page.keyboard.press('Enter')
    await sleep(3000)
    await page.keyboard.press('Escape'); await sleep(600)
  })

  // 9. Printed pages, two side by side.
  const viewPick = async (label) => {
    const vm = L(lang, 'components', 'pagedView.viewMenu')
    const btn = page.locator(`[title^="${vm}:"]:not([inert])`).first()
    if (await btn.isVisible().catch(() => false)) await click(btn, { after: 800 })
    else {
      await click(page.locator('.overflow-btn:visible').first(), { after: 700 })
      await point(page.getByText(vm, { exact: true }).last()); await sleep(600)
      await page.mouse.click(at.x, at.y); await sleep(700)
    }
    await click(page.getByText(label, { exact: true }).last(), { after: 1500 })
  }
  await scene('book-pages', async () => {
    await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('side'))
    await sleep(1200)
    await viewPick(L(lang, 'components', 'pagedView.pagesView').split('\n')[0])
    await sleep(2000)
    await viewPick(L(lang, 'components', 'pagedView.spreadPairFirst'))
    await sleep(3000)
  })

  // 10. Every option in the toolbar's menu.
  await scene('book-menu', async () => {
    await click(page.locator('.overflow-btn:visible').first(), { after: 1000 })
    const items = page.locator('[role="menuitem"]:visible, .context-menu-item:visible')
    const n = Math.min(await items.count(), 6)
    for (let i = 0; i < n; i++) { await point(items.nth(i)); await sleep(350) }
    await sleep(800)
    await page.keyboard.press('Escape'); await sleep(600)
    await viewPick(L(lang, 'bookView', 'toolbar.viewLines')).catch(() => {})
  })

  // 11. The side rail's panel beside the book: a search while reading.
  await scene('rail-search', async () => {
    await storeSet(page, 'settings', { navSidePanelRoute: '/search', navSidePanelOpen: true })
    await sleep(1500)
    await click(page.locator('.nav-side-panel input:visible').first())
    await type('יהי אור'); await page.keyboard.press('Enter')
    await waitFor('panel results', async () => (await hits(page, '.nav-side-panel')) > 3, 3 * 60_000, 1000)
    await sleep(3000)
    await storeSet(page, 'settings', { navSidePanelOpen: false })
    await sleep(800)
  })

  // 12. The library search, its options and its filter.
  await scene('search', async () => {
    await click(rail('search'), { after: 1500 })
    await click(page.locator('input:visible').first())
    await type('ואהבת לרעך כמוך'); await page.keyboard.press('Enter')
    await waitFor('search results', async () => (await hits(page)) > 3, 10 * 60_000, 1000)
    await sleep(2500)
    await glide(VIEW.width * 0.5, VIEW.height * 0.6)
    await wheel(300, 1800)
    await wheel(-300, 800)
  })
  await scene('search-options', async () => {
    await click(page.locator(`[title="${L(lang, 'fullTextSearch', 'bar.searchOptions')}"]`).first(), { after: 3000 })
    await page.keyboard.press('Escape'); await sleep(500)
  })
  await scene('search-filter', async () => {
    await click(page.getByText(L(lang, 'fullTextSearch', 'bar.filterBooks'), { exact: true }).first(), { after: 3000 })
    await page.keyboard.press('Escape'); await sleep(500)
  })

  // 13. File search: a folder name and a file name together - it matches the whole path.
  await scene('filesearch', async () => {
    await click(rail('fileSearch'), { after: 1500 })
    await click(page.locator('input:visible').first())
    await type('תשפ״ז שיעור')
    await sleep(4000)
  })

  // 14. The Word file it found, in the app's own viewer.
  await scene('docx', async () => {
    const docShown = () => page.evaluate(() => document.querySelector('.fast-doc-view-main, .fast-doc-view-scroller') !== null)
    await click(page.getByText(/שיעור חנוכה|שיעור ראש חודש|שיעור פרשת וישב/).first(), { after: 2500 })
    if (!(await docShown())) await page.mouse.dblclick(at.x, at.y)
    await waitFor('docx shown', docShown, 90_000)
    await sleep(3000)
    await page.locator(`[title="${L(lang, 'fastDocView', 'toc')}"]:not([inert])`).first().click({ timeout: 5000 }).catch(() => {})
    await glide(VIEW.width * 0.45, VIEW.height * 0.55)
    await sleep(1500)
    await wheel(500, 2500)
  })

  // 15. A scanned book in the PDF viewer, searched in Hebrew, and its editing tools.
  await scene('pdf', async () => {
    // the tab opened off camera; its pages are drawn again off camera too (a cut)
    cut()
    const had = await page.evaluate(() => {
      const s = window.__khTest.tabStore
      const t = s.tabs.find((x) => /\.pdf$/i.test(x.title || ''))
      if (t) s.switchTab(t.id)
      return !!t
    })
    if (!had && !(await page.evaluate((p) => window.__khTest.openLocalFile(p), pdfFile))) throw new Error('openLocalFile gave no tab')
    await waitFor('pdf drawn', () => page.evaluate(() => [...document.querySelectorAll('.pdfViewer .page canvas')].some((c) => c.width > 0)), 90_000, 200)
    const zoom = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'zoomLevel')}"]:visible`).first()
    if (await zoom.isVisible().catch(() => false)) { await zoom.fill('100'); await zoom.press('Enter') }
    await sleep(2500)
    await resume()
    await sleep(800)
    const box = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'pageNumber')}"]:visible`).first()
    await click(box, { after: 300 })
    await page.keyboard.press('Control+a'); await type(pdfPage, 120); await page.keyboard.press('Enter')
    await sleep(2500)
  })
  await scene('pdf-search', async () => {
    await click(page.locator(`[title^="${L(lang, 'pdfReader', 'search')}"]:visible`).first(), { after: 700 }).catch(async () => {
      await page.mouse.click(VIEW.width / 2, VIEW.height / 2); await page.keyboard.press('Control+f'); await sleep(700)
    })
    await type(pdfWord, 110); await page.keyboard.press('Enter')
    await waitFor('pdf hits', () => page.evaluate(() => document.querySelectorAll('.textLayer .highlight').length > 0), 30_000, 500).catch(() => {})
    await sleep(3000)
  })
  await scene('pdf-edit', async () => {
    await click(page.locator(`[title^="${L(lang, 'pdfReader', 'toggleEdit')}"]`).first(), { after: 1200 })
    const tools = page.locator('.pdf-edit-toolbar button:visible')
    const n = Math.min(await tools.count(), 6)
    for (let i = 0; i < n; i++) { await point(tools.nth(i)); await sleep(380) }
    await sleep(1200)
    await page.locator(`[title^="${L(lang, 'pdfReader', 'toggleEdit')}"]`).first().click().catch(() => {})
    await sleep(600)
  })

  // 16. The personal area: study folders on the computer and library categories, and its search.
  await scene('userspace', async () => {
    await click(rail('userSpace'), { after: 2500 })
    await click(page.getByText('שיעורים', { exact: true }).first(), { after: 3000 })
  })
  await scene('userspace-search', async () => {
    await click(rail('userSpaceSearch'), { after: 1500 })
    await click(page.locator('input:visible').first())
    await type('שבת'); await page.keyboard.press('Enter')
    await sleep(6000)
  })

  // 17. Widgets: the dictionary, then the Jewish calendar.
  await scene('widgets-study', async () => {
    await openTab(page, { route: '/widget', title: widgetTitle(lang, 'dict'), widgetId: 'dict' })
    await sleep(2000)
    await click(page.locator('.dict-search-input:visible').first())
    await type('חסד', 120); await page.keyboard.press('Enter')
    await waitFor('dictionary entry', () => page.evaluate(() => document.body.innerText.includes('המכלול') || document.body.innerText.includes('מילון עברי')), 20_000, 300).catch(() => {})
    await sleep(3500)
    await openTab(page, { route: '/widget', title: widgetTitle(lang, 'calendar'), widgetId: 'calendar' })
    await sleep(1500)
    await drift(); await sleep(2500)
  })
  await scene('widgets-day', async () => {
    await openTab(page, { route: '/widget', title: widgetTitle(lang, 'zmanim'), widgetId: 'zmanim' })
    await sleep(3500)
  })

  // 18. Settings, and back home.
  await scene('settings', async () => {
    await click(page.locator(`.nav-sidebar .nav-btn[title^="${L(lang, 'layout', 'nav.settings.label')}"]`).first(), { after: 2000 })
    await glide(VIEW.width * 0.5, VIEW.height * 0.6)
    await wheel(400, 2000)
  })
  await scene('home', async () => {
    await openTab(page, { route: '/', title: '' })
    await glide(VIEW.width * 0.5, VIEW.height * 0.5)
    await sleep(3000)
  })

  const end = clock()
  await cdp.send('Page.stopScreencast').catch(() => {})
  await sleep(500)
  await context.close()
  if (frames.length < 2) throw new Error('no frames')
  await render(set, frames.filter((f) => f.t >= 0), chapters, mouse, shots, busy, end)
  log(`  movie ${set}: ${frames.length} frames, ${end.toFixed(0)} s, ${chapters.length} chapters`)
}

/**
 * The film: a camera over the recording. It follows the mouse, comes close while the visitor's
 * hand is busy (a click, typing) and stands back to show a page; it moves smoothly, like a hand
 * on a camera, never in jumps. Time where the screen stands still is shortened to STILL_MAX.
 */
async function render(set, frames, chapters, mouse, shots, busy, end) {
  const { default: sharp } = await import('sharp')
  // Recorded time -> film time: every wait longer than STILL_MAX between two things the hand
  // does is shortened to STILL_MAX (what happens on screen meanwhile plays faster).
  const spans = [[0, 0], ...busy.map(([a, b]) => [Math.max(0, a), Math.min(b, end)]), [end, end]].sort((x, y) => x[0] - y[0])
  const src = [0], dst = [0]
  let reach = 0
  for (const [a, b] of spans) {
    if (a > reach) {   // a wait from reach to a
      const last = dst.at(-1) + (reach - src.at(-1))
      src.push(reach, a); dst.push(last, last + Math.min(a - reach, STILL_MAX))
    }
    reach = Math.max(reach, b)
  }
  const toFilm = (t) => {
    let i = 1
    while (i < src.length && src[i] < t) i++
    if (i >= src.length) return dst.at(-1)
    const k = src[i] === src[i - 1] ? 0 : (t - src[i - 1]) / (src[i] - src[i - 1])
    return dst[i - 1] + k * (dst[i] - dst[i - 1])
  }
  const toRecord = (t) => {
    let i = 1
    while (i < dst.length && dst[i] < t) i++
    if (i >= dst.length) return src.at(-1)
    const k = dst[i] === dst[i - 1] ? 0 : (t - dst[i - 1]) / (dst[i] - dst[i - 1])
    return src[i - 1] + k * (src[i] - src[i - 1])
  }
  const length = toFilm(end)
  fs.writeFileSync(path.join(out, `${set}.json`), JSON.stringify(chapters.map((c) => ({ shot: c.shot, t: +toFilm(Math.max(0, c.t)).toFixed(2) }))))

  const mouseAt = (t) => {
    let i = 0
    while (i + 1 < mouse.length && mouse[i + 1].t <= t) i++
    return mouse[i]
  }
  const zoomAt = (t) => {
    let z = 1, from = -1
    for (const s of shots) if (s.t <= t && t < s.until && s.t > from) { z = s.z; from = s.t }
    return z
  }
  const W = VIEW.width, H = VIEW.height
  const ff = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-',
    '-vf', 'scale=in_range=pc:out_range=tv,format=yuv420p', '-color_range', 'tv',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '28', '-tune', 'animation', '-movflags', '+faststart', path.join(out, `${set}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
  const done = new Promise((resolve, reject) => ff.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg ${c}`)))))
  let z = 1, cx = W / 2, cy = H / 2, f = 0
  const n = Math.ceil(length * FPS)
  for (let k = 0; k < n; k++) {
    const t = toRecord(k / FPS)
    while (f + 1 < frames.length && frames[f + 1].t <= t) f++
    // the camera eases toward where it should be: zoom over ~0.5 s, aim over ~0.4 s
    const zt = zoomAt(t), m = mouseAt(t)
    z += (zt - z) * 0.09
    const tx = zt > 1.01 ? m.x : W / 2, ty = zt > 1.01 ? m.y : H / 2
    cx += (tx - cx) * 0.11; cy += (ty - cy) * 0.11
    const w = W / z, h = H / z
    const left = Math.round(Math.min(Math.max(cx - w / 2, 0), W - w)), top = Math.round(Math.min(Math.max(cy - h / 2, 0), H - h))
    const jpg = await sharp(frames[f].file).extract({ left, top, width: Math.round(w), height: Math.round(h) })
      .resize(OUT.width, OUT.height, { kernel: 'lanczos3' }).jpeg({ quality: 92 }).toBuffer()
    if (k === Math.round(FPS * 0.5)) fs.writeFileSync(path.join(out, `${set}.jpg`), jpg)
    if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r))
  }
  ff.stdin.end()
  await done
  fs.rmSync(path.dirname(frames[0].file), { recursive: true, force: true })
}

const browser = await chromium.launch()
let made = 0
await warmUp(browser).catch((e) => log(`warm-up: ${e.message}`))
for (const set of sets) {
  const [lang, mode] = set.split('-')
  try { await film(browser, lang, mode); made++ } catch (e) { log(`FAIL ${set}: ${e.stack}`) }
}
await browser.close()
log(`done: ${made} movies`)
process.exit(made ? 0 : 1)
