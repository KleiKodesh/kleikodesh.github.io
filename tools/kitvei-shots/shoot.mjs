#!/usr/bin/env node
/**
 * Wide screenshots of Kitvei Hakodesh for kitvei-hakodesh.html.
 *
 * Runs in the app's Vite dev server (real .NET service, real Otzaria library), driven by Playwright.
 * Run by .github/workflows/kitvei-screenshots.yml from KitveiHakodesh/vue-frontend (it imports the
 * app's own Playwright).
 *
 *   node shoot.mjs --url http://localhost:5173 --out <folder> [--sets he-light,en-dark] [--only home,book]
 *     [--docx <file>]
 *
 * Writes <out>/<he|en>/<light|dark>/<name>.png and <out>/log.txt. A shot that fails is logged and
 * skipped; the run exits 1 only when no picture was made at all.
 */
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const url = opt('--url', 'http://localhost:5173')
const out = path.resolve(opt('--out', 'shots'))
const sets = opt('--sets', 'he-light,he-dark,en-light,en-dark').split(',')
const only = opt('--only', '') ? opt('--only').split(',') : null
const docx = opt('--docx', '')
const pdfFile = opt('--pdf', '')
const pdfPage = opt('--pdf-page', '1')
const pdfWord = opt('--pdf-word', 'תשובה')  // first found on that page, so the search stays there  // a page with no Name of Hashem on it (checked by eye)  // a real scanned book (the workflow downloads it)
// The CSS viewport of a laptop-size window (so the UI reads large); pictures come out 1920 x 1200.
// --pane: the app as the Word task pane (Klei Kodesh's own page, index.html): 600 x 678 pictures.
const pane = argv.includes('--pane')
const VIEW = pane ? { width: 400, height: 452 } : { width: 1024, height: 640 }
const SCALE = pane ? 1.5 : 1.875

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

// Widget titles as the app shows them (run from KitveiHakodesh/vue-frontend).
function widgetTitle(lang, id) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join('src', 'i18n', 'locales', lang, 'layout.json'), 'utf8'))
    return d.widgets?.[id]?.label ?? d.nav?.[id]?.label ?? id
  } catch { return id }
}

// Any UI string as the app shows it: L(lang, 'fastDocView', 'toc').
function L(lang, file, key) {
  try {
    let v = JSON.parse(fs.readFileSync(path.join('src', 'i18n', 'locales', lang, `${file}.json`), 'utf8'))
    for (const k of key.split('.')) v = v?.[k]
    return typeof v === 'string' ? v : key
  } catch { return key }
}

// HebrewBooks is not shown on the site: every entry that names it (home tile, menu, settings
// section, website card, toolbar button) is hidden before a picture is taken.
async function scrub(p) {
  await p.evaluate(() => {
    const re = /היברו|hebrew\s*books/i
    const hits = new Set()
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (w.nextNode()) if (re.test(w.currentNode.nodeValue)) hits.add(w.currentNode.parentElement)
    for (const e of document.querySelectorAll('[title],[aria-label],img[alt]'))
      if (re.test(e.getAttribute('title') || '') || re.test(e.getAttribute('aria-label') || '') || re.test(e.getAttribute('alt') || '')) hits.add(e)
    // No Name of Hashem in any picture: whatever the app's own covering does not reach (titles,
    // search boxes, lists) is covered here, letter for letter, as the app covers it.
    const M = '[\u0591-\u05C7]*'
    const L = (s) => s.split('').join(M)
    const names = [
      [new RegExp(`(י${M})ה(${M}ו${M})ה`, 'g'), '$1ק$2ק'],
      [new RegExp(`(א${M}ל${M}(?:ו${M})?)ה(${M}[יו])`, 'g'), '$1ק$2'],
      [new RegExp(`(א${M}ד${M}נ${M}[יָ]?)(?=${M}(?![\u05d0-\u05ea]))`, 'g'), (m) => m.replace(/^(א[\u0591-\u05C7]*)/, '$1-')],
      [new RegExp(`(^|[^\u05d0-\u05ea\u0591-\u05C7])(ש${M})(ד${M}י${M})(?![\u05d0-\u05ea])`, 'g'), '$1$2-$3'],
      [new RegExp(`(צ${M})(ב${M}א${M}ו${M}ת)`, 'g'), '$1-$2'],
    ]
    const cover = (t) => names.reduce((a, [re, to]) => a.replace(re, to), t)
    void L
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (tw.nextNode()) { const n = tw.currentNode; const c = cover(n.nodeValue); if (c !== n.nodeValue) n.nodeValue = c }
    for (const i of document.querySelectorAll('input, textarea')) { const c = cover(i.value); if (c !== i.value) i.value = c }
    for (const e of hits) {
      if (!e || e === document.body) continue
      const box = e.closest('li, a, button, tr, label, [role="menuitem"], [role="option"], [role="tab"], [role="listitem"], [class*="item"], [class*="tile"], [class*="card"], [class*="row"]') || e
      box.style.setProperty('display', 'none', 'important')
    }
  }).catch(() => {})
}

