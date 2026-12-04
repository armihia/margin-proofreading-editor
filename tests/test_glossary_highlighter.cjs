const test=require('node:test'),assert=require('node:assert/strict');
const Highlighter=require('../proofreader/static/glossary-highlighter.js');
const entries=[{source:'memory retrieval',target:'记忆检索'},{source:'memory',target:'记忆'},{source:'US',target:'美国',caseSensitive:true},{source:'ExampleModel',target:'ExampleModel'}];
function highlighted(text,terms=entries,format=null){return Highlighter.matches(text,Highlighter.compile(terms),Highlighter.protectedRanges(text,format)).map(range=>text.slice(range.start,range.end));}

test('同时高亮原词与指定译法，重叠时优先完整长词组',()=>{
 assert.deepEqual(highlighted('Memory retrieval uses memory. 记忆检索使用记忆。 ExampleModel.'),['Memory retrieval','memory','记忆检索','记忆','ExampleModel']);
});

test('英文不匹配词语内部，大小写规则与原词设置一致',()=>{
 assert.deepEqual(highlighted('memories workingmemory memory2 memory US us ExampleModel examplemodel'),['memory','US','ExampleModel','examplemodel']);
});

test('指定译法按所保存的大小写显示，重复条目不产生重复选区',()=>{
 const terms=[{source:'agent',target:'AgentName'},{source:'AgentName',target:'AgentName',caseSensitive:true}];
 assert.deepEqual(highlighted('AGENT AgentName agentname',terms),['AGENT','AgentName']);
});

test('短语跨单次换行和不间断空格匹配，但不跨空段落',()=>{
 assert.deepEqual(highlighted('memory\n retrieval; memory retrieval; memory\n\nretrieval; memory\r\nretrieval'),['memory\n retrieval','memory retrieval','memory','memory\r\nretrieval']);
});

test('含正则元字符的术语按字面匹配，不执行用户表达式',()=>{
 assert.deepEqual(highlighted('C++ and C+ and A[1].', [{source:'C++',target:'C++'},{source:'A[1]',target:'甲'}]),['C++','A[1]']);
});

test('TeX 公式、代码、引用键、命令名与注释不参与蓝色高亮',()=>{
 const text=String.raw`memory $memory$ \(memory\) \begin{equation}memory\end{equation} \cite{memory} \label{memory} \texttt{memory} \verb|memory| \textbf{memory} 95\% memory
% memory hidden
memory`;
 assert.deepEqual(highlighted(text,entries,'tex'),['memory','memory','memory','memory']);
 assert.deepEqual(highlighted('memory \\memory{foo}',[{source:'memory',target:'记忆'}],'tex'),['memory']);
});

test('Markdown 的 HTML 注释、注释行、代码和公式保持原样',()=>{
 const text='memory <!-- memory --> `memory` $memory$\n[//]: # (memory)\n```text\nmemory\n```\n**memory**';
 assert.deepEqual(highlighted(text,entries,'md'),['memory','memory']);
});

test('TXT 不把百分号或代码外观当作渲染注释',()=>{
 assert.deepEqual(highlighted('% memory `memory` $memory$',entries,'txt'),['memory','memory','memory']);
});

test('空术语表不产生高亮，空原词或空译法可安全忽略',()=>{
 assert.deepEqual(highlighted('memory',[]),[]);assert.deepEqual(highlighted('memory',[{source:'',target:''}]),[]);
});
