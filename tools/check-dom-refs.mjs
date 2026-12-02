/**
 * 静态检查：脚本里通过 id 取用的元素，在对应 HTML 中是否真的存在。
 * 能抓出「改了 HTML 忘了同步 JS」这类只在运行时才炸的问题。
 *
 * 用法：node tools/check-dom-refs.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const PAIRS = [
  ["app.html", ["app.js"]],
  ["admin.html", ["admin.js"]],
  ["index.html", ["landing.js"]],
];

let problems = 0;

for (const [htmlFile, jsFiles] of PAIRS) {
  const html = readFileSync(join(ROOT, htmlFile), "utf8");
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));

  const refs = new Set();
  for (const jsFile of jsFiles) {
    const js = readFileSync(join(ROOT, jsFile), "utf8");
    // $("xxx") 与 getElementById("xxx") 两种写法
    for (const m of js.matchAll(/\$\(\s*"([^"]+)"\s*\)/g)) refs.add(m[1]);
    for (const m of js.matchAll(/getElementById\(\s*"([^"]+)"\s*\)/g)) refs.add(m[1]);
  }

  const missing = [...refs].filter(id => !htmlIds.has(id));
  const status = missing.length ? "✗" : "✓";
  console.log(`${status} ${htmlFile} ← ${jsFiles.join(", ")}  （引用 ${refs.size} 个 id）`);
  if (missing.length) {
    problems += missing.length;
    for (const id of missing) console.log(`    缺失: #${id}`);
  }
}

// 反向检查：HTML 里声明了 id 但没人用，只做提示，不算错
console.log(problems ? `\n共 ${problems} 处缺失，需要修` : "\n全部对得上");
process.exit(problems ? 1 : 0);
