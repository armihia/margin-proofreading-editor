const test = require("node:test");
const assert = require("node:assert/strict");
const Comparison = require("../proofreader/static/comparison.js");

function reconstruct(segments) {
  const old = [], revised = [];
  for (const part of segments) {
    if (part.type === "equal") {old.push(...part.tokens); revised.push(...part.tokens);}
    else if (part.type === "delete") old.push(...part.tokens);
    else if (part.type === "insert") revised.push(...part.tokens);
    else {old.push(...part.deleted); revised.push(...part.inserted);}
  }
  return [old.join(""), revised.join("")];
}

function editCost(segments) {
  return segments.reduce((cost, part) => cost + (part.type === "equal" ? 0 : part.type === "modify" ? part.deleted.length + part.inserted.length : part.tokens.length), 0);
}

function shortestCost(before, after) {
  const old = Comparison.tokenize(before), revised = Comparison.tokenize(after);
  let row = Array.from({length: revised.length + 1}, (_, index) => index);
  for (let i = 1; i <= old.length; i++) {
    const next = [i];
    for (let j = 1; j <= revised.length; j++) next[j] = old[i - 1] === revised[j - 1] ? row[j - 1] : Math.min(row[j] + 1, next[j - 1] + 1);
    row = next;
  }
  return row.at(-1);
}

test("词级修改保持两边全部原文，并且编辑量达到最小", () => {
  const cases = [
    ["The model stores long-term memories.", "The agent retains long-term memories."],
    ["A A B. A C.", "A B. A A C."],
    ["段落一。\n\n段落二，标点。", "段落一！\n段落二，更新标点。"],
    ["$p<.001$ and \\textbf{memory}.", "$p<.01$ and \\emph{memory}."],
    ["", "new"], ["old", ""], [" ", "\n\n"],
  ];
  for (let index = 0; index < 45; index++) {
    const words = ["memory", "agent", "recall", ",", ".", " "];
    cases.push([Array.from({length: 18}, (_, i) => words[(i * 7 + index) % words.length]).join(""), Array.from({length: 16}, (_, i) => words[(i * 11 + index * 3) % words.length]).join("")]);
  }
  for (const [before, after] of cases) {
    const parts = Comparison.compare(before, after);
    assert.deepEqual(reconstruct(parts), [before, after]);
    assert.equal(editCost(parts), shortestCost(before, after));
  }
});

test("大量修改超过旧预算后仍保留文中相同词语", () => {
  const before = Array.from({length: 1400}, (_, i) => `original${i} shared${i}.`).join(" ");
  const after = Array.from({length: 1400}, (_, i) => `changed${i} shared${i}.`).join(" ");
  const parts = Comparison.compare(before, after);
  assert.deepEqual(reconstruct(parts), [before, after]);
  assert.equal(editCost(parts), 2800);
  const common = parts.filter(part => part.type === "equal").map(part => part.tokens.join("")).join("");
  assert.ok(common.includes("shared700"));
  assert.ok(common.includes("shared1399"));
});

test("分句保留小数、缩写、公式，空行仍建立边界", () => {
  const text = "Dr. Smith uses Eq. 2 with p=0.001. The score is 95.83%. We use $p<.001$ here.\n\nNext sentence.";
  assert.deepEqual(Comparison.sentenceRanges(text).map(item => text.slice(item.start, item.end)), [
    "Dr. Smith uses Eq. 2 with p=0.001.", "The score is 95.83%.", "We use $p<.001$ here.", "Next sentence.",
  ]);
});

test("句子滚动锚点保持顺序，不依赖段落字数比例", () => {
  const before = "First sentence. Second sentence. Third sentence.";
  const after = "First sentence. Second revised sentence. Third sentence.";
  let oldOffset = 0, newOffset = 0, resultOffset = 0;
  const alignment = [];
  for (const part of Comparison.compare(before, after)) {
    if (part.type === "equal") for (const token of part.tokens) {
      alignment.push({type: "equal", oldStart: oldOffset, oldEnd: oldOffset + token.length, newStart: newOffset, newEnd: newOffset + token.length, resultStart: resultOffset, resultEnd: resultOffset + token.length});
      oldOffset += token.length;newOffset += token.length;resultOffset += token.length;
    }
    else if (part.type === "insert") {alignment.push({type: "insert", oldStart: oldOffset, oldEnd: oldOffset, newStart: newOffset, newEnd: newOffset + part.tokens.join("").length, resultStart: resultOffset, resultEnd: resultOffset + part.tokens.join("").length});newOffset += part.tokens.join("").length;resultOffset += part.tokens.join("").length;}
  }
  const points = Comparison.sentenceSyncPoints(before, after, alignment);
  assert.ok(points.some(point => point.oldOffset === before.indexOf("Third") && point.newOffset === after.indexOf("Third")));
  assert.ok(points.some(point => point.oldOffset === before.indexOf("Second") && point.newOffset === after.indexOf("Second")));
  assert.ok(points.every((point, index) => !index || point.resultOffset >= points[index - 1].resultOffset));
});

