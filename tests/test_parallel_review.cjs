const test=require('node:test');
const assert=require('node:assert/strict');
const Review=require('../proofreader/static/parallel-review.js');
const Comparison=require('../proofreader/static/comparison.js');
function tokens(sentences){return sentences.flatMap((text,sentence)=>Comparison.tokenize(text+' ').map(value=>({value,sentence})));}

function richText(tag,children=[],properties={}){
 const node={nodeType:1,tagName:tag.toUpperCase(),ownerDocument:{},dataset:{},className:'',...properties};
 node.classList={contains:name=>node.className.split(/\s+/).includes(name)};
 node.matches=selector=>selector.split(',').some(part=>part==='[hidden]'?Boolean(node.hidden):part==='[data-source-generated]'?node.dataset.sourceGenerated!==undefined:part.startsWith('.')?node.classList.contains(part.slice(1)):part.toUpperCase()===node.tagName);
 node.closest=selector=>{for(let current=node;current;current=current.parentElement)if(current.matches(selector))return current;return null;};
 node.childNodes=children.map(child=>typeof child==='string'?{nodeType:3,nodeValue:child,textContent:child}:child);for(const child of node.childNodes)child.parentElement=node;
 Object.defineProperty(node,'textContent',{get:()=>node.childNodes.map(child=>child.textContent).join('')});return node;
}
function richTokens(root,units=[{start:0,end:root.textContent.length}],translated=false){return Review.tokensFor(root,{units},translated);}

test('格式标签拆开的单词仍按完整单词比较，不产生 their 到 their 的假改动',()=>{
 const before=richTokens(richText('article',[richText('p',['Their models use 95% coverage.'])]));
 const after=richTokens(richText('article',[richText('p',['The',richText('span',['ir'],{dataset:{texCommand:'highlight'}}),' models use 9',richText('strong',['5']),'% coverage.'])]));
 assert.deepEqual(after.map(token=>token.value),before.map(token=>token.value));assert.equal(after[0].value,'Their');assert.ok(after[0].html.includes('data-tex-command="highlight">ir</span>'));assert.ok(after.find(token=>token.value==='95').html.includes('<strong>5</strong>'));
});
test('嵌套加粗斜体和批注容器不改变分词，但保留显示样式和安全转义',()=>{
 const root=richText('article',[richText('p',['per',richText('strong',['son',richText('em',['ality'])]),' & <text>'])]),result=richTokens(root);
 assert.equal(result[0].value,'personality');assert.ok(result[0].html.includes('<strong>son</strong>'));assert.ok(result[0].html.includes('<strong><em>ality</em></strong>'));assert.ok(result.find(token=>token.value==='<').html.includes('&lt;'));assert.equal(result.map(token=>token.value).join(''),'personality & <text>\n\n');
});
test('合并行内文字不跨越段落或显式换行',()=>{
 const root=richText('article',[richText('p',['first']),richText('p',['second',richText('br'),'third'])]);
 assert.deepEqual(richTokens(root).map(token=>token.value),['first','\n\n','second','\n','third','\n\n']);
});
test('隐藏标签不制造可见差异，合并后的单词仍使用真实句子坐标',()=>{
 const root=richText('article',[richText('p',['the',richText('span',['hidden'],{hidden:true}),'ir. Next.'])]),units=[{start:0,end:12},{start:13,end:18}],result=richTokens(root,units);
 assert.equal(result[0].value,'their');assert.equal(result[0].sentence,0);assert.equal(result.find(token=>token.value==='Next').sentence,1);assert.ok(!result[0].html.includes('hidden'));
});
test('译文行内样式不拆单词，同时保留每句的归属',()=>{
 const root=richText('article',[richText('p',[richText('span',['the',richText('strong',['ir'])],{className:'parallel-sentence',dataset:{sentence:'0'}}),' ',richText('span',['next'],{className:'parallel-sentence',dataset:{sentence:'1'}})])]);
 const result=richTokens(root,[],true);assert.equal(result[0].value,'their');assert.equal(result[0].sentence,0);assert.equal(result.find(token=>token.value==='next').sentence,1);
});

