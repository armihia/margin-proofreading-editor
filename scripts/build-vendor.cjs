const {copyFileSync, mkdirSync} = require("node:fs");
const {join, resolve} = require("node:path");
const {buildSync} = require("esbuild");

const root = resolve(__dirname, "..");
const output = join(root, "proofreader", "static", "vendor");
mkdirSync(output, {recursive: true});
copyFileSync(join(root, "node_modules", "diff", "dist", "diff.js"), join(output, "diff.js"));
copyFileSync(join(root, "node_modules", "diff", "LICENSE"), join(output, "diff.LICENSE"));

// 浏览器通过全局变量使用解析器，Node.js 测试通过 require 读取同一个构建产物。
buildSync({
  entryPoints: [join(__dirname, "latex-parser-entry.mjs")],
  bundle: true,
  format: "iife",
  globalName: "LatexParser",
  minify: true,
  footer: {js: 'if (typeof module === "object" && module.exports) module.exports = LatexParser;'},
  outfile: join(output, "latex-parser.js")
});
