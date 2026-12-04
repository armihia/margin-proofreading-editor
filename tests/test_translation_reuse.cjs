const test=require('node:test'),assert=require('node:assert/strict');
const {planSentenceReuse}=require('../proofreader/static/comparison.js');

test('只修改一个词时只重译所属句子，不让整段成为变更项',()=>{
 const before=['First sentence.','Memory retrieval works.','Last sentence.'],after=['First sentence.','Memory retrieval improves.','Last sentence.'];
 const plan=planSentenceReuse(before,after);assert.deepEqual([...plan.reused],[[0,0],[2,2]]);assert.deepEqual(plan.changed,[1]);
});
test('前面新增一句不会让后续所有句子的缓存失效',()=>{
 const plan=planSentenceReuse(['One sentence.','Two sentences.'],['Inserted here.','One sentence.','Two sentences.']);assert.deepEqual([...plan.reused],[[1,0],[2,1]]);assert.deepEqual(plan.changed,[0]);
});
test('删除一句不需要重新翻译其余句子',()=>{
 const plan=planSentenceReuse(['One.','Removed.','Two.'],['One.','Two.']);assert.deepEqual(plan.changed,[]);assert.deepEqual([...plan.reused],[[0,0],[1,2]]);
});
test('拆句和并句不会误用仅有部分共有词的译文',()=>{
 assert.deepEqual(planSentenceReuse(['One and two.','Keep.'],['One.','And two.','Keep.']).changed,[0,1]);assert.deepEqual(planSentenceReuse(['One.','Two.','Keep.'],['One and two.','Keep.']).changed,[0]);
});
test('中英文与公式、引用命令均保持严格内容匹配',()=>{
 const before=[String.raw`A $p<.001$ result \citep{a2024}.`,'其他句子。'],after=[String.raw`A $p<.002$ result \citep{a2024}.`,'其他句子。'];assert.deepEqual(planSentenceReuse(before,after).changed,[0]);
});
