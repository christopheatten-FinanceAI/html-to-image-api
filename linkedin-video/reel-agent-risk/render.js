// Renders reel.html to a 1080x1920 MP4, timed to the voice-over's word alignment.
// Usage:
//   node render.js --align alignment.json --audio voice.mp3 [--out reel.mp4]
//   node render.js --align alignment.json --stills 1,5,9          (preview PNGs, no audio needed)
// alignment.json = Suno lyric alignment: {"words":[{"word":" Your","start_s":0.35,"end_s":0.49}, ...]}
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const FPS = 30, W = 1080, H = 1920;
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// Map each script token to {s,e} by walking normalised characters of the alignment pieces.
function tokenTimes(script, words) {
  const chars = [];   // one entry per normalised char: time
  words.forEach(w => {
    const n = norm(w.word); const span = w.end_s - w.start_s;
    [...n].forEach((c, k) => chars.push({ c, t: w.start_s + span * k / Math.max(1, n.length), e: w.end_s }));
  });
  const toks = script.split(/\s+/); let p = 0;
  return toks.map(tok => {
    const n = norm(tok);
    const start = chars[Math.min(p, chars.length - 1)];
    p += n.length;
    const end = chars[Math.min(p - 1, chars.length - 1)];
    return { s: start.t, e: end.e };
  });
}

(async () => {
  const align = JSON.parse(fs.readFileSync(arg('align'), 'utf8'));
  const audio = arg('audio');
  const dur = audio
    ? +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', audio]).toString().trim()
    : align.words[align.words.length - 1].end_s + 1;
  const DUR = Math.max(dur, align.words[align.words.length - 1].end_s + 0.9);

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.goto('file://' + path.join(__dirname, 'reel.html'));
  await page.evaluate(() => document.fonts.ready);
  const script = await page.evaluate(() => SCRIPT);
  const times = tokenTimes(script, align.words);
  if (times.length !== script.split(/\s+/).length) throw new Error('token mismatch');
  await page.evaluate(([w, d]) => window.setTimings(w, d), [times, DUR]);

  const frames = fs.mkdtempSync(path.join(process.env.FRAMES_DIR || os.tmpdir(), 'reel-'));
  const stills = arg('stills');
  if (stills) {
    for (const t of stills.split(',')) {
      await page.evaluate(x => window.seek(x), +t);
      await page.screenshot({ path: path.join(frames, `still-${t}.png`) });
    }
    console.log(frames);
    return browser.close();
  }

  const total = Math.ceil(FPS * DUR);
  for (let i = 0; i < total; i++) {
    await page.evaluate(x => window.seek(x), i / FPS);
    await page.screenshot({ path: path.join(frames, String(i).padStart(5, '0') + '.png') });
  }
  await browser.close();
  const out = arg('out', path.join(__dirname, 'agent-risk-reel.mp4'));
  const a = audio ? ['-i', audio] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'];
  execFileSync('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(frames, '%05d.png'), ...a,
    '-filter_complex', '[1:a]highpass=f=80,loudnorm=I=-14:TP=-1.5,apad[a]', '-map', '0:v', '-map', '[a]', '-shortest',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', out], { stdio: 'inherit' });
  fs.rmSync(frames, { recursive: true, force: true });
  console.log('wrote', out);
})();
