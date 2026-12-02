import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outputDir = join(root, 'artifacts', 'demo-video');
const voiceDir = join(outputDir, 'voice-full');
const qaDir = join(outputDir, 'qa');
const manifestPath = join(outputDir, 'demo-manifest.json');
const baseVideo = join(outputDir, '城建设施健康平台-完整功能演示-导航母版.mp4');
const finalVideo = join(outputDir, '城建设施健康平台-完整功能演示-6至8分钟-1080P-配音字幕导航版.mp4');
const audioPath = join(outputDir, '完整功能演示旁白音轨.m4a');
const srtPath = join(outputDir, '完整功能演示字幕.srt');
const assPath = join(outputDir, '完整功能演示字幕.ass');
const cuesPath = join(outputDir, '完整功能演示字幕时间轴.json');
const voice = process.env.DEMO_VOICE || 'zh-CN-YunyangNeural';
const rate = process.env.DEMO_VOICE_RATE || '+0%';
const pitch = process.env.DEMO_VOICE_PITCH || '-2Hz';
const edgeTts = process.env.EDGE_TTS_PATH || 'edge-tts';

mkdirSync(voiceDir, { recursive: true });
mkdirSync(qaDir, { recursive: true });
assert.ok(existsSync(baseVideo), '未找到导航母版，请先运行 node scripts/demo-video.mjs');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const lines = manifest.segments.flatMap(segment => segment.beats.map(item => ({ ...item, segment: segment.id }))).sort((a, b) => a.start - b.start);

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolvePromise() : reject(new Error(`${command} 退出码 ${code}`)));
  });
}

function probeDuration(path) {
  const result = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const duration = Number(result.stdout.trim());
  assert.ok(Number.isFinite(duration) && duration > 0, `无法读取音视频时长：${path}`);
  return duration;
}

