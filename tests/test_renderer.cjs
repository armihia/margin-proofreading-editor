const test=require('node:test');
const assert=require('node:assert/strict');
const Renderer=require('../proofreader/static/paper-renderer.js');
const decode=value=>value.replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const visible=html=>decode(html.replace(/<[^>]*>/g,''));

test('显示公式环境完整进入数学渲染，不把标签作为正文显示',()=>{
 const source=String.raw`\section{Task Definition}\label{sec:task}
\begin{equation}\widehat{Y}=\mathcal{F}(R,p;\kappa)\in[0,1]^{3\times H_n\times W_n}.\label{eq:task}\end{equation}
See Eq.~\eqref{eq:task}.`;
 const html=Renderer.renderTex(source),math=decode(html.match(/class="math-token" data-source="([^"]*)"/)[1]);
 assert.ok(math.includes('\\begin{equation}'));
 assert.ok(math.includes('\\widehat{Y}'));
 assert.ok(!math.includes('\\label'));
 assert.ok(visible(html).includes('Eq. (1).'));
 assert.ok(!visible(html).includes('[sec:task]'));
 assert.ok(!visible(html).includes('[eq:task]'));
});

test('图片用占位框显示，并解析嵌套图注、数学与前向引用',()=>{
 const source=String.raw`See Fig.~\ref{fig:pipeline}.
\begin{figure*}[t]
\includegraphics[width=\textwidth]{fig/pipeline.png}
\caption{\textbf{Overview \& \emph{details}.} Reference $C$.}
\label{fig:pipeline}
\end{figure*}`;
 const html=Renderer.renderTex(source),text=visible(html);
 assert.ok(html.includes('class="figure-placeholder"'));
 assert.ok(html.includes('<figcaption'));
 assert.ok(html.includes('data-tex-command="textbf"'));
 assert.ok(html.includes('data-tex-command="emph"'));
 assert.ok(text.includes('See Fig. 1.'));
 assert.ok(text.includes('Overview & details.'));
 assert.ok(!text.includes('\\caption'));
 assert.ok(!text.includes('[t]'));
 assert.ok(!text.includes('[fig:pipeline]'));
});

test('转义符号保留精确源码范围，注释不进入可见正文',()=>{
 const source=String.raw`A 95\% result \& an escaped \_ symbol.
%%% Hidden comment
Tracking (Fig.~\ref{fig:missing}) continues.`;
 const html=Renderer.renderTex(source),offset=source.indexOf('\\%'),text=visible(html);
 assert.ok(html.includes(`data-source-start="${offset}" data-source-end="${offset+2}" data-source-map="atomic"`));
 assert.ok(text.includes('95% result & an escaped _ symbol.'));
 assert.ok(!text.includes('Hidden comment'));
 assert.ok(text.includes('Tracking (Fig. ?) continues.'));
 assert.equal(visible(Renderer.renderTex('A\n% hidden\nB')),'A B');
 assert.equal(visible(Renderer.renderTex('A% hidden\nB')),'AB');
});

test('重复公式和引用各自记录位置，不依赖第一次字符串匹配',()=>{
 const source=String.raw`First $U$ and 95\%. Second $U$ and 95\%.`;
 const html=Renderer.renderTex(source);
 const positions=[...html.matchAll(/class="math-token"[^>]*data-source-start="(\d+)" data-source-end="(\d+)"/g)].map(match=>[Number(match[1]),Number(match[2])]);
 assert.deepEqual(positions,[[source.indexOf('$U$'),source.indexOf('$U$')+3],[source.lastIndexOf('$U$'),source.lastIndexOf('$U$')+3]]);
});

test('保留表格、列表、嵌套强调及带星图注的现有排版能力',()=>{
 const source=String.raw`\begin{tabular}{@{}p{2cm}cr@{}}A&B&C\\\hline one&\multicolumn{2}{c}{two}\\\end{tabular}
\begin{itemize}\item One \textit{word}.\item Two.\end{itemize}
\begin{figure}\includegraphics{a.png}\caption*{\textbf{Star caption}}\end{figure}`;
 const html=Renderer.renderTex(source);
 assert.ok(html.includes('<table>'));
 assert.ok(html.includes('colspan="2"'));
 assert.equal((html.match(/<li>/g)||[]).length,2);
 assert.ok(visible(html).includes('Star caption'));
 assert.ok(!html.includes('tex-incomplete'));
});

test('不完整 TeX 安全显示原文，多处渲染的引用锚点不会冲突',()=>{
 const raw='\\textbf{unfinished <script>alert(1)</script>';
 const html=Renderer.renderTex(raw);
 assert.ok(html.includes('tex-incomplete'));
 assert.ok(!html.includes('<script>'));
 assert.equal(visible(html),raw);
 const source=String.raw`\section{Heading}\label{sec:x} See \ref{sec:x}.`;
 const first=Renderer.renderTex(source).match(/id="([^"]+)"/)[1],second=Renderer.renderTex(source).match(/id="([^"]+)"/)[1];
 assert.notEqual(first,second);
});
