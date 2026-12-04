const test=require('node:test'),assert=require('node:assert/strict');
const Citations=require('../proofreader/static/citations.js');
const Renderer=require('../proofreader/static/paper-renderer.js');
const source=String.raw`First \citep{alpha2023,beta2024}. Again \citet[see][p. 3]{beta2024,gamma2024}. Last \cite{alpha2023}.`;

test('常用引用命令与前后说明能完整提取，不把命令和键拆开',()=>{
 const refs=Citations.extract(source);assert.equal(refs.length,3);assert.deepEqual(refs[1].keys,['beta2024','gamma2024']);assert.equal(refs[1].raw,String.raw`\citet[see][p. 3]{beta2024,gamma2024}`);
 const html=Renderer.renderTex(source);assert.equal((html.match(/class="tex-citation /g)||[]).length,3);assert.ok(!html.includes('>[]<'));assert.ok(html.includes('data-tex-source="\\citep{alpha2023,beta2024}"'));
});

test('编号按首次出现顺序分配，重复的引用沿用既有编号',()=>{
 assert.deepEqual([...Citations.numbering(source)],[['alpha2023',1],['beta2024',2],['gamma2024',3]]);
 const html=Renderer.renderTex(source,{citationMode:'numbers'});assert.ok(html.includes('>[1, 2]</span>'));assert.ok(html.includes('[2, 3]'));assert.ok(html.includes('>[1]</span>'));assert.ok(html.includes('class="citation-note"'));
});

test('单句译文可使用整篇原文的编号，不会每句重新从一开始',()=>{
 const html=Renderer.renderTex(String.raw`译文 \citep{gamma2024,beta2024}`,{citationMode:'numbers',citationNumbers:Citations.numbering(source)});assert.ok(html.includes('>[3, 2]</span>'));
});

test('内容模式使用可换行的小框，保留完整引用键和精确源码范围',()=>{
 const html=Renderer.renderTex(source),start=source.indexOf('\\citep'),end=source.indexOf('}.')+1;assert.ok(html.includes('class="citation-key"'));assert.ok(html.includes(`data-source-start="${start}" data-source-end="${end}" data-source-map="atomic"`));
});

test('根据原文恢复译文丢失的花括号，支持乱序与重复引用键',()=>{
 const bad=String.raw`译文 \citepalpha2023,beta2024。 后文 \citetgamma2024,beta2024。`;
 assert.equal(Citations.repair(bad,source),String.raw`译文 \citep{alpha2023,beta2024}。 后文 \citet{gamma2024,beta2024}。`);
});

test('仅缺一侧花括号、带星命令及说明也能本地修复',()=>{
 assert.equal(Citations.repair(String.raw`\citep*{alpha2023,beta2024。`,source),String.raw`\citep*{alpha2023,beta2024}。`);
 assert.equal(Citations.repair(String.raw`\citet[see][p. 3]beta2024,gamma2024} works.`,source),String.raw`\citet[see][p. 3]{beta2024,gamma2024} works.`);
});

test('不猜测未知键，不改正常引用，也不替换普通正文中的引用键字符串',()=>{
 assert.equal(Citations.repair(source,source),source);const text=String.raw`alpha2023 is a key. \citepunknown2024. \cite{unknown2024}`;assert.equal(Citations.repair(text,source),text);
 assert.equal(Citations.repair(String.raw`\citepalpha2023Extra`,source),String.raw`\citepalpha2023Extra`);
});

test('注释、数学和代码中的引用不占编号，nocite 不显示',()=>{
 const text=String.raw`% \citep{hidden}
$\cite{math}$ \texttt{\cite{code}} \nocite{unused} Real \citep{shown}.`;
 assert.deepEqual([...Citations.numbering(text)],[['shown',1]]);const html=Renderer.renderTex(String.raw`\nocite{unused} Real \citep{shown}`,{citationMode:'numbers'});assert.ok(!html.includes('unused'));assert.ok(html.includes('>[1]</span>'));
});

test('引用参数内部的 TeX 注释不会显示为引用键',()=>{
 const text=String.raw`\citep{a2024, % hidden note
b2025} then \citep{a2024}.`;assert.deepEqual([...Citations.numbering(text)],[['a2024',1],['b2025',2]]);const html=Renderer.renderTex(text,{citationMode:'numbers'});assert.ok(html.includes('>[1, 2]</span>'));assert.ok(!html.includes('>hidden note<'));
});

test('引用命令整体丢失时，恢复截图中的已知裸引用键组',()=>{
 const original=String.raw`Prior work \citep{delta2008,epsilon2018}. Other work \citep{zeta2023,beta2024,eta2026}.`;
 assert.equal(Citations.repair('研究表明 {delta2008, epsilon2018}。以及 [zeta2023, beta2024, eta2026]。',original),String.raw`研究表明 \citep{delta2008,epsilon2018}。以及 \citep{zeta2023,beta2024,eta2026}。`);
 assert.equal(Citations.repair('{delta2008，epsilon2018}',original),String.raw`\citep{delta2008,epsilon2018}`);
});

test('不把 TeX 宏参数、数学集合、代码或未知键组误认作裸引用',()=>{
 const original=String.raw`\citep{delta2008,epsilon2018}`;
 const raw=String.raw`\textbf{delta2008} \label{epsilon2018} $\{delta2008,epsilon2018\}$ \texttt{epsilon2018} {delta2008,unknown2026}`;
 assert.equal(Citations.repair(raw,original),raw);const code='```tex\n{delta2008,epsilon2018}\n```';assert.equal(Citations.repair(code,original),code);
 assert.equal(Citations.repair('[1,2]',String.raw`\cite{1,2}`),'[1,2]');
});

test('裸引用修复幂等，且只使用传入原文中的引用键',()=>{
 const original=String.raw`\citep{delta2008,epsilon2018}`,raw='{delta2008,epsilon2018}',fixed=Citations.repair(raw,original);
 assert.equal(Citations.repair(fixed,original),fixed);assert.equal(Citations.repair(raw,String.raw`\citep{different2026}`),raw);
});