function timestamp(seconds) {
  const total = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const secs = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function assTimestamp(seconds) {
  const centiseconds = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(centiseconds / 360_000);
  const minutes = Math.floor((centiseconds % 360_000) / 6000);
  const secs = Math.floor((centiseconds % 6000) / 100);
  const fraction = centiseconds % 100;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(fraction).padStart(2, '0')}`;
}

function parseTimestamp(value) {
  const match = value.trim().match(/(?:(\d+):)?(\d{2}):(\d{2})[,.](\d{1,3})/);
  assert.ok(match, `无法解析字幕时间：${value}`);
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number(match[4].padEnd(3, '0'));
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

function parseSrt(text) {
  return text.replace(/^\uFEFF/, '').trim().split(/\r?\n\r?\n/).filter(Boolean).map(block => {
    const rows = block.split(/\r?\n/);
    assert.ok(rows.length >= 3, `字幕格式异常：${block}`);
    const [start, end] = rows[1].split(' --> ');
    return { start: parseTimestamp(start), end: parseTimestamp(end), text: rows.slice(2).join('\n').trim() };
  });
}

function splitSubtitles(text, limit = 28) {
  const clean = text.replace(/\r?\n/g, ' ').trim();
  const clauses = clean.match(/[^，。；！？]+[，。；！？]?/g) || [clean];
  const parts = [];
  let current = '';
  for (const clause of clauses) {
    if (current && current.length + clause.length > limit) {
      parts.push(current);
      current = '';
    }
    current += clause;
  }
  if (current) parts.push(current);
  return parts.flatMap(part => {
    if (part.length <= limit) return [part];
    const chunks = [];
    for (let index = 0; index < part.length; index += limit) chunks.push(part.slice(index, index + limit));
    return chunks;
  });
}

function assEscape(text) {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\r?\n/g, '\\N');
}

for (let index = 0; index < lines.length; index += 1) {
  const line = lines[index];
  const slot = line.end - line.start - 0.28;
  assert.ok(slot >= 2.5, `旁白时间槽过短：${line.id}`);
  const hash = createHash('sha1').update(`${voice}|${rate}|${pitch}|${line.narration}`).digest('hex').slice(0, 10);
  line.audioPath = join(voiceDir, `${line.id}-${hash}.mp3`);
  line.sourceSrtPath = join(voiceDir, `${line.id}-${hash}.srt`);
  if (!existsSync(line.audioPath) || !existsSync(line.sourceSrtPath)) {
    console.log(`合成旁白 ${index + 1}/${lines.length}: ${line.narration}`);
    await execFileAsync(edgeTts, [
      `--voice=${voice}`,
      `--rate=${rate}`,
      `--pitch=${pitch}`,
      '--text', line.narration,
      '--write-media', line.audioPath,
      '--write-subtitles', line.sourceSrtPath,
      '--no-progress'
    ], { cwd: root, windowsHide: true });
  } else {
    console.log(`复用旁白 ${index + 1}/${lines.length}: ${line.id}`);
  }
  line.sourceDuration = probeDuration(line.audioPath);
  line.delay = 0.14;
  line.tempo = Math.max(1, line.sourceDuration / slot);
  assert.ok(line.tempo <= 1.28, `旁白过长，无法自然放入时间段：${line.id} (${line.tempo.toFixed(2)}x)`);
  line.duration = line.sourceDuration / line.tempo;
  line.audioEnd = line.start + line.delay + line.duration;
  assert.ok(line.audioEnd <= line.end + 0.03, `旁白越过动作节点：${line.id}`);
  const sourceCues = parseSrt(readFileSync(line.sourceSrtPath, 'utf8'));
  assert.ok(sourceCues.length > 0, `旁白缺少句子时间轴：${line.id}`);
  line.cues = [];
  for (const cue of sourceCues) {
    const parts = splitSubtitles(cue.text);
    const totalWeight = parts.reduce((sum, part) => sum + part.length, 0);
    const cueStart = line.start + line.delay + cue.start / line.tempo;
    const cueEnd = line.start + line.delay + cue.end / line.tempo;
    let cursor = cueStart;
    parts.forEach((part, partIndex) => {
      const end = partIndex === parts.length - 1 ? cueEnd : cursor + (cueEnd - cueStart) * part.length / totalWeight;
      line.cues.push({ start: cursor, end: Math.max(cursor + 0.32, end - 0.025), text: part, segment: line.segment, beat: line.id });
      cursor = end;
    });
  }
}

const mergedCues = [];
for (const cue of lines.flatMap(line => line.cues).sort((a, b) => a.start - b.start)) {
  const previous = mergedCues.at(-1);
  if (previous && previous.beat === cue.beat && cue.text.length < 4) {
    previous.text += cue.text;
    previous.end = Math.max(previous.end, cue.end);
  } else {
    mergedCues.push({ ...cue });
  }
}
const subtitleCues = mergedCues;
assert.ok(subtitleCues.every(cue => cue.text.length >= 4), `字幕存在孤立短句：${JSON.stringify(subtitleCues.filter(cue => cue.text.length < 4))}`);
for (let index = 1; index < subtitleCues.length; index += 1) {
  assert.ok(subtitleCues[index].start >= subtitleCues[index - 1].end - 0.03, `字幕时间轴重叠：${subtitleCues[index - 1].text} / ${subtitleCues[index].text}`);
}
assert.ok(subtitleCues.every(cue => cue.start >= 0 && cue.end <= manifest.duration + 0.05), '字幕超出视频范围');
assert.ok(subtitleCues.some(cue => cue.text.includes('不构成正式安全鉴定')), `字幕缺少原型边界声明：${JSON.stringify(subtitleCues.slice(-4))}`);

const srt = subtitleCues.map((cue, index) => `${index + 1}\n${timestamp(cue.start)} --> ${timestamp(cue.end)}\n${cue.text}\n`).join('\n');
writeFileSync(srtPath, srt, 'utf8');
await copyFile(srtPath, join(outputDir, '功能演示字幕-完整版.srt'));
writeFileSync(cuesPath, JSON.stringify(subtitleCues, null, 2), 'utf8');

const ass = [
  '[Script Info]',
  'ScriptType: v4.00+',
  'PlayResX: 1920',
  'PlayResY: 1080',
  'WrapStyle: 0',
  'ScaledBorderAndShadow: yes',
  'YCbCr Matrix: TV.709',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Narration,Microsoft YaHei,42,&H00000000,&H00000000,&H00FFFFFF,&H80FFFFFF,-1,0,0,0,100,100,0,0,3,0,0,2,150,150,42,1',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ...subtitleCues.map(cue => `Dialogue: 0,${assTimestamp(cue.start)},${assTimestamp(cue.end)},Narration,,0,0,0,,${assEscape(cue.text)}`),
  ''
].join('\n');
writeFileSync(assPath, ass, 'utf8');

const audioInputs = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-t', manifest.duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo'];
for (const line of lines) audioInputs.push('-i', line.audioPath);
const audioFilters = ['[0:a]volume=0[base]'];
lines.forEach((line, index) => {
  const tempo = line.tempo > 1.001 ? `,atempo=${line.tempo.toFixed(5)}` : '';
  const delay = Math.round((line.start + line.delay) * 1000);
  audioFilters.push(`[${index + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${tempo},adelay=${delay}|${delay}[a${index}]`);
});
audioFilters.push(`[base]${lines.map((_, index) => `[a${index}]`).join('')}amix=inputs=${lines.length + 1}:duration=longest:dropout_transition=0:normalize=0,highpass=f=70,lowpass=f=15000,loudnorm=I=-16:TP=-1.5:LRA=7,aresample=48000,alimiter=limit=0.95,afade=t=in:st=0:d=0.25,afade=t=out:st=${Math.max(0, manifest.duration - 0.55).toFixed(3)}:d=0.55,atrim=0:${manifest.duration.toFixed(3)},asetpts=N/SR/TB[vo]`);

console.log('合成中文旁白音轨…');
await run('ffmpeg', [
  ...audioInputs,
  '-filter_complex', audioFilters.join(';'),
  '-map', '[vo]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', audioPath
]);

const subtitleFilterPath = relative(root, assPath).split(sep).join('/');
console.log('合成配音、字幕与导航成片…');
await run('ffmpeg', [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-i', baseVideo,
  '-i', audioPath,
  '-filter_complex', `[0:v]ass=${subtitleFilterPath}[v]`,
  '-map', '[v]', '-map', '1:a:0',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-r', '30', '-pix_fmt', 'yuv420p',
  '-c:a', 'copy', '-movflags', '+faststart',
  '-metadata', 'title=城建设施健康平台完整功能演示（1080P 配音字幕导航版）',
  '-metadata', 'comment=本地演示原型；无人机飞行与评估结果为模拟或规则辅助内容，不构成正式安全鉴定。',
  finalVideo
]);

await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '2', '-i', baseVideo, '-frames:v', '1', '-q:v', '2', join(outputDir, '完整功能演示封面.jpg')]);

const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels', '-of', 'json', finalVideo], { encoding: 'utf8' });
assert.equal(probe.status, 0, probe.stderr);
const info = JSON.parse(probe.stdout);
const video = info.streams.find(stream => stream.codec_type === 'video');
const audio = info.streams.find(stream => stream.codec_type === 'audio');
assert.equal(video.codec_name, 'h264');
assert.equal(video.width, 1920);
assert.equal(video.height, 1080);
assert.equal(video.r_frame_rate, '30/1');
assert.equal(audio.codec_name, 'aac');
assert.equal(audio.sample_rate, '48000');
assert.equal(audio.channels, 2);
assert.ok(Math.abs(Number(info.format.duration) - manifest.duration) < 0.25, '音视频时长不一致');
assert.ok(Number(info.format.size) > 20_000_000, '成片文件异常');
assert.ok(Number(info.format.duration) >= 300 && Number(info.format.duration) <= 480, '成片时长不在 5–8 分钟范围');

const volumeResult = spawnSync('ffmpeg', ['-hide_banner', '-i', finalVideo, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
assert.equal(volumeResult.status, 0, volumeResult.stderr);
const volumeText = volumeResult.stderr;
const meanVolume = Number(volumeText.match(/mean_volume:\s*(-?[\d.]+)\s*dB/)?.[1]);
const maxVolume = Number(volumeText.match(/max_volume:\s*(-?[\d.]+)\s*dB/)?.[1]);
assert.ok(Number.isFinite(meanVolume) && meanVolume > -40, '旁白音量过低或为空');
assert.ok(Number.isFinite(maxVolume) && maxVolume <= 0, '旁白音量异常');

const report = {
  finalVideo,
  cover: join(outputDir, '完整功能演示封面.jpg'),
  audioPath,
  srtPath,
  assPath,
  cuesPath,
  duration: Number(info.format.duration),
  size: Number(info.format.size),
  width: video.width,
  height: video.height,
  fps: video.r_frame_rate,
  narrationLines: lines.length,
  subtitleCues: subtitleCues.length,
  meanVolumeDb: meanVolume,
  maxVolumeDb: maxVolume,
  chapters: manifest.chapters,
  segments: manifest.segments.map(segment => ({ id: segment.id, start: segment.start, duration: segment.duration, chapter: manifest.chapters[segment.chapter], beats: segment.beats.length }))
};
writeFileSync(join(qaDir, 'final-video-report.json'), JSON.stringify(report, null, 2), 'utf8');
writeFileSync(join(qaDir, 'audio-volume-check.txt'), volumeText, 'utf8');
console.log(JSON.stringify(report, null, 2));
