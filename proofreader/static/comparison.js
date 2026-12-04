(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./vendor/diff.js"));
  else root.PaperComparison = factory(root.Diff);
})(globalThis, function (Diff) {
  "use strict";

  function tokenize(text) {
    return text.match(/\p{Script=Han}|(?:[\p{L}\p{M}\p{N}]+)|[^\p{L}\p{M}\p{N}\s]|\s+/gu) || [];
  }

  function compare(before, after) {
    const changes = Diff.diffArrays(tokenize(before), tokenize(after));
    const segments = [];
    for (let index = 0; index < changes.length;) {
      const change = changes[index];
      if (!change.added && !change.removed) {
        segments.push({type: "equal", tokens: change.value});
        index++;
        continue;
      }
      const deleted = [], inserted = [];
      while (index < changes.length && (changes[index].added || changes[index].removed)) {
        const part = changes[index++];
        for (const token of part.value) (part.removed ? deleted : inserted).push(token);
      }
      if (deleted.length && inserted.length) segments.push({type: "modify", deleted, inserted});
      else if (deleted.length) segments.push({type: "delete", tokens: deleted});
      else segments.push({type: "insert", tokens: inserted});
    }
    return segments;
  }

  function sentenceRanges(text) {
    // 屏蔽公式、缩写中的句点，但保持原始字符偏移。
    let masked = text.replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^\n$]+\$/g,
      value => value.replace(/[^\n]/g, "x"));
    masked = masked.replace(/\b(?:e\.g|i\.e|et al|Fig|Figs|Eq|Eqs|Sec|Dr|Mr|Mrs|Prof|vs)\./gi,
      value => value.replace(/\./g, "x"));
    const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", {granularity: "sentence"}) : null;
    const ranges = [];
    const paragraphs = /[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g;
    for (const paragraph of masked.matchAll(paragraphs)) {
      const pieces = segmenter ? [...segmenter.segment(paragraph[0])].map(item => ({text: item.segment, index: item.index}))
        : [...paragraph[0].matchAll(/[^.!?。！？]+(?:[.!?。！？]+["'”’)]*|$)\s*/g)].map(item => ({text: item[0], index: item.index}));
      for (const piece of pieces) {
        const leading = piece.text.search(/\S/u);
        if (leading < 0) continue;
        const start = paragraph.index + piece.index + leading;
        ranges.push({start, end: paragraph.index + piece.index + piece.text.trimEnd().length});
      }
    }
    return ranges;
  }

  function sentenceSyncPoints(before, after, alignment) {
    const oldSentences = sentenceRanges(before), newSentences = sentenceRanges(after);
    const usable = {old: [], new: []};
    for (const entry of alignment) {
      if (entry.oldEnd > entry.oldStart && entry.type !== "modify-new") usable.old.push(entry);
      if (entry.newEnd > entry.newStart && entry.type !== "modify-old") usable.new.push(entry);
    }
    function entryAt(offset, prefix) {
      const entries = usable[prefix];
      let low = 0, high = entries.length;
      while (low < high) {const middle = (low + high) >>> 1; if (entries[middle][`${prefix}End`] <= offset) low = middle + 1; else high = middle;}
      return entries[low] || entries.at(-1);
    }
    function sentenceIndex(offset, sentences) {
      let low = 0, high = sentences.length;
      while (low < high) {const middle = (low + high) >>> 1; if (sentences[middle].start <= offset) low = middle + 1; else high = middle;}
      return Math.max(0, low - 1);
    }
    // 句子对应关系由共有词的数量决定，新增句不会占用原文第一句的锚点。
    const scores = new Map();
    for (const entry of alignment) {
      if (entry.type !== "equal" || !/[\p{L}\p{N}]/u.test(before.slice(entry.oldStart, entry.oldEnd))) continue;
      const oldIndex = sentenceIndex(entry.oldStart, oldSentences), newIndex = sentenceIndex(entry.newStart, newSentences), key = `${oldIndex}:${newIndex}`;
      const item = scores.get(key) || {oldIndex, newIndex, score: 0};
      item.score++; scores.set(key, item);
    }
    const best = new Map();
    for (const candidate of scores.values()) if (!best.has(candidate.oldIndex) || best.get(candidate.oldIndex).score < candidate.score) best.set(candidate.oldIndex, candidate);
    const points = [];
    for (let index = 0; index < oldSentences.length; index++) {
      const oldOffset = oldSentences[index].start, entry = entryAt(oldOffset, "old");
      if (!entry || !newSentences.length) continue;
      const match = best.get(index);
      if (!match && entry.newEnd <= entry.newStart) continue;
      const newOffset = newSentences[match ? match.newIndex : sentenceIndex(entry.newStart, newSentences)].start;
      const delta = entry.type === "equal" ? Math.max(0, oldOffset - entry.oldStart) : 0;
      const point = {oldOffset, newOffset, resultOffset: entry.resultStart + delta}, last = points.at(-1);
      if (last && (point.newOffset < last.newOffset || point.resultOffset < last.resultOffset)) continue;
      points.push(point);
    }
    if (!points.length) points.push({oldOffset: 0, newOffset: 0, resultOffset: 0});
    return points;
  }

  function mapContinuousSelection(alignment, selection, fromPrefix, toPrefix, sourceText, targetText) {
    const spans = [], insertionPoints = [];
    for (const entry of alignment) {
      const fromStart = entry[`${fromPrefix}Start`], fromEnd = entry[`${fromPrefix}End`];
      if (fromEnd <= fromStart || fromEnd <= selection.start || fromStart >= selection.end) continue;
      const toStart = entry[`${toPrefix}Start`], toEnd = entry[`${toPrefix}End`];
      if (toEnd <= toStart) {insertionPoints.push(toStart); continue;}
      // 原文与对比文段使用连续范围；差异结果中的删除、增加部分仍可直接映回本侧文字。
      const sameSide = entry.type === "equal" ||
        (fromPrefix === "result" && toPrefix === "old" && ["delete", "modify-old"].includes(entry.type)) ||
        (fromPrefix === "result" && toPrefix === "new" && ["insert", "modify-new"].includes(entry.type));
      if (sameSide && fromEnd - fromStart === toEnd - toStart) {
        spans.push({start: toStart + Math.max(0, selection.start - fromStart), end: toStart + Math.min(fromEnd - fromStart, selection.end - fromStart)});
      } else spans.push({start: toStart, end: toEnd});
    }
    if (spans.length) {
      const range = {start: spans[0].start, end: spans[0].end};
      for (const span of spans) {range.start = Math.min(range.start, span.start); range.end = Math.max(range.end, span.end);}
      const identical = sourceText.slice(selection.start, selection.end) === targetText.slice(range.start, range.end);
      return identical ? {exact: [range], probable: []} : {exact: [], probable: [range]};
    }
    if (!insertionPoints.length || !targetText.trim()) return {exact: [], probable: []};
    // 纯新增或纯删除的文字没有逐词对应项，只标出插入位置所在的句子，不猜测全文比例。
    const sentences = sentenceRanges(targetText), contexts = [];
    for (const point of insertionPoints) {
      const sentence = sentences.find(item => item.start <= point && item.end > point) ||
        sentences.find(item => item.start >= point) || sentences.at(-1);
      if (sentence) contexts.push(sentence);
    }
    if (!contexts.length) return {exact: [], probable: []};
    const range = {start: contexts[0].start, end: contexts[0].end};
    for (const context of contexts) {range.start = Math.min(range.start, context.start); range.end = Math.max(range.end, context.end);}
    return {exact: [], probable: [range]};
  }

  function planSentenceReuse(before,after){
    const flatten=sentences=>sentences.flatMap((text,sentence)=>[...tokenize(text).map(value=>({value,sentence,boundary:false})),{value:"",sentence,boundary:true}]);
    const oldTokens=flatten(before),newTokens=flatten(after),changes=Diff.diffArrays(oldTokens,newTokens,{comparator:(a,b)=>a.boundary===b.boundary&&a.value===b.value}),matches=new Map();let a=0,b=0;
    for(const change of changes){
      if(change.removed){a+=change.count;continue;}if(change.added){b+=change.count;continue;}
      for(let index=0;index<change.count;index++){const old=oldTokens[a+index],next=newTokens[b+index];if(old.boundary)continue;const candidates=matches.get(next.sentence)||new Set();candidates.add(old.sentence);matches.set(next.sentence,candidates);}a+=change.count;b+=change.count;
    }
    // 仅复用全文词级差异中内容完整不变的句子；拆句、并句或部分相同都不能冒充未改句。
    const reused=new Map();for(const [next,candidates]of matches)for(const old of candidates)if(before[old]===after[next]){reused.set(next,old);break;}
    return{reused,changed:after.map((_,index)=>index).filter(index=>!reused.has(index))};
  }
  return {tokenize, compare, sentenceRanges, sentenceSyncPoints, mapContinuousSelection,planSentenceReuse};
});
