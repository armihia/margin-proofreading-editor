const test=require('node:test'),assert=require('node:assert/strict');
const H=require('../proofreader/static/highlight-markup.js'),R=require('../proofreader/static/paper-renderer.js');
function clipboardEvent(type,fail=false){const data={},event={type,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},clipboardData:{setData(format,value){if(fail)throw new Error('不可写');data[format]=value;}}};return{event,data};}
test('复制和剪切统一写入清理后的纯文本及 HTML，不依赖快捷键事件',()=>{for(const type of ['copy','cut']){const {event,data}=clipboardEvent(type);assert.equal(H.copyOrCut(event,{text:'aaabbbccc',html:'<strong>bbb</strong>'}),true);assert.equal(event.defaultPrevented,true);assert.equal(data['text/plain'],'aaabbbccc');assert.equal(data['text/html'],'<strong>bbb</strong>');}});
test('剪贴板写入失败时取消原剪切，不执行编辑器删除',()=>{const {event}=clipboardEvent('cut',true),root={tagName:'TEXTAREA',readOnly:false,disabled:false,get ownerDocument(){throw new Error('不应尝试删除');}};assert.throws(()=>H.copyOrCut(event,{text:'清理后的正文'},root),/未执行剪切/);assert.equal(event.defaultPrevented,true);});
test('只读和禁用输入框不会因为自定义剪切而被修改',()=>{for(const root of [{tagName:'TEXTAREA',readOnly:true,value:'original'},{tagName:'TEXTAREA',disabled:true,value:'original'}]){const {event,data}=clipboardEvent('cut');assert.equal(H.copyOrCut(event,{text:'clean'},root),true);assert.equal(root.value,'original');assert.equal(data['text/plain'],'clean');}});
test('已处理的事件、无剪贴板数据或非剪贴板事件不重复执行',()=>{for(const event of [{type:'copy',defaultPrevented:true},{type:'cut'}, {type:'paste',clipboardData:{setData(){throw new Error('不得写入');}}}])assert.equal(H.copyOrCut(event,{text:'clean'}),false);});
test('去除标注外壳，保留内部文字，原始字符串不变',()=>{const text=String.raw`aaa\highlight{bbb}ccc`;assert.equal(H.strip(text),'aaabbbccc');assert.equal(text,String.raw`aaa\highlight{bbb}ccc`);});
test('普通翻译正文连续合并被高亮切开的单词，空标注不残留花括号',()=>{const text=String.raw`\highlight{While such} methods use the\highlight{ir} memory\highlight{.}\highlight{} \highlight{More \highlight{specifically,}} they recall events.`;assert.equal(H.strip(text,'tex'),'While such methods use their memory. More specifically, they recall events.');assert.equal(H.strip(H.strip(text,'tex'),'tex'),H.strip(text,'tex'));});
test('完整处理嵌套标注、嵌套 TeX 格式和公式，不误删内部花括号',()=>{assert.equal(H.strip(String.raw`a\highlight{b\textbf{c}\highlight{d}$p<.001$}e`),String.raw`ab\textbf{c}d$p<.001$e`);});
test('转义花括号和命令前空白能正确处理',()=>{assert.equal(H.strip(String.raw`a\highlight {b\{c\}}d`),String.raw`ab\{c\}d`);assert.equal(H.strip(String.raw`a\\highlight{b}\highlighted{c}`),String.raw`a\\highlight{b}\highlighted{c}`);});
test('不完整标注不删除，避免损坏用户正在输入的内容',()=>{assert.equal(H.strip(String.raw`aaa\highlight{bbb`),String.raw`aaa\highlight{bbb`);assert.equal(H.strip(String.raw`x\highlight{}y`),'xy');});
test('Tex 注释不执行标注；TXT 不把百分号当注释',()=>{const text='95% '+String.raw`\highlight{bbb}`;assert.equal(H.strip(text),text);assert.equal(H.strip(text,'txt'),'95% bbb');});
test('Markdown 代码片段保留字面命令',()=>{const text='`'+String.raw`\highlight{code}`+'` '+String.raw`\highlight{body}`;assert.equal(H.strip(text,'md'),'`'+String.raw`\highlight{code}`+'` body');});
test('导出正文与批注位置同步映射，批注文字和输入对象不变',()=>{
 const text=String.raw`aaa\highlight{bbb}ccc`,payload={text,annotations:[{start:14,end:17,comment:String.raw`备注保留 \highlight{example}`}],selection:{start:14,end:17,text:'bbb'}},before=JSON.stringify(payload),clean=H.cleanPayload(payload);
 assert.equal(clean.text,'aaabbbccc');assert.deepEqual(clean.selection,{start:3,end:6,text:'bbb'});assert.equal(clean.annotations[0].start,3);assert.equal(clean.annotations[0].end,6);assert.equal(clean.annotations[0].comment,payload.annotations[0].comment);assert.equal(JSON.stringify(payload),before);
});
test('源位置映射覆盖外壳边界和空选区',()=>{const value=H.clean(String.raw`a\highlight{b}c`);assert.equal(value.mapOffset(1),1);assert.equal(value.mapOffset(5),1);assert.equal(value.mapOffset(13),2);assert.equal(value.mapOffset(14),2);assert.equal(value.mapOffset(15),3);});
test('TeX 渲染保留内容及原始位置，支持嵌套格式与公式',()=>{
 const html=R.renderTex(String.raw`aaa\highlight{\textbf{bbb} $p<.001$}ccc`);assert.ok(html.includes('class="tex-format tex-highlight"'));assert.ok(html.includes('data-tex-command="textbf"'));assert.ok(html.includes('class="math-token"'));assert.ok(!html.includes('tex-incomplete'));assert.ok(!html.includes('>\\highlight'));
});
test('外层 Markdown 加粗不会被内部高亮拆断',()=>{const html=H.render(String.raw`**aaa\highlight{bbb}ccc**`,value=>value.replace(/\*\*([\s\S]+?)\*\*/g,'<strong>$1</strong>'),'md');assert.equal(html,'<strong>aaa<span class="tex-highlight" data-tex-command="highlight">bbb</span>ccc</strong>');});
test('占位文本不与用户原文碰撞，内容交由原有转义器处理',()=>{
 const text=String.raw`@@MANUAL_MARK0@@ \highlight{<img>}`,html=H.render(text,value=>value.replace(/</g,'&lt;').replace(/>/g,'&gt;'));
 assert.ok(html.startsWith('@@MANUAL_MARK0@@ '));assert.ok(html.includes('&lt;img&gt;'));assert.ok(!html.includes('<img>'));
});
