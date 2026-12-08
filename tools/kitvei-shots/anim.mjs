// The film as moving pictures, for visitors whose network will not play video:
// one animated WebP per chapter, already at the film's speed, in videos/kitvei/<set>/<i>.webp.
// node anim.mjs <videos/kitvei dir> [ffmpeg]
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const dir = process.argv[2] || 'videos/kitvei'
const ffmpeg = process.argv[3] || 'ffmpeg'
const SPEED = 1.25   // as on the site (script.js)
for (const json of fs.readdirSync(dir).filter((f) => /^[a-z]+-[a-z]+\.json$/.test(f))) {
  const set = path.basename(json, '.json')
  const film = path.join(dir, `${set}.mp4`)
  if (!fs.existsSync(film)) continue
  const chapters = JSON.parse(fs.readFileSync(path.join(dir, json), 'utf8'))
  const length = +execFileSync(ffmpeg.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', film]).toString().trim()
  const out = path.join(dir, set)
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true })
  let total = 0
  chapters.forEach((c, i) => {
    const to = i + 1 < chapters.length ? chapters[i + 1].t : length
    if (to - c.t < 0.2) return
    const file = path.join(out, `${i}.webp`)
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', String(c.t), '-to', String(to), '-i', film,
      '-vf', `setpts=PTS/${SPEED},fps=10,scale=800:-2:flags=lanczos`,
      '-c:v', 'libwebp_anim', '-quality', '50', '-compression_level', '6', '-loop', '0', '-an', file])
    total += fs.statSync(file).size
  })
  console.log(`${set}: ${chapters.length} chapters, ${(total / 1e6).toFixed(1)} MB`)
}
