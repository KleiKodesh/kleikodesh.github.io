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
// The CSS viewport of a wide desktop window; pictures come out 1.5x for sharp text.
const VIEW = { width: 1280, height: 800 }
const SCALE = 1.5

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

// A real-looking PDF book for the PDF viewer picture: the first chapters of the open book
// (from the library, through the app's own service), typeset by Chromium. HebrewBooks will not
// serve downloads to CI machines.
let samplePdf = null
async function makeSamplePdf(page) {
  try {
    const lines = await page.evaluate(async () => {
      const s = window.__khTest.tabStore
      const bookId = s.tabs.find((t) => t.id === s.activeTabId)?.bookId
      const r = await window.__khTest.serviceCall('getLinesByIndexes', { bookId, lineIndexes: [...Array(140).keys()], versionId: 0 })
      return (r.rows ?? r.Rows ?? []).map((x) => x.content ?? x.Content ?? '')
    })
    if (lines.length < 10) throw new Error(`only ${lines.length} lines`)
    const html = `<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><style>
      @page { size: A4; margin: 22mm 18mm; }
      body { font-family: 'David', 'Frank Ruehl CLM', 'Times New Roman', serif; font-size: 15pt; line-height: 1.55; text-align: justify; column-count: 2; column-gap: 9mm; column-rule: 0.5pt solid #999; }
      h1, h2, h3 { column-span: all; text-align: center; font-weight: bold; margin: 0.3em 0; }
      h1 { font-size: 34pt; } h2 { font-size: 20pt; } h3 { font-size: 16pt; }
      p { margin: 0 0 0.2em; }
    </style></head><body>${lines.map((l) => (/^\s*<h\d/.test(l) ? l : `<p>${l}</p>`)).join('\n')}</body></html>`
    const pdfPage = await page.context().newPage()
    await pdfPage.setContent(html, { waitUntil: 'load' })
    const file = path.join(process.env.USERPROFILE || path.dirname(out), 'Documents', 'שיעורים', 'בראשית.pdf')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    await pdfPage.pdf({ path: file, format: 'A4', printBackground: true })
    await pdfPage.close()
    log(`  sample PDF: ${lines.length} lines -> ${file}`)
    return file
  } catch (e) {
    log(`  sample PDF failed: ${e.message}`)
    return null
  }
}

const browser = await chromium.launch()
let made = 0

for (const set of sets) {
  const [lang, mode] = set.split('-')
  const dir = path.join(out, lang, mode)
  fs.mkdirSync(dir, { recursive: true })
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE, locale: lang === 'he' ? 'he-IL' : 'en-US' })
  // Every load: language, theme, and the first-run wizard already done.
  await context.addInitScript(([lang, mode]) => {
    localStorage.setItem('uiLanguage', lang)
    localStorage.setItem('kitvei-hakodesh.app.setupDone', 'true')
    localStorage.setItem('kitvei-hakodesh.app.termsAccepted', 'true')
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
  const snap = async (name) => {
    await sleep(1200) // transitions, fonts, lazy pictures
    await page.mouse.move(VIEW.width - 2, VIEW.height - 2) // no hover leftovers
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
    made++
    log(`  shot ${set}/${name}`)
  }
  const shot = async (name, fn) => {
    if (only && !only.includes(name)) return
    try { await fn(); await snap(name) } catch (e) {
      log(`  FAIL ${name}: ${e.message}`)
      try { await page.screenshot({ path: path.join(dir, `_failed-${name}.png`) }) } catch { /* ignore */ }
    }
  }

  await shot('catalog', async () => {
    await openTab({ route: '/books', title: '' })
    await sleep(3000)
  })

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

  await shot('book', async () => {
    await openBook('בראשית')
    if (!samplePdf) samplePdf = await makeSamplePdf(page)
  })

  // The same book with the side commentary panel (Ctrl+Shift+J) and a verse picked.
  await shot('book-commentary', async () => {
    await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('side'))
    await sleep(3000)
    await page.locator('text=/פרק א/').first().click({ timeout: 10_000 }).catch(() => {})
    await page.keyboard.press('ArrowDown').catch(() => {})
    await sleep(4000)
  })

  await shot('search', async () => {
    await openTab({ route: '/search', title: '' })
    await sleep(2000)
    const input = page.locator('input:visible').first()
    await input.click()
    await input.fill('ואהבת לרעך כמוך')
    await page.keyboard.press('Enter')
    // A first search may build the index: give it time.
    await waitFor('search results', () => page.evaluate(() => document.querySelectorAll('mark, .highlight, em').length > 3), 25 * 60_000, 5000)
  })

  await shot('hebrewbooks', async () => {
    await openTab({ route: '/hebrewbooks', title: '' })
    await sleep(3000)
    const input = page.locator('input:visible').first()
    await input.fill('שולחן ערוך')
    await page.keyboard.press('Enter')
    await sleep(6000)
  })

  // A real book in the PDF viewer: the sample PDF typeset from the library (makeSamplePdf).
  await shot('pdf', async () => {
    if (!samplePdf) throw new Error('no sample PDF')
    const id = await page.evaluate((p) => window.__khTest.openLocalFile(p), samplePdf)
    if (!id) throw new Error('openLocalFile gave no tab')
    await waitFor('pdf drawn', () => page.evaluate(() => [...document.querySelectorAll('.pdfViewer .page canvas')].some((c) => c.width > 0)), 90_000, 1000)
    await sleep(4000)
  })

  await shot('filesearch', async () => {
    await openTab({ route: '/file-search', title: '' })
    await sleep(3000)
    const input = page.locator('input:visible').first()
    await input.fill('שיעור')
    await sleep(8000)
  })

  await shot('websites', async () => {
    await openTab({ route: '/websites', title: '' })
    await sleep(4000)
  })

  const widget = async (id, after) => {
    await openTab({ route: '/widget', title: widgetTitle(lang, id), widgetId: id })
    await sleep(4000)
    if (after) await after()
  }
  await shot('widget-dict', () => widget('dict', async () => {
    const input = page.locator('.dict-search-input:visible').first()
    await input.fill('חסד')
    await page.keyboard.press('Enter')
    await sleep(5000)
  }))
  await shot('widget-calendar', () => widget('calendar'))
  await shot('widget-ruler', () => widget('ruler', async () => {
    const ok = page.getByText(lang === 'he' ? 'הבנתי, המשך' : /understand|continue/i).first()
    if (await ok.isVisible().catch(() => false)) { await ok.click(); await sleep(1500) }
  }))
  await shot('widget-biographies', () => widget('biographies'))
  await shot('widget-learning', () => widget('learning'))
  await shot('widget-zmanim', () => widget('zmanim'))

  if (docx) await shot('docx', async () => {
    const name = path.basename(docx)
    await openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: docx })
    await waitFor('docx shown', () => page.evaluate(() => document.querySelector('.fast-doc-view-main, .fast-doc-view-scroller') !== null), 90_000)
    await sleep(8000) // the cover page, drawn
  })

  await shot('settings', async () => {
    await openTab({ route: '/settings', title: '' })
    await sleep(3000)
  })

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