// Pinia stores by id (the dev hook exposes only a few).
const storeSet = (p, id, values) => p.evaluate(([id, values]) => {
  const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get(id)
  if (!s) throw new Error(`no store ${id}`)
  Object.assign(s, values)
}, [id, values])
const storeCall = (p, id, fn, ...args) => p.evaluate(([id, fn, args]) => {
  const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
  const s = pinia._s.get(id)
  if (!s) throw new Error(`no store ${id}`)
  return s[fn](...args)
}, [id, fn, args])

const browser = await chromium.launch()
let made = 0

for (const set of sets) {
  const [lang, mode] = set.split('-')
  const dir = path.join(out, lang, mode)
  fs.mkdirSync(dir, { recursive: true })
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE, locale: lang === 'he' ? 'he-IL' : 'en-US' })
  // Every load: language, theme, and the first-run wizard already done.
  if (pane) await context.addInitScript(() => { window.__webviewIsVsto = true })
  await context.addInitScript(([lang, mode]) => {
    localStorage.setItem('uiLanguage', lang)
    localStorage.setItem('kitvei-hakodesh.app.setupDone', 'true')
    localStorage.setItem('kitvei-hakodesh.app.termsAccepted', 'true')
    if (!window.__webviewIsVsto) localStorage.setItem('kitvei-hakodesh.app.navSidebar', 'true') // the side rail, as in the desktop app
    // The Names covered everywhere the app covers them (book, commentary, search, documents, dictionary).
    localStorage.setItem('kitvei-hakodesh.censor.divineNames', JSON.stringify('yudKuf'))
    localStorage.setItem('kitvei-hakodesh.censor.elokimMode', JSON.stringify('kuf'))
    localStorage.setItem('kitvei-hakodesh.censor.otherNamesMode', JSON.stringify(['adnai', 'el', 'shadai', 'yah', 'tzevaot', 'ehyeh']))
    localStorage.setItem('kitvei-hakodesh.bookView.autoSelectTopLine', 'true') // the commentary follows the text
    localStorage.setItem('kitvei-hakodesh.app.theme', JSON.stringify({ themePreset: `default-${mode}`, readingBackground: 'default' }))
  }, [lang, mode])
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error') log(`  console: ${m.text().slice(0, 300)}`) })
  page.on('pageerror', (e) => log(`  pageerror: ${String(e).slice(0, 300)}`))

  log(`== ${set}`)
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await waitFor('test hooks', () => page.evaluate(() => !!window.__khTest), 180_000)
  await sleep(4000)

  const openTab = (tab) => page.evaluate((t) => { window.__khTest.tabStore.openTab(t) }, tab)
  const snap = async (name, o = {}) => {
    await sleep(1200) // transitions, fonts, lazy pictures
    if (!o.keepMouse) await page.mouse.move(VIEW.width - 2, VIEW.height - 2) // no hover leftovers
    await scrub(page)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
    made++
    log(`  shot ${set}/${name}`)
  }
  const shot = async (name, fn, o) => {
    if (only && !only.includes(name)) return
    try { await fn(); await snap(name, o) } catch (e) {
      log(`  FAIL ${name}: ${e.message}`)
      try { await page.screenshot({ path: path.join(dir, `_failed-${name}.png`) }) } catch { /* ignore */ }
    }
  }

  const docs = path.join(process.env.USERPROFILE || '', 'Documents')
  const lessons = path.join(docs, 'שיעורים'), articles = path.join(docs, 'מאמרים')

  // The folder index of the personal area starts building now; it is ready by its pictures.
  if (set === sets[0]) await page.evaluate(([a, b]) => Promise.all([a, b].map((folder) => window.__khTest.serviceCall('userSpaceFolderIndexAdd', { folder }))), [lessons, articles])
    .then(() => log('  folder indexes added')).catch((e) => log(`  folder index add failed: ${e.message}`))

  // A book: type its name in the home search bar and pick the book from the list.
  async function openBook(name) {
    await openTab({ route: '/', title: '' })
    const input = page.locator('input:visible').first()
    await input.click()
    await input.fill(name)
    const row = page.locator('.global-search-dropdown__list .global-search-dropdown__item')
      .filter({ has: page.locator('.global-search-dropdown__item-title', { hasText: new RegExp(`^\\s*${name}\\s*$`) }) }).first()
    await row.waitFor({ timeout: 60_000 })
    await row.click()
    await waitFor(`${name} open`, () => page.evaluate(() => {
      const s = window.__khTest.tabStore
      return s.tabs.find((t) => t.id === s.activeTabId)?.route === '/book-view'
    }), 60_000)
    // the text is drawn a moment after the tab opens
    await page.locator('text=/פרק א/').first().waitFor({ timeout: 30_000 }).catch(() => {})
    await sleep(5000)
  }

  if (pane) {
    // Klei Kodesh's page: Kitvei Hakodesh inside Word's task pane.
    await shot('kitvei-book', async () => {
      await openBook('בראשית')
      await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('bottom'))
      await sleep(2500)
      await page.locator('text=/פרק א/').first().click({ timeout: 8000 }).catch(() => {})
      await page.keyboard.press('ArrowDown').catch(() => {})
      await sleep(4000)
    })
    // Sending text to the Word document: the toolbar's menu with "Export to Word".
    await shot('kitvei-word', async () => {
      await page.locator('.overflow-btn:visible').first().click({ timeout: 10_000 })
      await sleep(1500)
    }, { keepMouse: true })
    await page.keyboard.press('Escape').catch(() => {})
    await shot('kitvei-search', async () => {
      await openTab({ route: '/search', title: '' })
      await sleep(2000)
      const input = page.locator('input:visible').first()
      await input.click(); await input.fill('בראשית ברא'); await page.keyboard.press('Enter')
      await waitFor('search results', () => page.evaluate(() => document.querySelectorAll('mark, .highlight, em').length > 3), 25 * 60_000, 5000)
      await sleep(3000)
    })
    await shot('kitvei-catalog', async () => {
      await openTab({ route: '/books', title: '' })
      await sleep(2500)
      const input = page.locator('input:visible').first()
      await input.click(); await input.fill('בראשית פרק ג')
      await sleep(5000)
    })
    await shot('kitvei-filesearch', async () => {
      await openTab({ route: '/file-search', title: '' })
      await sleep(2500)
      await page.locator('input:visible').first().fill('תשפ״ז שיעור')
      await sleep(8000)
    })
    if (docx) await shot('kitvei-docx', async () => {
      const name = path.basename(docx)
      await openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: docx })
      await waitFor('docx shown', () => page.evaluate(() => document.querySelector('.fast-doc-view-main, .fast-doc-view-scroller') !== null), 90_000)
      await sleep(8000)
    })
    await shot('kitvei-pdf', async () => {
      const id = await page.evaluate((p) => window.__khTest.openLocalFile(p), pdfFile)
      if (!id) throw new Error('openLocalFile gave no tab')
      await waitFor('pdf drawn', () => page.evaluate(() => [...document.querySelectorAll('.pdfViewer .page canvas')].some((c) => c.width > 0)), 90_000, 1000)
      await sleep(2000)
      const box = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'pageNumber')}"]:visible`).first()
      await box.fill(pdfPage).then(() => box.press('Enter')).catch((e) => log(`  page box: ${e.message}`))
      await sleep(4000)
    })
    await shot('kitvei-dictionary', async () => {
      await openTab({ route: '/widget', title: widgetTitle(lang, 'dict'), widgetId: 'dict' })
      await sleep(3000)
      const input = page.locator('.dict-search-input:visible').first()
      await input.fill('חסד'); await page.keyboard.press('Enter')
      await sleep(5000)
    })
    await shot('kitvei-calendar', async () => {
      await openTab({ route: '/widget', title: widgetTitle(lang, 'calendar'), widgetId: 'calendar' })
      await sleep(4000)
    })
    await shot('kitvei-home', async () => {
      await openTab({ route: '/', title: '' })
      await sleep(3000)
    })
    await context.close()
    continue
  }

  await shot('catalog', async () => {
    await openTab({ route: '/books', title: '' })
    await sleep(3000)
  })
  // The catalog search finds the table of contents too: a book, a chapter, a siman.
  await shot('catalog-search', async () => {
    await openTab({ route: '/books', title: '' })
    await sleep(2500)
    const input = page.locator('input:visible').first()
    // The catalog loads in the background at start: type again until the hits are listed.
    const none = L(lang, 'bookCatalog', 'noResults')
    for (let i = 0; i < 12; i++) {
      await input.click(); await input.fill(''); await input.fill('בראשית פרק ג')
      await sleep(5000)
      const empty = await page.getByText(none, { exact: true }).first().isVisible().catch(() => false)
      if (!empty) break
      log('  catalog not ready, again')
    }
  })



  await shot('book', async () => {
    await openBook('בראשית')
  })

  // The same book with the side commentary panel (Ctrl+Shift+J) and a verse picked.
  await shot('book-commentary', async () => {
    await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('side'))
    await sleep(3000)
    await page.locator('text=/פרק א/').first().click({ timeout: 10_000 }).catch(() => {})
    await page.keyboard.press('ArrowDown').catch(() => {})
    await sleep(4000)
  })

  // Up to three commentary panels at once: right, left and bottom, each on its own commentator.
  await shot('book-three', async () => {
    for (const slot of ['bottom', 'side-left']) { await page.evaluate((s) => window.__khTest.bookViewStore.toggleCommentaryPanel(s), slot); await sleep(1200) }
    await sleep(4000)
  })
  // back to one side panel, whatever happened above
  // one toggle per tick: the store passes them on as a signal, so two at once count as one
  for (const slot of ['bottom', 'side-left']) {
    await page.evaluate((x) => window.__khTest.bookViewStore.toggleCommentaryPanel(x), slot).catch(() => {})
    await sleep(1200)
  }

  // The table of contents in the side panel.
  await shot('book-toc', async () => {
    await page.locator(`[title="${L(lang, 'bookView', 'toolbar.toc')}"]`).first().click({ timeout: 10_000 })
    await sleep(3000)
  })
  await page.locator(`[title="${L(lang, 'bookView', 'toolbar.toc')}"]`).first().click({ timeout: 5000 }).catch(() => {})
  await sleep(1000)

  // Highlights and notes: select words, right-click - the colours and "add note"; then the note itself.
  const line = () => page.locator('.reading-column-line').nth(4)
  await shot('book-annotate', async () => {
    await line().scrollIntoViewIfNeeded()
    const b = await line().boundingBox()
    const at = { x: b.x + b.width * 0.55, y: b.y + Math.min(b.height / 2, 14) }
    await page.mouse.dblclick(at.x, at.y)
    await sleep(500)
    await page.mouse.click(at.x, at.y, { button: 'right' })
    await sleep(1500)
  }, { keepMouse: true })
  await shot('book-note', async () => {
    await page.getByText(L(lang, 'bookView', 'annotation.addNote'), { exact: true }).last().click({ timeout: 8000 })
    await sleep(1500)
    await page.keyboard.type(lang === 'he' ? 'לעיין ברמב״ן כאן, ובמה שהקשה על רש״י.' : 'See the Ramban here, and his question on Rashi.', { delay: 15 })
    await sleep(1500)
  }, { keepMouse: true })
  await page.keyboard.press('Escape').catch(() => {})
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(800)

  // Searching inside the book (Ctrl+F): every hit marked in the text.
  await shot('book-search', async () => {
    await page.locator(`[title="${L(lang, 'bookView', 'toolbar.search')}"]`).first().click({ timeout: 10_000 })
    await sleep(800)
    await page.keyboard.type('אור')
    await page.keyboard.press('Enter')
    await sleep(4000)
  })
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(800)

  // The book as printed pages, two side by side.
  // The view menu (lines / pages / two pages): its toolbar button, or the overflow menu's row when the
  // window is too narrow for the button.
  const viewPick = async (label) => {
    const vm = L(lang, 'components', 'pagedView.viewMenu')
    const btn = page.locator(`[title^="${vm}:"]:not([inert])`).first()
    if (await btn.isVisible().catch(() => false)) await btn.click()
    else {
      await page.locator('.overflow-btn:visible').first().click({ timeout: 10_000 })
      await sleep(700)
      const row = page.getByText(vm, { exact: true }).last()
      await row.hover(); await sleep(400); await row.click().catch(() => {})
    }
    await sleep(900)
    await page.getByText(label, { exact: true }).last().click({ timeout: 10_000 })
    await sleep(1500)
  }
  await shot('book-pages', async () => {
    await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('side'))   // the side panel closed: room for two pages
    await sleep(1500)
    await viewPick(L(lang, 'components', 'pagedView.pagesView').split('\n')[0])
    await sleep(4000)
    await viewPick(L(lang, 'components', 'pagedView.spreadPairFirst'))
    await sleep(3000)
    // both pages whole: the fit menu (toolbar or overflow) -> fit page
    const fit = L(lang, 'pdfReader', 'menuFit')
    const fitBtn = page.locator(`[title^="${fit}"]:not([inert])`).first()
    if (await fitBtn.isVisible().catch(() => false)) await fitBtn.click()
    else {
      await page.locator('.overflow-btn:visible').first().click({ timeout: 10_000 })
      await sleep(700)
      const row = page.getByText(fit, { exact: true }).last()
      await row.hover(); await sleep(400); await row.click().catch(() => {})
    }
    await sleep(900)
    await page.getByText(L(lang, 'pdfReader', 'fitPage'), { exact: true }).last().click({ timeout: 8000 }).catch((e) => log(`  fit page: ${e.message}`))
    await sleep(5000)
  })

  // Every toolbar option in the overflow menu: fonts, clean text, paper, page numbers, read aloud...
  await shot('book-menu', async () => {
    await page.locator('.overflow-btn').first().click({ timeout: 10_000 })
    await sleep(2000)
  }, { keepMouse: true })
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(800)
  // back to the lines view, with the side commentary
  await viewPick(L(lang, 'bookView', 'toolbar.viewLines')).catch((e) => log(`  lines view: ${e.message}`))
  await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('side')).catch(() => {})
  await sleep(2000)

  // A real scanned book in the PDF viewer, with page thumbnails beside it.
  const pdfTitle = (key) => page.locator(`[title^="${L(lang, 'pdfReader', key)}"]`).first()
  // A side panel tab by its own button; Alt+1..5 only reach the viewer while it has focus.
  const sidePick = async (mode) => {
    const b = page.locator(`[title^="${L(lang, 'pdfReader', 'panel.' + mode)}"]:visible`).first()
    if (await b.isVisible().catch(() => false)) return b.click()
    log(`  no ${mode} button, Alt key`)
    await page.locator('.pdfViewer').first().click({ position: { x: 300, y: 300 } }).catch(() => {})
    await page.keyboard.press(mode === 'search' ? 'Alt+5' : 'Alt+4')
  }
  await shot('pdf', async () => {
    if (!pdfFile) throw new Error('no --pdf')
    const id = await page.evaluate((p) => window.__khTest.openLocalFile(p), pdfFile)
    if (!id) throw new Error('openLocalFile gave no tab')
    await waitFor('pdf drawn', () => page.evaluate(() => [...document.querySelectorAll('.pdfViewer .page canvas')].some((c) => c.width > 0)), 90_000, 1000)
    await sleep(2000)
    const zoom = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'zoomLevel')}"]:visible`).first()
    if (await zoom.isVisible().catch(() => false)) { await zoom.fill('100'); await zoom.press('Enter') }
    else log('  pdf zoom box hidden')
    await sleep(1500)
    await page.locator('.pdfViewer').first().click({ position: { x: 200, y: 200 } }).catch(() => {})
    await sleep(1000)
    const box = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'pageNumber')}"]:visible`).first()
    await box.fill(pdfPage).then(() => box.press('Enter')).catch((e) => log(`  page box: ${e.message}`))
    await waitFor(`page ${pdfPage}`, () => page.evaluate((n) => {
      const p = document.querySelector(`.pdfViewer .page[data-page-number="${n}"]`)
      if (!p) return false
      const r = p.getBoundingClientRect()
      return r.top < innerHeight / 2 && r.bottom > innerHeight / 2 && !!p.querySelector('canvas')
    }, pdfPage), 20_000, 500).catch((e) => log(`  ${e.message}`))
    await sleep(3000)
  })

  // Hebrew search inside the scanned book: hits marked on the page and listed in the side panel.
  await shot('pdf-search', async () => {
    await page.locator('.pdfViewer').first().click({ position: { x: 300, y: 300 } }).catch(() => {})
    await page.keyboard.press('Control+f')
    await sleep(1000)
    await page.keyboard.type(pdfWord)
    await page.keyboard.press('Enter')
    await waitFor('pdf hits', () => page.evaluate(() => document.querySelectorAll('.textLayer .highlight').length > 0), 30_000, 500)
    await sidePick('search')   // the side panel's search results
    await sleep(1500)
    const box = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'pageNumber')}"]:visible`).first()
    await box.fill(pdfPage).then(() => box.press('Enter')).catch(() => {})
    await sleep(2500)
  })

  // The editing tools: highlight, notes, drawing, signature, eraser, blur, crop...
  await shot('pdf-edit', async () => {
    await page.keyboard.press('Escape').catch(() => {})
    // Back on the PDF tab, focus inside the viewer: outside it Alt+5 is the app's own shortcut.
    await page.evaluate(() => {
      const s = window.__khTest.tabStore
      const t = s.tabs.find((x) => /\.pdf$/i.test(x.title || ''))
      if (t) s.switchTab(t.id)
    })
    await sleep(1500)
    await sidePick('thumbnails')
    await sleep(800)
    await pdfTitle('toggleEdit').click({ timeout: 8000 })
    await sleep(1000)
    const box = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'pageNumber')}"]:visible`).first()
    await box.fill(pdfPage).then(() => box.press('Enter')).catch(() => {})
    await sleep(2500)
  })
  await pdfTitle('toggleEdit').click({ timeout: 3000 }).catch(() => {})

  // A Word document in FastDocView, with its table of contents.
  if (docx) await shot('docx', async () => {
    const name = path.basename(docx)
    await openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: docx })
    await waitFor('docx shown', () => page.evaluate(() => document.querySelector('.fast-doc-view-main, .fast-doc-view-scroller') !== null), 90_000)
    await sleep(5000)
    await page.locator(`[title="${L(lang, 'fastDocView', 'toc')}"]:not([inert])`).first().click({ timeout: 5000 }).catch((e) => log(`  toc: ${e.message}`))
    await sleep(2000)
    // past the cover page, by the toolbar's page box: the first text pages, with their footnotes
    const pageBox = page.locator(`input[aria-label="${L(lang, 'pdfReader', 'pageNumber')}"]:visible`).first()
    await pageBox.fill('3').then(() => pageBox.press('Enter')).catch((e) => log(`  docx page box: ${e.message}`))
    const drawn = () => page.evaluate(() => {
      const root = document.querySelector('.fast-doc-view-pages')
      if (!root) return true   // the continuous view draws as it scrolls
      return [...root.querySelectorAll('p, span')].filter((e) => {
        const r = e.getBoundingClientRect()
        return e.textContent.trim().length > 15 && r.top > 0 && r.top < innerHeight
      }).length > 5
    })
    await waitFor('docx page drawn', drawn, 30_000, 1000).catch(async (e) => {
      log(`  ${e.message}: back to the cover`)
      await pageBox.fill('1').then(() => pageBox.press('Enter')).catch(() => {})
    })
    await sleep(4000)
  })

  await shot('filesearch', async () => {
    await openTab({ route: '/file-search', title: '' })
    await sleep(3000)
    // a folder name and a file name together: the search matches the whole path
    const input = page.locator('input:visible').first()
    await input.fill('תשפ״ז שיעור')
    await sleep(8000)
  })

  // The personal area: two study folders on the computer and two library categories.
  await shot('userspace', async () => {
    await openTab({ route: '/user-space', title: '' })
    await sleep(3000)
    for (const f of [lessons, articles]) await storeCall(page, 'userSpace', 'addComputerFolder', f).catch((e) => log(`  add folder: ${e.message}`))
    const top = await page.evaluate(() => window.__khTest.serviceCall('getCategoryContents', { categoryId: null })).catch(() => null)
    for (const re of [/^תנ/, /^הלכה/]) {
      const c = top?.folders?.find((x) => re.test(x.title ?? ''))
      if (c) await storeCall(page, 'userSpace', 'addCatalogCategory', c.id, c.title).catch((e) => log(`  add category: ${e.message}`))
    }
    await storeSet(page, 'settings', { userSpaceView: 'list' }).catch(() => {})
    await sleep(3000)
    await page.getByText('שיעורים', { exact: true }).first().click({ timeout: 8000 }).catch((e) => log(`  into lessons: ${e.message}`))
    await sleep(4000)
  })

  // Searching the personal area: its books and, through the folder index, inside its own files.
  const userSpaceSearch = async () => {
    await openTab({ route: '/user-space-search', title: '' })
    await sleep(3000)
    const input = page.locator('input:visible').first()
    await input.click()
    await input.fill('שבת')
    await page.keyboard.press('Enter')
    await sleep(10_000)
  }
  await shot('userspace-search', userSpaceSearch)

  // The folder indexes, in the search options' "index management" tab.
  await shot('indexes', async () => {
    if (only && !only.includes('userspace-search')) await userSpaceSearch()
    await page.locator(`[title="${L(lang, 'fullTextSearch', 'bar.searchOptions')}"]`).first().click({ timeout: 10_000 })
    await sleep(1000)
    await page.getByText(L(lang, 'userSpace', 'folderIndex.tabIndexes'), { exact: true }).first().click({ timeout: 10_000 })
    await sleep(3000)
  })

  // Widgets: each in its own window at its real size (440 x 560), grouped over the app window.
  const widgetShots = async (ids) => {
    await openTab({ route: '/', title: '' })
    await sleep(3000)
    await scrub(page)
    const bg = (await page.screenshot()).toString('base64')
    const pics = []
    for (const id of ids) {
      const [popup] = await Promise.all([
        context.waitForEvent('page', { timeout: 20_000 }),
        storeCall(page, 'widgetWindows', 'open', id),
      ])
      try {
        await popup.setViewportSize({ width: 440, height: 560 })
        await sleep(4000)
        if (id === 'dict') {
          const input = popup.locator('.dict-search-input').first()
          await input.fill('חסד')
          await input.press('Enter')
          await sleep(5000)
        }
        if (id === 'ruler') {
          const ok = popup.getByText(lang === 'he' ? 'הבנתי, המשך' : /understand|continue/i).first()
          if (await ok.isVisible().catch(() => false)) { await ok.click(); await sleep(1500) }
        }
        await popup.mouse.move(438, 558)
        await scrub(popup)
        pics.push({ id, title: widgetTitle(lang, id), png: (await popup.screenshot()).toString('base64') })
      } finally {
        await storeCall(page, 'widgetWindows', 'close', id).catch(() => {})
        await popup.close().catch(() => {})
      }
    }
    const dark = mode === 'dark', rtl = lang === 'he'
    // two windows side by side, nothing hidden
    const spots = [{ x: 52, y: 22 }, { x: 532, y: 22 }]
    const frames = pics.map((p, i) => {
      const s = spots[rtl ? spots.length - 1 - i : i]
      return `<div class="win" style="left:${s.x}px;top:${s.y}px;z-index:1">
        <div class="bar"><span class="t">${p.title}</span><span class="c">&#xE921;&nbsp;&nbsp;&nbsp;&nbsp;&#xE922;&nbsp;&nbsp;&nbsp;&nbsp;&#xE8BB;</span></div>
        <img src="data:image/png;base64,${p.png}"></div>`
    }).join('')
    const comp = await context.newPage()
    await comp.setContent(`<!doctype html><html dir="${rtl ? 'rtl' : 'ltr'}"><head><style>
      html, body { margin: 0; width: ${VIEW.width}px; height: ${VIEW.height}px; overflow: hidden; font-family: 'Segoe UI', sans-serif; }
      .bg { position: absolute; inset: 0; width: 100%; height: 100%; filter: brightness(${dark ? 0.7 : 0.88}); }
      .win { position: absolute; width: 440px; border: 1px solid ${dark ? '#3a3a3a' : '#c8c8c8'}; border-radius: 8px; overflow: hidden;
        box-shadow: 0 18px 50px rgba(0,0,0,.35), 0 2px 8px rgba(0,0,0,.2); background: ${dark ? '#202020' : '#fff'}; }
      .bar { height: 32px; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; font-size: 12px;
        background: ${dark ? '#2b2b2b' : '#f3f3f3'}; color: ${dark ? '#eee' : '#1a1a1a'}; }
      .c { font-family: 'Segoe Fluent Icons', 'Segoe MDL2 Assets'; font-size: 10px; direction: ltr; opacity: .8; }
      .win img { display: block; width: 440px; height: 560px; }
    </style></head><body><img class="bg" src="data:image/png;base64,${bg}">${frames}</body></html>`, { waitUntil: 'load' })
    await sleep(500)
    return comp
  }
  for (const [name, ids] of [['widgets-study', ['dict', 'calendar']], ['widgets-day', ['zmanim', 'learning']], ['widgets-tools', ['biographies', 'ruler']]]) {
    if (only && !only.includes(name)) continue
    try {
      const comp = await widgetShots(ids)
      await comp.screenshot({ path: path.join(dir, `${name}.png`) })
      await comp.close()
      made++
      log(`  shot ${set}/${name}`)
    } catch (e) { log(`  FAIL ${name}: ${e.message}`) }
  }

  await shot('settings', async () => {
    await openTab({ route: '/settings', title: '' })
    await sleep(3000)
  })

  // The library search last: the library index builds in the background from the start, and the
  // picture waits for it, so the results are complete (no "partial results" bar).
  const partial = [L(lang, 'fullTextSearch', 'overlay.partial'), 'חלקיות', 'Partial search results']
  await shot('search', async () => {
    await openTab({ route: '/search', title: '' })
    await sleep(2000)
    const input = page.locator('input:visible').first()
    await input.click()
    await input.fill('ואהבת לרעך כמוך')
    await page.keyboard.press('Enter')
    await waitFor('search results', () => page.evaluate(() => document.querySelectorAll('mark, .highlight, em').length > 3), 25 * 60_000, 5000)
    const isPartial = () => page.evaluate((ps) => ps.some((p) => document.body.innerText.includes(p)), partial)
    if (await isPartial()) {
      log('  waiting for the library index')
      await waitFor('index complete', async () => !(await isPartial()), 90 * 60_000, 15_000).catch((e) => log(`  ${e.message}`))
      await input.click()
      await page.keyboard.press('Enter')   // search again over the whole index
      await waitFor('search results', () => page.evaluate(() => document.querySelectorAll('mark, .highlight, em').length > 3), 10 * 60_000, 3000)
    }
    await sleep(3000)
  })

  // The smart search's options: prefixes, grammar, spelling variants, inflections, synonyms...
  await shot('search-options', async () => {
    await page.locator(`[title="${L(lang, 'fullTextSearch', 'bar.searchOptions')}"]`).first().click({ timeout: 10_000 })
    await sleep(2000)
  })

  // Narrowing the results by category and book.
  await shot('search-filter', async () => {
    await page.keyboard.press('Escape').catch(() => {})
    await page.getByText(L(lang, 'fullTextSearch', 'bar.filterBooks'), { exact: true }).first().click({ timeout: 10_000 })
    await sleep(2500)
  })

  // The side rail's panel: a page beside the open book - the catalog, then a search.
  const toBook = () => page.evaluate(() => {
    const s = window.__khTest.tabStore
    const t = s.tabs.find((x) => x.route === '/book-view')
    if (t) s.switchTab(t.id)
  })
  await shot('rail-catalog', async () => {
    await page.keyboard.press('Escape').catch(() => {})
    await openBook('בראשית')
    await storeSet(page, 'settings', { navSidePanelRoute: '/books', navSidePanelOpen: true })
    await sleep(4000)
  })
  await shot('rail-search', async () => {
    await storeSet(page, 'settings', { navSidePanelRoute: '/search', navSidePanelOpen: true })
    await sleep(3000)
    const input = page.locator('.nav-side-panel input:visible').first()
    await input.click()
    await input.fill('יהי אור')
    await input.press('Enter')
    await waitFor('panel results', () => page.evaluate(() => document.querySelectorAll('.nav-side-panel mark, .nav-side-panel .highlight, .nav-side-panel em').length > 3), 5 * 60_000, 2000)
    await sleep(2000)
  })
  await storeSet(page, 'settings', { navSidePanelOpen: false }).catch(() => {})

  // Home last: by now it lists the books and files just opened.
  await shot('home', async () => {
    await openTab({ route: '/', title: '' })
    await sleep(3000)
  })

  await context.close()
}

await browser.close()
log(`done: ${made} pictures`)
process.exit(made ? 0 : 1)