const selectionBefore = "The old model is very accurate.", selectionAfter = "The model is accurate.";
const selectionAlignment = [
  {type: "equal", oldStart: 0, oldEnd: 4, newStart: 0, newEnd: 4, resultStart: 0, resultEnd: 4},
  {type: "delete", oldStart: 4, oldEnd: 8, newStart: 4, newEnd: 4, resultStart: 4, resultEnd: 8},
  {type: "equal", oldStart: 8, oldEnd: 17, newStart: 4, newEnd: 13, resultStart: 8, resultEnd: 17},
  {type: "delete", oldStart: 17, oldEnd: 22, newStart: 13, newEnd: 13, resultStart: 17, resultEnd: 22},
  {type: "equal", oldStart: 22, oldEnd: 31, newStart: 13, newEnd: 22, resultStart: 22, resultEnd: 31},
];

test("比较文段整段选中时，原文中的删除词也属于连续对应范围", () => {
  const mapping = Comparison.mapContinuousSelection(selectionAlignment, {start: 0, end: selectionAfter.length}, "new", "old", selectionAfter, selectionBefore);
  assert.deepEqual(mapping, {exact: [], probable: [{start: 0, end: selectionBefore.length}]});
  const reverse = Comparison.mapContinuousSelection(selectionAlignment, {start: 0, end: selectionBefore.length}, "old", "new", selectionBefore, selectionAfter);
  assert.deepEqual(reverse, {exact: [], probable: [{start: 0, end: selectionAfter.length}]});
});

test("连续对应范围不扩展到未选中的标题、标签或后续文段", () => {
  const header = "\\section{Conclusion}\n\\label{sec:conclusion}\n\n", tail = "\n\nUnselected tail.";
  const alignment = [{type: "delete", oldStart: 0, oldEnd: header.length, newStart: 0, newEnd: 0, resultStart: 0, resultEnd: header.length}, ...selectionAlignment.map(entry => ({...entry, oldStart: entry.oldStart + header.length, oldEnd: entry.oldEnd + header.length, resultStart: entry.resultStart + header.length, resultEnd: entry.resultEnd + header.length})), {type: "equal", oldStart: header.length + selectionBefore.length, oldEnd: header.length + selectionBefore.length + tail.length, newStart: selectionAfter.length, newEnd: selectionAfter.length + tail.length, resultStart: header.length + selectionBefore.length, resultEnd: header.length + selectionBefore.length + tail.length}];
  const mapping = Comparison.mapContinuousSelection(alignment, {start: 0, end: selectionAfter.length}, "new", "old", selectionAfter + tail, header + selectionBefore + tail);
  assert.deepEqual(mapping.probable, [{start: header.length, end: header.length + selectionBefore.length}]);
});

test("单词内部的局部选区仍按字符精确映射", () => {
  const mapping = Comparison.mapContinuousSelection(selectionAlignment, {start: 13, end: 16}, "new", "old", selectionAfter, selectionBefore);
  assert.deepEqual(mapping, {exact: [{start: 22, end: 25}], probable: []});
  assert.equal(selectionBefore.slice(22, 25), "acc");
});

test("纯新增词使用所在句子的上下文，不只高亮邻近空格", () => {
  const before = "A model works. Another sentence.", after = "A refined model works. Another sentence.";
  const alignment = [
    {type: "equal", oldStart: 0, oldEnd: 2, newStart: 0, newEnd: 2},
    {type: "insert", oldStart: 2, oldEnd: 2, newStart: 2, newEnd: 10},
    {type: "equal", oldStart: 2, oldEnd: before.length, newStart: 10, newEnd: after.length},
  ];
  const mapping = Comparison.mapContinuousSelection(alignment, {start: 2, end: 9}, "new", "old", after, before);
  assert.equal(mapping.exact.length, 0);
  assert.deepEqual(mapping.probable, [{start: 0, end: 14}]);
  assert.equal(before.slice(0, 14), "A model works.");
});

test("差异结果中删除文字的局部选择可精确回到原文", () => {
  const mapping = Comparison.mapContinuousSelection(selectionAlignment, {start: 5, end: 7}, "result", "old", selectionBefore, selectionBefore);
  assert.deepEqual(mapping, {exact: [{start: 5, end: 7}], probable: []});
});

test("空对侧和差异箭头不产生猜测的文段选区", () => {
  const insertion = [{type: "insert", oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 4}];
  assert.deepEqual(Comparison.mapContinuousSelection(insertion, {start: 0, end: 4}, "new", "old", "text", ""), {exact: [], probable: []});
  const modified = [{type: "modify-old", oldStart: 0, oldEnd: 2, newStart: 0, newEnd: 2, resultStart: 0, resultEnd: 2}, {type: "modify-new", oldStart: 0, oldEnd: 2, newStart: 0, newEnd: 2, resultStart: 3, resultEnd: 5}];
  assert.deepEqual(Comparison.mapContinuousSelection(modified, {start: 2, end: 3}, "result", "old", "ab→cd", "ab"), {exact: [], probable: []});
});
