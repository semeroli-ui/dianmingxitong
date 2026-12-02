/**
 * 纯 Node 的 MP3 截帧工具（无第三方依赖）
 *
 * 用途：把 CC 授权的完整曲目截成适合循环播放的短片段，减小仓库与首屏体积。
 * 原理：MP3 是「帧」的序列，按帧头里的 bitrate/samplerate 算出每帧字节数，
 *       保留开头 N 秒的完整帧，丢弃 ID3v2 标签。
 *
 * 用法：
 *   node tools/trim-mp3.mjs <输入.mp3> <输出.mp3> [秒数]
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const SAMPLE_RATES = {
  3: [44100, 48000, 32000, 0], // MPEG 1
  2: [22050, 24000, 16000, 0], // MPEG 2
  0: [11025, 12000, 8000, 0],  // MPEG 2.5
};

function skipId3(buf) {
  if (buf.length >= 10 && buf.toString("latin1", 0, 3) === "ID3") {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) |
                 ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const hasFooter = (buf[5] & 0x10) !== 0;
    return 10 + size + (hasFooter ? 10 : 0);
  }
  return 0;
}

/** 解析位于 offset 的帧头；不合法返回 null */
function parseFrame(buf, off) {
  if (off + 4 > buf.length) return null;
  if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) return null;

  const verBits = (buf[off + 1] >> 3) & 0x03; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5, 1=保留
  const layerBits = (buf[off + 1] >> 1) & 0x03; // 1=Layer3
  if (verBits === 1 || layerBits !== 1) return null;

  const brIdx = (buf[off + 2] >> 4) & 0x0f;
  const srIdx = (buf[off + 2] >> 2) & 0x03;
  const padding = (buf[off + 2] >> 1) & 0x01;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return null;

  const table = verBits === 3 ? BITRATES_V1_L3 : BITRATES_V2_L3;
  const bitrate = table[brIdx] * 1000;
  const sampleRate = SAMPLE_RATES[verBits][srIdx];
  if (!bitrate || !sampleRate) return null;

  const samplesPerFrame = 1152;
  const frameLen = Math.floor((verBits === 3 ? 144 : 72) * bitrate / sampleRate) + padding;
  if (frameLen < 24) return null;

  return { frameLen, bitrate, sampleRate, samplesPerFrame, version: verBits };
}

function main() {
  const [inPath, outPath, secArg] = process.argv.slice(2);
  if (!inPath || !outPath) {
    console.error("用法: node tools/trim-mp3.mjs <输入.mp3> <输出.mp3> [秒数=30]");
    process.exit(1);
  }
  const seconds = parseFloat(secArg || "30");

  const buf = readFileSync(inPath);
  let off = skipId3(buf);

  // 对齐到第一个合法帧
  let start = -1;
  let first = null;
  for (let i = off; i < Math.min(buf.length - 4, off + 200000); i++) {
    const f = parseFrame(buf, i);
    if (f) {
      // 要求紧接着还有一帧，避免误判同步字
      const n = parseFrame(buf, i + f.frameLen);
      if (n) { start = i; first = f; break; }
    }
  }
  if (start < 0) {
    console.error("未找到 MP3 帧，可能不是有效的 MP3 文件");
    process.exit(2);
  }

  const targetSamples = seconds * first.sampleRate;
  let samples = 0;
  let pos = start;
  let frames = 0;

  while (pos < buf.length) {
    const f = parseFrame(buf, pos);
    if (!f) break;                       // 遇到坏帧/尾部标签就停
    if (pos + f.frameLen > buf.length) break; // 最后一帧不完整
    if (samples >= targetSamples) break;
    samples += f.samplesPerFrame;
    frames++;
    pos += f.frameLen;
  }

  const out = buf.subarray(start, pos);

  // 回读校验：从第 0 字节逐帧走到底，帧链必须严丝合缝地落在文件末尾
  let p = 0, n = 0;
  while (p < out.length) {
    const f = parseFrame(out, p);
    if (!f) throw new Error(`截取结果在 ${p} 字节处帧头损坏`);
    p += f.frameLen;
    n++;
    if (p > out.length) throw new Error(`截取结果在 ${n} 帧处越界`);
  }
  if (p !== out.length) throw new Error("帧链未对齐文件末尾");
  if (n !== frames) throw new Error(`帧数不一致：写入 ${frames}，回读 ${n}`);

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, out);

  const dur = samples / first.sampleRate;
  console.log(
    `${inPath}  →  ${outPath}\n` +
    `  ${first.bitrate / 1000}kbps ${first.sampleRate}Hz ` +
    `截取 ${frames} 帧 / ${dur.toFixed(2)} 秒 / ${(out.length / 1024).toFixed(0)} KB ` +
    `（原 ${(buf.length / 1024).toFixed(0)} KB）  ✓ 帧链校验通过`
  );
}

main();