function scrollReview(){
 const review=Object.create(Review.prototype),document={createRange(){return{selectNodeContents(element){this.element=element;}};}},sourceParent={dataset:{}},translationParent={dataset:{}};
 const root=(name,parent)=>({name,ownerDocument:document,parentElement:parent,classList:{toggle(){}}});
 const source=root('old-source',sourceParent),revised=root('new-source',sourceParent),translated=root('old-translation',translationParent),newTranslated=root('new-translation',translationParent);
 const units=(side,count)=>Array.from({length:count},(_,index)=>({element:{side,index},range:{cloneRange(){return{side,index};}}}));
 Object.assign(review,{originalRoot:source,originalTranslationRoot:translated,revisedRoot:revised,revisedTranslationRoot:newTranslated,original:{sourceRoot:source,resultRoot:translated,units:units('old',2)},revised:{sourceRoot:revised,resultRoot:newTranslated,units:units('new',3)},sourceDiffRoot:root('source-diff',sourceParent),translationDiffRoot:root('translation-diff',translationParent),onChange(){},links:{old:new Map([[0,0],[1,2]]),new:new Map([[0,0],[1,1],[2,1]])}});
 review.roots=()=>({left:source,right:newTranslated});return review;
}
test('滚动锚点可按下方修改稿生成，不丢掉新插入的句子',()=>{
 const review=scrollReview(),mapped=review.scrollPairs('new');assert.equal(mapped.referenceRoot,review.revised.sourceRoot);assert.equal(mapped.referenceSide,'new');assert.deepEqual(mapped.pairs.map(pair=>pair.referenceIndex),[0,1,2]);assert.deepEqual(mapped.pairs.map(pair=>pair.reference),[{side:'new',index:0},{side:'new',index:1},{side:'new',index:2}]);assert.deepEqual(mapped.pairs.map(pair=>pair.right.element.index),[0,1,2]);
});
test('默认原文滚动仍沿用原文句子，返回可映射源码的范围',()=>{
 const review=scrollReview(),mapped=review.scrollPairs();assert.equal(mapped.referenceRoot,review.original.sourceRoot);assert.deepEqual(mapped.pairs.map(pair=>pair.referenceIndex),[0,1]);assert.deepEqual(mapped.pairs.map(pair=>pair.right.element.index),[0,2]);
});
test('差异窗滚动优先定位当前输入版本的句子，而非先撞到另一版文字',()=>{
 const review=scrollReview();review.roots=()=>({left:review.sourceDiffRoot,right:review.translationDiffRoot});
 const entries=[{sides:{old:0},element:{name:'old-0'}},{sides:{new:0},element:{name:'new-0'}},{sides:{old:1},element:{name:'old-1'}},{sides:{new:1},element:{name:'new-1'}},{sides:{new:2},element:{name:'new-2'}}];review.sourceEntries=entries;review.translationEntries=entries;
 assert.deepEqual(review.scrollPairs('new').pairs.map(pair=>pair.left.element.name),['new-0','new-1','new-2']);
});
test('切换版本同时标记左右框角色，供翻译模式独立着色',()=>{
 const review=scrollReview();review.setVersions('new','diff');assert.equal(review.originalRoot.parentElement.dataset.parallelVersion,'new');assert.equal(review.originalTranslationRoot.parentElement.dataset.parallelVersion,'diff');
});

test('英文句子对应关系使用共有词，不被新增开头句整体挤偏',()=>{
 const before=tokens(['The memory stores emotion.','Retrieval uses a semantic query.']),after=tokens(['We introduce the architecture.','The memory stores user emotion.','Retrieval uses a reformulated semantic query.']);
 const links=Review.sentenceLinks(before,after,2,3);
 assert.equal(links.old.get(0),1);assert.equal(links.old.get(1),2);assert.equal(links.new.get(1),0);assert.equal(links.new.get(2),1);
});

test('完整改写且没有共有词的句子仍提供句级候选，而不是词级碎片',()=>{
 const links=Review.sentenceLinks(tokens(['Alpha beta.','Gamma delta.']),tokens(['新的描述。','完全改写。']),2,2);
 assert.equal(links.old.get(0),0);assert.equal(links.old.get(1),1);assert.equal(links.new.get(1),1);
});

test('空修改稿不产生虚构的对齐位置',()=>{
 const links=Review.sentenceLinks(tokens(['Only source.']),[],1,0);assert.equal(links.old.size,0);assert.equal(links.new.size,0);
});

function runner(rightVersion='old'){
 const calls=[],review=Object.create(Review.prototype);
 Object.assign(review,{generation:0,paused:false,hasRevision:true,rightVersion,buildTranslationDiff(){},status(){},onChange(){}});
 review.original={async resume(){calls.push('原文');},failure:null};review.revised={async resume(){calls.push('修改稿');},failure:null};return{review,calls};
}

test('两份译文串行请求，查看修改稿时优先处理修改稿',async()=>{
 const {review,calls}=runner('new');await review.resume();assert.deepEqual(calls,['修改稿','原文']);
});

test('没有修改稿时只处理原文；错误会停止后续队列',async()=>{
 const {review,calls}=runner();review.hasRevision=false;await review.resume();assert.deepEqual(calls,['原文']);
 calls.length=0;review.hasRevision=true;review.original.failure={error:new Error('连接失败')};await review.resume();assert.deepEqual(calls,['原文']);
});

test('暂停或切换文档后，旧队列不会继续启动第二个版本',async()=>{
 const {review,calls}=runner();let release,entered;const started=new Promise(resolve=>entered=resolve);
 review.original.resume=async()=>{calls.push('原文');entered();await new Promise(resolve=>release=resolve);};const running=review.resume();await started;review.generation++;release();await running;assert.deepEqual(calls,['原文']);
});

function projection(){
 const review=Object.create(Review.prototype),spans=[{start:0,end:10},{start:10,end:20}];
 Object.assign(review,{original:{units:spans.map(value=>({...value}))},revised:{units:spans.map(value=>({...value}))},links:{old:new Map([[0,0],[1,1]]),new:new Map([[0,0],[1,1]])},roots:()=>({left:'左',right:'右'}),target:(root,native,expanded)=>({root,native,expanded})});
 return review;
}

test('修改稿投影从修改稿句子开始匹配，不误用原文字符位置',()=>{
 const result=projection().targetsForSourceRanges([{start:12,end:15}],'new')[0];
 assert.deepEqual([...result.native.old],[]);assert.deepEqual([...result.native.new],[1]);assert.deepEqual([...result.expanded.old],[1]);
});

test('原文投影可覆盖多句，空投影和零字符边界不猜测邻句',()=>{
 const review=projection();assert.deepEqual([...review.targetsForSourceRanges([{start:2,end:18}])[0].native.old],[0,1]);
 assert.equal(review.targetsForSourceRanges([])[0].native.old.size,0);assert.equal(review.targetsForSourceRanges([{start:10,end:10}])[0].native.old.size,0);
});

test('零字符 SVG 公式通过真实 DOM 边界找到所属句子',()=>{
 const review=projection();for(const unit of review.original.units)unit.range={...unit,compareBoundaryPoints(mode,range){return Math.sign((mode===3?this.start:this.end)-(mode===3?range.end:range.start));}};
 const result=review.targetsForSourceRanges([{start:10,end:10,range:{start:4,end:6}}])[0];assert.deepEqual([...result.native.old],[0]);
 const boundary=review.targetsForSourceRanges([{start:10,end:10,range:{start:10,end:10}}])[0];assert.equal(boundary.native.old.size,0);
});
