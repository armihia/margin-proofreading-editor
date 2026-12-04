const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const state = {
  path: null, temporary: false, annotations: [], compareAnnotations: [], templates: {}, dirty: false,
  compareSelection: null, editingTarget: "source", compareSyncPoints: [], compareAlignment: [],
  compareJobId: 0, compareWorker: null, compareReject: null,
  previewAlignmentCache: null, mirrorTimer: null,
  savedRange: null, editingId: null, selectedTemplate: null, previewDirty: false,
  selectedText: "", sourceSelection: null, previewSelection: null, renderMode: "auto", translating: false,
  findQuery: "", findMatches: [], findIndex: -1,
  translationProtectionFallback: null,
  renderTimer: null, parallelTimer: null, citationMode:"keys", stripHighlightOnCopy:false, documentEpoch:0
};
let selectionAssistant=null;
try{const mode=localStorage.getItem("margin.citationMode");if(mode==="keys"||mode==="numbers")state.citationMode=mode;}catch{}
try{state.stripHighlightOnCopy=localStorage.getItem("margin.stripHighlightOnCopy")==="true";}catch{}

const glossaryManager=new GlossaryManager({request:api,notify:toast,escapeHtml,escapeAttr});

async function api(url, options = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json();
  if (!response.ok){const error=new Error(data.error||"操作失败");error.status=response.status;error.code=data.code;error.translation=data.translation;error.retryAfter=data.retry_after;error.retryReason=data.reason;throw error;}
  return data;
}
function toast(message) { const el = $("#toast"); el.textContent = message; el.classList.add("show"); clearTimeout(el.timer); el.timer = setTimeout(() => el.classList.remove("show"), 2200); }
function escapeHtml(value) { const div = document.createElement("div"); div.textContent = value ?? ""; return div.innerHTML; }
function escapeAttr(value) { return escapeHtml(value).replace(/"/g, "&quot;"); }
function uuid() { return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`; }
function hasDocument() { return Boolean(state.path || state.temporary); }
function detectSourceType(source) {
  if (!source.trim()) return "txt";
  let tex = 0, md = 0;
  if (/\\documentclass(?:\[[^\]]*\])?\{/.test(source)) tex += 8;
  if (/\\begin\{document\}/.test(source)) tex += 6;
  if (/\\(?:section|subsection|subsubsection|paragraph|subparagraph|textbf|textit|emph|cite|ref|label|includegraphics|caption)\*?(?:\[|\{)/.test(source)) tex += 3;
  if (/\\begin\{(?:itemize|enumerate|equation\*?|align\*?|alignat\*?|gather\*?|multline\*?|flalign\*?|math|displaymath|figure\*?|table\*?|tabular\*?|tabularx|longtable)\}/.test(source)) tex += 3;
  if (/\\(?:[Cc]ite|[Pp]arencite|[Tt]extcite|[Aa]utocite|smartcite|footcite|supercite)/.test(source)) tex += 3;
  if (/\\\(|\\\[/.test(source)) tex += 2;
  if (/\\[%&#_$]/.test(source)) tex += 2;
  if (/^#{1,6}\s+\S/m.test(source)) md += 4;
  if (/```[\s\S]*?```/.test(source)) md += 4;
  if (/\*\*[^*]+\*\*|__[^_]+__/.test(source)) md += 2;
  if (/^\s*[-*+]\s+\S/m.test(source) || /^\s*\d+[.)]\s+\S/m.test(source)) md += 2;
  if (/\[[^\]]+\]\([^)]+\)/.test(source) || /^>\s+\S/m.test(source)) md += 2;
  if (/^\s*\|?.+\|.+\r?\n\s*\|?\s*:?-{3,}/m.test(source)) md += 4;
  if (tex >= 2 && tex > md) return "tex";
  if (md >= 2 && md >= tex) return "md";
  return "txt";
}
function inferredDocumentType() { return state.path ? (state.path.split(".").pop() || "txt").toLowerCase() : detectSourceType(editorText()); }
function documentType() { return state.renderMode === "auto" ? inferredDocumentType() : state.renderMode; }
function updateRenderTypeUI() {
  const type = documentType();
  $("#sourceType").textContent = state.renderMode === "auto" ? `自动识别：${type.toUpperCase()}` : `手动：${type.toUpperCase()}`;
  $("#renderModeSelect").value = state.renderMode;
}

async function loadFiles() {
  const files = await api("/api/files");
  $("#fileList").innerHTML = files.length
    ? files.map(f => `<button class="file-item ${f.path === state.path ? "active" : ""}" data-path="${escapeAttr(f.path)}"><span class="file-path">${escapeHtml(f.path)}</span></button>`).join("")
    : `<div class="notes-empty">项目中还没有文档</div>`;
  $$(".file-item").forEach(btn => btn.onclick = () => openDocument(btn.dataset.path));
}
function confirmDiscard() { return !state.dirty || confirm(state.temporary ? "临时输入尚未导出，仍要离开吗？" : "当前修改尚未保存，仍要打开其他内容吗？"); }
async function openDocument(path) {
  if (!confirmDiscard()) return;
  try {
    const doc = await api(`/api/document?path=${encodeURIComponent(path)}`);
    state.documentEpoch++;
    if(state.path!==path||state.temporary)parallelReview.reset();
    state.path = path; state.temporary = false; state.annotations = doc.annotations || []; state.previewDirty = false; state.selectedText = ""; state.sourceSelection = null; state.previewSelection = null; state.compareSelection = null; state.renderMode = "auto";
    resetFindState();renderEditor(doc.content); setDirty(false); updateUI(); loadFiles();
  } catch (e) { toast(e.message); }
}
function startTemporary() {
  if(state.temporary&&translationComparisonActive()){toggleParallelSource(true);return;}
  if (!confirmDiscard()) return;
  state.documentEpoch++;
  state.path = null; state.temporary = true; state.annotations = []; state.previewDirty = false; state.selectedText = ""; state.sourceSelection = null; state.previewSelection = null; state.compareSelection = null; state.renderMode = "auto";
  resetFindState();renderEditor(""); setDirty(false); updateUI(); loadFiles(); setTimeout(() => $("#editor").focus(), 20);
  if(translationComparisonActive())toggleParallelSource(true);
  toast("已进入临时输入，不会创建文件");
}
function editorText() { return TextCoordinates.normalize($("#editor").innerText); }
function compareText() { return TextCoordinates.normalize($("#compareRevised").innerText); }
function insertComparePlainText(value){
  insertEditorPlainText(value,$("#compareRevised"));
}
function insertEditorPlainText(value,root){
  value=TextCoordinates.normalize(value);
  const selection=window.getSelection();if(!selection.rangeCount)return false;
  const range=selection.getRangeAt(0);if(!root.contains(range.commonAncestorContainer)||root.getAttribute("contenteditable")==="false")return false;
  root.focus({preventScroll:true});if(document.activeElement!==root)return false;selection.removeAllRanges();selection.addRange(range);
  const before=root.innerHTML,command=value.includes("\n")?"insertHTML":"insertText",content=command==="insertHTML"?escapeHtml(value):value;let inputSeen=false,nativeAvailable=false;
  const observe=()=>{inputSeen=true;};root.addEventListener("input",observe,true);
  try{
    // 使用原生编辑操作，让粘贴和回车与普通打字一样支持撤销、重做；不要再整理其文本节点。
    // 多行正文先转义，保留字面换行，避免浏览器额外生成 div 段落而把一次回车显示为两行。
    try{nativeAvailable=typeof document.execCommand==="function"&&(typeof document.queryCommandSupported!=="function"||document.queryCommandSupported(command));if(nativeAvailable)document.execCommand(command,false,content);}catch{nativeAvailable=false;}
    if(root.innerHTML===before&&!nativeAvailable){
      if(!root.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,cancelable:true,inputType:"insertText",data:value})))return false;
      range.deleteContents();const node=document.createTextNode(value);range.insertNode(node);range.setStartAfter(node);range.collapse(true);selection.removeAllRanges();selection.addRange(range);root.normalize();
    }
    if(root.innerHTML===before)return false;
    if(!inputSeen)root.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:value}));return true;
  }finally{root.removeEventListener("input",observe,true);}
}
function annotatedEditorHtml(text,annotations,target) {
  const valid=[...annotations].filter(a=>a.start>=0&&a.end<=text.length&&a.start<a.end).sort((a,b)=>a.start-b.start);
  let html="",cursor=0;
  for(const a of valid){if(a.start<cursor)continue;html+=escapeHtml(text.slice(cursor,a.start));html+=`<span class="annotation" data-annotation-target="${target}" data-id="${a.id}" data-comment="${escapeAttr(a.comment)}">${escapeHtml(text.slice(a.start,a.end))}</span>`;cursor=a.end;}
  return html+escapeHtml(text.slice(cursor));
}
function renderEditor(text) {
  text=TextCoordinates.normalize(text);
  selectionAssistant?.beforeRender("source",text);
  clearMirrorHighlights();state.previewAlignmentCache=null;
  $("#editor").innerHTML=annotatedEditorHtml(text,state.annotations,"source");$("#editor").classList.add("visible");$("#emptyState").classList.add("hidden");
  updateRenderTypeUI();schedulePreview();scheduleParagraphComparison();
  selectionAssistant?.afterRender("source");
}
function renderCompareEditor(text){text=TextCoordinates.normalize(text);selectionAssistant?.beforeRender("compare",text);$("#compareRevised").innerHTML=annotatedEditorHtml(text,state.compareAnnotations,"compare");selectionAssistant?.afterRender("compare");}
function offsetsFromRange(range,root=$("#editor")) {
  return TextCoordinates.offsetsFromRange(range,root);
}
function collectAnnotations(root,text) {
  const result=[];root.querySelectorAll(".annotation").forEach(span=>{const range=document.createRange();range.selectNodeContents(span);const selected=offsetsFromRange(range,root);if(selected?.end>selected?.start)result.push({id:span.dataset.id,start:selected.start,end:selected.end,comment:span.dataset.comment||""});});
  return result.filter(a=>a.end<=text.length);
}
function currentAnnotations(){const text=editorText();state.annotations=collectAnnotations($("#editor"),text);return state.annotations;}
function currentCompareAnnotations(){const text=compareText();state.compareAnnotations=collectAnnotations($("#compareRevised"),text);return state.compareAnnotations;}
function setDirty(value = true) {
  state.dirty = value; $(".document-state").classList.toggle("dirty", value);
  const label = state.temporary ? "临时输入（不保存文件）" : (state.path || "请选择文档");
  $("#currentPath").textContent = `${label}${value ? " · 未保存" : ""}`;
  $("#saveBtn").disabled = state.temporary; $("#saveBtn").style.opacity = state.temporary ? ".45" : "1";
}
function updateUI() {
  currentAnnotations();currentCompareAnnotations();const chars=hasDocument()?editorText().length:0;
  const notes=[...state.annotations.map(a=>({...a,target:"source"})),...state.compareAnnotations.map(a=>({...a,target:"compare"}))];
  $("#stats").textContent=`${chars} 字符 · ${notes.length} 条批注`;$("#noteCount").textContent=notes.length;
  $("#notesList").innerHTML=notes.length?notes.map(a=>{const text=a.target==="compare"?compareText():editorText();return `<div class="note-item" data-id="${a.id}" data-target="${a.target}"><div class="note-target">${a.target==="compare"?"对比文段":"源码"}</div><div class="note-source">${escapeHtml(text.slice(a.start,a.end))}</div><div class="note-comment">${escapeHtml(a.comment)}</div></div>`;}).join(""):`<div class="notes-empty">还没有批注<br>选中文字并按 Ctrl+Shift+S</div>`;
  $$(".note-item").forEach(item=>item.onclick=()=>editAnnotation(item.dataset.id,item.dataset.target));
}
function getSelectionRange(){const selection=window.getSelection();if(!selection.rangeCount||selection.isCollapsed)return null;const range=selection.getRangeAt(0);return offsetsFromRange(range)||offsetsFromRange(range,$("#compareRevised"))?range.cloneRange():null;}
function openCommentDialog() {
  if(!hasDocument())return toast("请先打开文档或使用临时输入");captureSelection();
  const target=state.compareSelection?.text.trim()?"compare":state.sourceSelection?.text.trim()?"source":null;
  if(!target)return toast("请先在源码、渲染内容或对比文段中选择要批注的文字");
  state.editingTarget=target;state.savedRange={...(target==="compare"?state.compareSelection:state.sourceSelection)};state.editingId=null;
  $("#commentQuote").textContent=`“${state.savedRange.text.slice(0,90)}${state.savedRange.text.length>90?"…":""}”`;
  $("#commentInput").value="";clearCommentError();$("#deleteCommentBtn").classList.add("hidden");$("#commentDialog").showModal();setTimeout(()=>$("#commentInput").focus(),50);
}
function editAnnotation(id,target="source") {
  const annotations=target==="compare"?currentCompareAnnotations():currentAnnotations(),text=target==="compare"?compareText():editorText(),a=annotations.find(x=>x.id===id);if(!a)return;
  state.editingTarget=target;state.editingId=id;state.savedRange={start:a.start,end:a.end,text:text.slice(a.start,a.end)};
  $("#commentQuote").textContent=`“${state.savedRange.text.slice(0,90)}”`;$("#commentInput").value=a.comment;clearCommentError();$("#deleteCommentBtn").classList.remove("hidden");$("#commentDialog").showModal();setTimeout(()=>$("#commentInput").focus(),50);
}
function showCommentError(message){const el=$("#commentError");el.textContent=message;el.classList.remove("hidden");$("#commentInput").setAttribute("aria-invalid","true");}
function clearCommentError(){$("#commentError").textContent="";$("#commentError").classList.add("hidden");$("#commentInput").removeAttribute("aria-invalid");}
function saveComment() {
  const comment=$("#commentInput").value.trim();if(!comment)return showCommentError("请先填写批注内容。");
  const target=state.editingTarget,annotations=target==="compare"?currentCompareAnnotations():currentAnnotations(),wasEditing=Boolean(state.editingId);
  if(wasEditing){const annotation=annotations.find(x=>x.id===state.editingId);if(annotation)annotation.comment=comment;}
  else{const overlap=annotations.some(a=>state.savedRange.start<a.end&&state.savedRange.end>a.start);if(overlap)return showCommentError("这段文字与已有批注重叠，请取消后重新选择不重叠的范围。");annotations.push({id:uuid(),start:state.savedRange.start,end:state.savedRange.end,comment});}
  if(target==="compare"){state.compareAnnotations=annotations;renderCompareEditor(compareText());scheduleParagraphComparison();}
  else{state.annotations=annotations;const text=editorText();renderEditor(text);setDirty();}
  updateUI();$("#commentDialog").close();state.editingId=null;toast(wasEditing?"批注已修改":"批注已添加");
}
function deleteComment() {
  const target=state.editingTarget;
  if(target==="compare"){currentCompareAnnotations();state.compareAnnotations=state.compareAnnotations.filter(a=>a.id!==state.editingId);renderCompareEditor(compareText());scheduleParagraphComparison();}
  else{currentAnnotations();state.annotations=state.annotations.filter(a=>a.id!==state.editingId);const text=editorText();renderEditor(text);setDirty();}
  updateUI();$("#commentDialog").close();state.editingId=null;toast("批注已删除");
}
async function saveDocument() {
  if (state.temporary) return toast("临时输入不会保存文件，请使用复制 Prompt 导出");
  if (!state.path) return toast("请先打开文档");
  try { currentAnnotations(); await api("/api/document", {method:"POST", body:JSON.stringify({path:state.path,content:editorText(),annotations:state.annotations})}); setDirty(false); toast("文档与批注已保存"); }
  catch(e){ toast(e.message); }
}

function safeMarkupLink(href,label){
  const url=href.trim();if(!/^(?:https?:\/\/|mailto:|#)/i.test(url))return label;
  return `<a href="${url.replace(/"/g,"&quot;")}">${label}</a>`;
}
function inlineMarkup(value) {
  return HighlightMarkup.render(value,inlineMarkupLeaf,"md");
}
function inlineMarkupLeaf(value) {
  const math=[];
  value=value.replace(/(?<!\\)\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)|(?<![\\$])\$([^\n$]+)\$(?!\$)/g,(_,a,b,c,d)=>{
    const source=a??b??c??d,display=a!=null||b!=null,token=`@@MATH${math.length}@@`;
    math.push('<span class="math-token" data-source="'+escapeAttr(source)+'" data-display="'+display+'" contenteditable="false">'+(display?"\\[":"\\(")+escapeHtml(source)+(display?"\\]":"\\)")+"</span>");return token;
  });
  let html=escapeHtml(value).replace(/`([^`]*)`/g,"<code>$1</code>").replace(/\*\*([^*]+)\*\*/g,"<strong>$1</strong>").replace(/__([^_]+)__/g,"<strong>$1</strong>").replace(/\*([^*]+)\*/g,"<em>$1</em>").replace(/_([^_]+)_/g,"<em>$1</em>").replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,(_,label,href)=>safeMarkupLink(href,label));
  math.forEach((token,index)=>html=html.replace(`@@MATH${index}@@`,()=>token));return html;
}
function stripTexComments(source) {
  const lines=source.split("\n");let output="";
  lines.forEach((line,lineIndex)=>{
    let commentAt=-1;
    for(let index=0;index<line.length;index++){
      if(line[index]!=="%")continue;
      let slashes=0;
      for(let before=index-1;before>=0&&line[before]==="\\";before--)slashes++;
      if(slashes%2===0){commentAt=index;break;}
    }
    if(commentAt>=0)output+=line.slice(0,commentAt);
    else{output+=line;if(lineIndex<lines.length-1)output+="\n";}
  });
  return output;
}
function stripMarkdownComments(source) {
  const lines=source.split("\n"),output=[];let fence=null,inComment=false;
  for(const original of lines){
    const fenceMatch=original.match(/^\s*(```|~~~)/);
    if(!inComment&&fenceMatch){
      if(!fence)fence=fenceMatch[1];else if(fence===fenceMatch[1])fence=null;
      output.push(original);continue;
    }
    if(fence){output.push(original);continue;}
    if(!inComment&&/^\s*\[(?:\/\/|comment)\]:\s*#\s*(?:\(.*\)|".*"|'.*')\s*$/i.test(original)){continue;}
    const inlineCode=[];
    let line=original.replace(/`[^`]*`/g,value=>{const token=`@@INLINECODE${inlineCode.length}@@`;inlineCode.push(value);return token;});
    let visible="",cursor=0;
    while(cursor<line.length){
      if(inComment){
        const end=line.indexOf("-->",cursor);
        if(end<0){cursor=line.length;break;}
        inComment=false;cursor=end+3;continue;
      }
      const start=line.indexOf("<!--",cursor);
      if(start<0){visible+=line.slice(cursor);break;}
      visible+=line.slice(cursor,start);inComment=true;cursor=start+4;
    }
    inlineCode.forEach((value,index)=>visible=visible.replace(`@@INLINECODE${index}@@`,value));
    output.push(visible);
  }
  return output.join("\n");
}
function splitMarkdownTableRow(row){
  let value=row.trim();if(value.startsWith("|"))value=value.slice(1);if(value.endsWith("|")&&!value.endsWith("\\|"))value=value.slice(0,-1);
  const cells=[];let cell="";for(let index=0;index<value.length;index++){const char=value[index];if(char==="\\"&&value[index+1]==="|"){cell+="|";index++;}else if(char==="|"){cells.push(cell.trim());cell="";}else cell+=char;}cells.push(cell.trim());return cells;
}
function markdownTableAlignments(separator){return splitMarkdownTableRow(separator).map(cell=>{const value=cell.trim();return value.startsWith(":")&&value.endsWith(":")?"center":value.endsWith(":")?"right":"left";});}
function isMarkdownTableSeparator(row){const cells=splitMarkdownTableRow(row);return cells.length>0&&cells.every(cell=>/^:?-{3,}:?$/.test(cell.trim()));}
function renderMarkdownTable(header,separator,rows){
  const alignments=markdownTableAlignments(separator),renderRow=(cells,tag)=>`<tr>${cells.map((cell,index)=>`<${tag} class="align-${alignments[index]||"left"}">${inlineMarkup(cell)}</${tag}>`).join("")}</tr>`;
  return `<div class="table-wrap" data-table-format="md"><table><thead>${renderRow(splitMarkdownTableRow(header),"th")}</thead><tbody>${rows.map(row=>renderRow(splitMarkdownTableRow(row),"td")).join("")}</tbody></table></div>`;
}
function renderMarkdown(source) {
  const lines=stripMarkdownComments(source).split("\n"), out=[]; let list=null,paragraph=[];
  const close=()=>{if(list){out.push(`</${list}>`);list=null;}};
  const flushParagraph=()=>{if(paragraph.length){out.push(`<p>${inlineMarkup(paragraph.join(" "))}</p>`);paragraph=[];}};
  for(let index=0;index<lines.length;index++){const raw=lines[index];
    let m;
    if(raw.includes("|")&&index+1<lines.length&&isMarkdownTableSeparator(lines[index+1])){flushParagraph();close();const separator=lines[index+1],rows=[];let rowIndex=index+2;while(rowIndex<lines.length&&lines[rowIndex].includes("|")&&lines[rowIndex].trim()){rows.push(lines[rowIndex]);rowIndex++;}out.push(renderMarkdownTable(raw,separator,rows));index=rowIndex-1;}
    else if((m=raw.match(/^(#{1,6})\s+(.*)$/))){flushParagraph();close();out.push(`<h${m[1].length}>${inlineMarkup(m[2])}</h${m[1].length}>`);}
    else if((m=raw.match(/^[-*+]\s+(.*)$/))){flushParagraph();if(list!=="ul"){close();list="ul";out.push("<ul>");}out.push(`<li>${inlineMarkup(m[1])}</li>`);}
    else if((m=raw.match(/^\d+[.)]\s+(.*)$/))){flushParagraph();if(list!=="ol"){close();list="ol";out.push("<ol>");}out.push(`<li>${inlineMarkup(m[1])}</li>`);}
    else if((m=raw.match(/^>\s?(.*)$/))){flushParagraph();close();out.push(`<blockquote>${inlineMarkup(m[1])}</blockquote>`);}
    else if(!raw.trim()){flushParagraph();close();}
    else{close();paragraph.push(raw.trim());}
  } flushParagraph();close(); return out.join("");
}
let citationDocuments={source:null,revised:null,numbers:new Map()};
function citationContext(){
  const source=editorText(),revised=compareText();if(citationDocuments.source!==source||citationDocuments.revised!==revised)citationDocuments={source,revised,numbers:PaperCitations.numbering(source,revised)};
  return{citationMode:state.citationMode,citationNumbers:citationDocuments.numbers};
}
function renderTex(source){return PaperRenderer.renderTex(source,citationContext());}
function prepareTranslationText(source,reference=editorText()){return PaperCitations.repair(source,reference);}
function renderPlain(source){return source.split(/\n\s*\n/).map(p=>`<p>${HighlightMarkup.render(p,value=>escapeHtml(value).replace(/\n/g,"<br>"),"txt")}</p>`).join("")||"<p></p>";}
function translationComparisonActive(){return $("#paperWrap").classList.contains("view-translate");}
function schedulePreview(){clearTimeout(state.renderTimer);if(translationComparisonActive()){clearTimeout(state.parallelTimer);state.parallelTimer=null;if(editorText().trim())parallelReview.invalidate();else parallelReview.reset();}state.renderTimer=setTimeout(renderPreview,180);}
async function renderPreview({scheduleTranslation=true}={}){
  const translationGeneration=parallelReview.generation;
  clearMirrorHighlights();state.previewAlignmentCache=null;
  if(!hasDocument())return; updateRenderTypeUI(); const type=documentType(),source=editorText();
  $("#preview").innerHTML=type==="md"?renderMarkdown(source):type==="tex"?renderTex(source):renderPlain(source); state.previewDirty=false; $("#syncPreviewBtn").classList.add("hidden");
  await PaperRenderer.typesetMath($("#preview"),window.MathJax);state.previewAlignmentCache=null;
  if(translationComparisonActive()&&source===editorText())await renderParallelSourceDiff(source);
  if(scheduleTranslation&&translationComparisonActive()&&!parallelReview.paused&&translationGeneration===parallelReview.generation)scheduleParallelTranslation();
  scheduleScrollSyncRebuild();scheduleMirrorSelection();refreshFindHighlight(false);
}
function paragraphStartOffsets(text,type){
  let start=0,end=text.length;
  if(type==="tex"){const begin=/\\begin\{document\}/.exec(text),finish=/\\end\{document\}/g,ends=[...text.matchAll(finish)];if(begin)start=begin.index+begin[0].length;if(ends.length)end=ends.at(-1).index;}
  const offsets=[];let cursor=start,needsStart=true;
  while(cursor<=end){
    let newline=text.indexOf("\n",cursor);if(newline<0||newline>end)newline=end;
    const line=text.slice(cursor,newline),blank=line.trim()==="";
    const effective=type==="tex"?stripTexComments(line):line;
    const commentOnly=type==="tex"&&!blank&&effective.trim()==="";
    if(blank)needsStart=true;
    else if(!commentOnly&&needsStart){const leading=line.search(/\S/);offsets.push(cursor+(leading<0?0:leading));needsStart=false;}
    if(newline===end)break;cursor=newline+1;
  }
  return offsets.length?offsets:[start];
}
function domPointAtTextOffset(root,offset){
  return TextCoordinates.pointAtOffset(root,offset);
}
function anchorTopsForOffsets(element,offsets,scrollContainer=element){
  const rootRect=scrollContainer.getBoundingClientRect(),tops=[];
  for(const offset of offsets){const point=domPointAtTextOffset(element,offset);if(!point)continue;const range=document.createRange();range.setStart(point.node,point.offset);range.setEnd(point.node,Math.min(point.node.nodeValue.length,point.offset+1));const rect=range.getClientRects()[0]||range.getBoundingClientRect();if(rect&&Number.isFinite(rect.top))tops.push(Math.max(0,rect.top-rootRect.top+scrollContainer.scrollTop));}
  return tops;
}
function elementAnchorTops(container,elements){const rootRect=container.getBoundingClientRect();return elements.map(element=>Math.max(0,element.getBoundingClientRect().top-rootRect.top+container.scrollTop));}
function rangeAnchorTops(container,ranges){const rootRect=container.getBoundingClientRect();return ranges.map(range=>{const rect=range.getClientRects()[0]||range.getBoundingClientRect();return Math.max(0,rect.top-rootRect.top+container.scrollTop);});}
function prepareParallelScrollTail(items){
  // 为不同高度的三个窗口保留末尾空间，避免短输入框到末段时被上方窗口的滚动上限截断。
  const top=Math.max(0,...items.map(item=>parseFloat(getComputedStyle(item.element).paddingTop)||0));
  for(const item of items){
    const element=item.element,last=item.anchors.at(-1),oldTail=parseFloat(element.style.getPropertyValue("--parallel-scroll-tail"))||0;
    const tail=Number.isFinite(last)?Math.max(0,element.clientHeight-top-(element.scrollHeight-oldTail-last)):0;
    element.style.setProperty("--parallel-scroll-tail",tail+"px");item.anchors=item.anchors.map(anchor=>Math.max(0,anchor-top));
  }
  // 同一源码行可能包含多个句子，只保留三个窗口都能区分的视觉锚点。
  const indices=[];for(let index=0;index<items[0].anchors.length;index++){const previous=indices.at(-1);if(previous===undefined||items.every(item=>item.anchors[index]>item.anchors[previous]+.5))indices.push(index);}
  if(items.every(item=>item.anchors.length===items[0].anchors.length))for(const item of items)item.anchors=indices.map(index=>item.anchors[index]);
}
function mapParagraphScroll(scroll,sourceAnchors,targetAnchors,sourceMax,targetMax){
  if(!sourceAnchors.length||!targetAnchors.length)return sourceMax?scroll/sourceMax*targetMax:0;
  if(scroll<=sourceAnchors[0])return Math.max(0,targetAnchors[0]+scroll-sourceAnchors[0]);
  let index=sourceAnchors.length-1;
  for(let i=0;i<sourceAnchors.length-1;i++)if(scroll<sourceAnchors[i+1]){index=i;break;}
  const targetIndex=sourceAnchors.length===1?0:Math.round(index*(targetAnchors.length-1)/(sourceAnchors.length-1));
  const nextSource=index+1<sourceAnchors.length?sourceAnchors[index+1]:sourceMax;
  const nextTargetIndex=index+1<sourceAnchors.length?Math.round((index+1)*(targetAnchors.length-1)/(sourceAnchors.length-1)):targetAnchors.length;
  const startTarget=targetAnchors[targetIndex]??0,nextTarget=nextTargetIndex<targetAnchors.length?targetAnchors[nextTargetIndex]:targetMax;
  const progress=nextSource>sourceAnchors[index]?Math.max(0,Math.min(1,(scroll-sourceAnchors[index])/(nextSource-sourceAnchors[index]))):0;
  return startTarget+(nextTarget-startTarget)*progress;
}
function rebuildScrollSync(){
  const wrap=$("#paperWrap"),editor=$("#editor");state.scrollSyncCache=null;
  if(wrap.classList.contains("view-split")){
    const preview=$("#preview"),mappedBlocks=documentType()==="tex"?[...preview.children].filter(element=>element.hasAttribute("data-block-start")):[];
    const sourceAnchors=anchorTopsForOffsets(editor,mappedBlocks.length?mappedBlocks.map(element=>Number(element.dataset.blockStart)):paragraphStartOffsets(editorText(),documentType()));
    const previewBlocks=mappedBlocks.length?mappedBlocks:[...preview.children].filter(element=>element.matches("p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,pre,.table-wrap,table"));
    const targetAnchors=elementAnchorTops(preview,previewBlocks.length?previewBlocks:[...preview.children]);
    state.scrollSyncCache={items:[{element:editor,anchors:sourceAnchors},{element:preview,anchors:targetAnchors}]};
  }else if(wrap.classList.contains("view-translate")){
    if(parallelReview.preparing||parallelReview.sourceDirty)return;
    const inputOpen=wrap.classList.contains("draft-open"),side=wrap.dataset.parallelInput==="compare"?"new":"old",input=side==="new"?$("#compareRevised"):editor;
    const {left,right,pairs}=parallelReview.scrollPairs(inputOpen?side:"old"),mapped=inputOpen?pairs.map(pair=>({pair,source:side==="new"?revisedSelectionFromPreviewRange(pair.reference):sourceSelectionFromPreviewRange(pair.reference)})).filter(item=>item.source):[],linked=mapped.length?mapped.map(item=>item.pair):pairs;
    const items=[{element:left,anchors:rangeAnchorTops(left,linked.map(pair=>pair.left))},{element:right,anchors:rangeAnchorTops(right,linked.map(pair=>pair.right))}];
    if(inputOpen)items.push({element:input,anchors:anchorTopsForOffsets(input,mapped.map(item=>item.source.start))});
    prepareParallelScrollTail(items);
    state.scrollSyncCache={items};
  }else if(wrap.classList.contains("view-compare")){
    const revised=$("#compareRevised"),result=$("#comparePane"),resultText=$("#compareResult"),points=state.compareSyncPoints||[],markers=[...resultText.querySelectorAll(".diff-sync-anchor")];
    let sourceAnchors,revisedAnchors,targetAnchors;
    if(points.length>=1&&markers.length===points.length){sourceAnchors=anchorTopsForOffsets(editor,points.map(point=>point.oldOffset));revisedAnchors=anchorTopsForOffsets(revised,points.map(point=>point.newOffset));targetAnchors=elementAnchorTops(result,markers);}
    else{sourceAnchors=anchorTopsForOffsets(editor,paragraphStartOffsets(editorText(),documentType()));revisedAnchors=anchorTopsForOffsets(revised,paragraphStartOffsets(compareText(),"txt"));targetAnchors=anchorTopsForOffsets(resultText,paragraphStartOffsets(resultText.innerText,"txt"),result);}
    state.scrollSyncCache={items:[{element:editor,anchors:sourceAnchors},{element:revised,anchors:revisedAnchors},{element:result,anchors:targetAnchors}]};
  }
  const cache=state.scrollSyncCache;if(cache)requestAnimationFrame(()=>{if(state.scrollSyncCache===cache)syncParagraphScroll(cache.items[0].element,true);});
}
function scheduleScrollSyncRebuild(){clearTimeout(state.scrollSyncTimer);state.scrollSyncTimer=setTimeout(rebuildScrollSync,40);}
function syncParagraphScroll(source,force=false){
  const cache=state.scrollSyncCache;if(!cache)return;
  const sourceItem=cache.items.find(item=>item.element===source);if(!sourceItem)return;
  const parallel=translationComparisonActive(),positions=parallel?(state.parallelScrollPositions||=new WeakMap()):null;
  // 仅忽略我们刚设置的目标位置，不用整帧锁，避免用户转而滚动另一个窗口时丢失操作。
  if(parallel){if(!force&&Math.abs((positions.get(source)??NaN)-source.scrollTop)<1)return;positions.delete(source);}else if(state.scrollSyncing)return;
  const sourceMax=Math.max(0,source.scrollHeight-source.clientHeight);if(!parallel)state.scrollSyncing=true;
  for(const targetItem of cache.items){if(targetItem===sourceItem)continue;const target=targetItem.element,targetMax=Math.max(0,target.scrollHeight-target.clientHeight);target.scrollTop=mapParagraphScroll(source.scrollTop,sourceItem.anchors,targetItem.anchors,sourceMax,targetMax);if(parallel)positions.set(target,target.scrollTop);}
  if(!parallel)requestAnimationFrame(()=>state.scrollSyncing=false);
}
function serializeInline(node,kind){
  if(node.nodeType===Node.TEXT_NODE)return node.nodeValue; if(node.nodeType!==Node.ELEMENT_NODE)return "";
  if(node.dataset.sourceGenerated==="true")return "";
  if(kind==="tex"&&node.matches(".tex-figure[data-tex-source]")){
    const raw=node.dataset.texSource,caption=node.querySelector("figcaption");if(!caption||!node.hasAttribute("data-caption-start"))return raw;
    const start=Number(node.dataset.captionStart),end=Number(node.dataset.captionEnd);return raw.slice(0,start)+serializeInline(caption,kind)+raw.slice(end);
  }
  if(kind==="tex"&&node.hasAttribute("data-tex-source")&&(node.dataset.sourceMap==="atomic"||node.matches(".math-block,.tex-label,.tex-hidden")))return node.dataset.texSource;
  if(node.matches("mjx-container[data-source],.math-token[data-source]")){const s=node.dataset.source;return node.dataset.display==="true"?`\\[${s}\\]`:`$${s}$`;}
  const inner=[...node.childNodes].map(n=>serializeInline(n,kind)).join(""); const tag=node.tagName.toLowerCase();
  if(node.dataset.texCommand==="highlight")return`\\highlight{${inner}}`;
  if(kind==="tex"&&node.dataset.texCommand){const command=node.dataset.texCommand;return command==="href"?`\\href{${node.dataset.texHref}}{${inner}}`:`\\${command}{${inner}}`;}
  if(tag==="br")return "\n"; if(tag==="strong"||tag==="b")return kind==="tex"?`\\textbf{${inner}}`:`**${inner}**`; if(tag==="em"||tag==="i")return kind==="tex"?`\\emph{${inner}}`:`*${inner}*`; if(tag==="code")return `\`${inner}\``; if(tag==="a"&&kind==="md")return `[${inner}](${node.getAttribute("href")||""})`; return inner;
}
function serializePreviewTable(node,kind){
  const table=node.matches("table")?node:node.querySelector("table");if(!table)return"";const rows=[...table.rows],cellText=(cell,format)=>serializeInline(cell,format).trim().replace(/\n+/g," ");
  if(kind==="md"){
    const columnCount=Math.max(1,...rows.map(row=>row.cells.length)),header=rows[0]||null,headerCells=Array.from({length:columnCount},(_,index)=>header?.cells[index]?cellText(header.cells[index],"md").replace(/\|/g,"\\|"):""),alignments=Array.from({length:columnCount},(_,index)=>{const cell=header?.cells[index],name=cell?.className||"";return name.includes("align-center")?":---:":name.includes("align-right")?"---:":"---";});
    const output=[`| ${headerCells.join(" | ")} |`,`| ${alignments.join(" | ")} |`];for(const row of rows.slice(1)){const cells=Array.from({length:columnCount},(_,index)=>row.cells[index]?cellText(row.cells[index],"md").replace(/\|/g,"\\|"):"");output.push(`| ${cells.join(" | ")} |`);}return output.join("\n");
  }
  const maxColumns=Math.max(1,...rows.map(row=>[...row.cells].reduce((sum,cell)=>sum+Math.max(1,cell.colSpan||1),0))),stored=node.dataset.columnSpec||table.closest("[data-column-spec]")?.dataset.columnSpec||"",spec=stored||"l".repeat(maxColumns),renderRow=row=>{let column=0;const cells=[...row.cells].map(cell=>{const content=cellText(cell,"tex"),span=Math.max(1,cell.colSpan||1),className=cell.className||"",align=className.includes("align-center")?"c":className.includes("align-right")?"r":"l";column+=span;return span>1?`\\multicolumn{${span}}{${align}}{${content}}`:content;});return `${cells.join(" & ")} \\\\`;};
  const body=rows.map(renderRow),caption=table.caption?cellText(table.caption,"tex"):"",tabular=`\\begin{tabular}{${spec}}\n${body.length?[body[0],"\\hline",...body.slice(1)].join("\n"):""}\n\\end{tabular}`;return caption?`\\begin{table}\n\\centering\n\\caption{${caption}}\n${tabular}\n\\end{table}`:tabular;
}
function previewBlocks(kind){
  const output=[]; for(const node of $("#preview").children){const tag=node.tagName.toLowerCase();if(kind==="tex"&&node.matches(".tex-table-float")){const table=node.querySelector(".table-wrap"),caption=node.querySelector(".table-caption"),labels=[...node.querySelectorAll(".tex-label")].map(label=>label.dataset.texSource).join("\n");output.push(`\\begin{table}\n\\centering\n${caption?`\\caption{${serializeInline(caption,kind)}}\n`:""}${table?serializePreviewTable(table,kind):""}\n${labels}\n\\end{table}`);continue;}if(node.matches(".table-wrap,table")){const table=serializePreviewTable(node,kind);if(table)output.push(table);continue;}const content=serializeInline(node,kind).trim();if(!content&&tag!=="p")continue;
    if(/^h[1-6]$/.test(tag)){const level=Number(tag[1]);output.push(kind==="tex"?`\\${["section","subsection","subsubsection","paragraph"][Math.min(level,4)-1]}{${content}}`:`${"#".repeat(level)} ${content}`);}
    else if(tag==="ul"||tag==="ol"){const items=[...node.children].map((li,i)=>kind==="tex"?`\\item ${serializeInline(li,kind).trim()}`:`${tag==="ol"?`${i+1}.`:"-"} ${serializeInline(li,kind).trim()}`);output.push(kind==="tex"?`\\begin{${tag==="ol"?"enumerate":"itemize"}}\n${items.join("\n")}\n\\end{${tag==="ol"?"enumerate":"itemize"}}`:items.join("\n"));}
    else if(tag==="blockquote")output.push(kind==="tex"?content:`> ${content}`); else output.push(content);
  } return output.join("\n\n");
}
function syncPreviewToSource(){
  if(!state.previewDirty)return; if(state.annotations.length&&!confirm("从渲染内容同步会清除现有批注（文本位置可能改变）。继续吗？"))return;
  const type=documentType(); let source;
  if(type==="md")source=previewBlocks("md"); else if(type==="tex"){const original=editorText(),match=original.match(/^([\s\S]*?\\begin\{document\})[\s\S]*?(\\end\{document\}[\s\S]*)$/);const body=previewBlocks("tex");source=match?`${match[1]}\n${body}\n${match[2]}`:body;} else source=$("#preview").innerText;
  state.annotations=[];renderEditor(source);setDirty();updateUI();toast("预览修改已同步回源码");
}
function diffTokenize(text){return PaperComparison.tokenize(text);}
function meaningfulTokenCount(tokens){return tokens.filter(token=>!(/^\s+$/u.test(token))).length;}
function renderDiffSegments(segments){
  let oldOffset=0,newOffset=0,resultOffset=0;const alignment=[],parts=[];
  for(const segment of segments){
    if(segment.type==="equal"){
      for(const token of segment.tokens){const length=token.length;alignment.push({type:"equal",oldStart:oldOffset,oldEnd:oldOffset+length,newStart:newOffset,newEnd:newOffset+length,resultStart:resultOffset,resultEnd:resultOffset+length});parts.push(escapeHtml(token));oldOffset+=length;newOffset+=length;resultOffset+=length;}continue;
    }
    if(segment.type==="delete"||segment.type==="insert"){
      const value=segment.tokens.join(""),length=value.length,isDelete=segment.type==="delete";
      alignment.push({type:segment.type,oldStart:oldOffset,oldEnd:oldOffset+(isDelete?length:0),newStart:newOffset,newEnd:newOffset+(isDelete?0:length),resultStart:resultOffset,resultEnd:resultOffset+length});
      if(isDelete){oldOffset+=length;parts.push(`<del class="diff-delete" title="删除">${escapeHtml(value)}</del>`);}else{newOffset+=length;parts.push(`<ins class="diff-add" title="新增">${escapeHtml(value)}</ins>`);}resultOffset+=length;continue;
    }
    const deleted=segment.deleted.join(""),inserted=segment.inserted.join(""),oldEnd=oldOffset+deleted.length,newEnd=newOffset+inserted.length;
    alignment.push({type:"modify-old",oldStart:oldOffset,oldEnd,newStart:newOffset,newEnd,resultStart:resultOffset,resultEnd:resultOffset+deleted.length});
    alignment.push({type:"modify-new",oldStart:oldOffset,oldEnd,newStart:newOffset,newEnd,resultStart:resultOffset+deleted.length+1,resultEnd:resultOffset+deleted.length+1+inserted.length});
    oldOffset=oldEnd;newOffset=newEnd;resultOffset+=deleted.length+1+inserted.length;
    parts.push(`<span class="diff-modify" title="修改"><del>${escapeHtml(deleted)}</del><span class="diff-arrow">→</span><ins>${escapeHtml(inserted)}</ins></span>`);
  }
  state.compareAlignment=alignment;return parts.join("");
}
function installCompareSentenceAnchors(before,after){
  const root=$("#compareResult"),points=PaperComparison.sentenceSyncPoints(before,after,state.compareAlignment);
  state.compareSyncPoints=points;
  for(let index=points.length-1;index>=0;index--){const point=domPointAtTextOffset(root,points[index].resultOffset);if(!point)continue;const marker=document.createElement("span");marker.className="diff-sync-anchor";marker.dataset.syncIndex=String(index);marker.setAttribute("aria-hidden","true");const range=document.createRange();range.setStart(point.node,point.offset);range.collapse(true);range.insertNode(marker);}
}
function calculateComparison(before,after,id){
  if(typeof Worker!=="function")return Promise.resolve(PaperComparison.compare(before,after));
  return new Promise((resolve,reject)=>{
    const worker=new Worker("/comparison-worker.js");state.compareWorker=worker;state.compareReject=reject;
    worker.onmessage=event=>{if(event.data.id!==id)return;worker.terminate();if(state.compareWorker===worker){state.compareWorker=null;state.compareReject=null;}if(event.data.error)reject(new Error(event.data.error));else resolve(event.data.segments);};
    worker.onerror=()=>{worker.terminate();if(state.compareWorker===worker){state.compareWorker=null;state.compareReject=null;}reject(new Error("无法加载对比程序，请刷新页面后重试"));};
    worker.postMessage({id,before,after});
  });
}
function cancelComparison(){
  if(state.compareWorker){state.compareWorker.terminate();state.compareWorker=null;const reject=state.compareReject;state.compareReject=null;if(reject)reject(new Error("已更新文段"));}
}
async function compareParagraphs(){
  clearMirrorHighlights();cancelComparison();const id=(state.compareJobId||0)+1;state.compareJobId=id;
  const before=hasDocument()?editorText():"",after=compareText(),result=$("#compareResult");
  state.compareSyncPoints=[];state.compareAlignment=[];
  if(!before&&!after){result.textContent="请先打开文档或使用临时输入，再在左下方输入对比文段。";result.classList.add("placeholder");$("#compareStats").textContent="等待输入";result.removeAttribute("aria-busy");return;}
  if(!after){result.textContent="原文已就绪，请在左下方输入对比文段。";result.classList.add("placeholder");$("#compareStats").textContent=`原文 ${meaningfulTokenCount(diffTokenize(before))} 个单元`;result.removeAttribute("aria-busy");return;}
  result.setAttribute("aria-busy","true");$("#compareStats").textContent="正在计算词级差异…";
  try{
    const segments=await calculateComparison(before,after,id);if(id!==state.compareJobId)return;let deleted=0,inserted=0,modified=0;
    for(const segment of segments){if(segment.type==="delete")deleted+=meaningfulTokenCount(segment.tokens);else if(segment.type==="insert")inserted+=meaningfulTokenCount(segment.tokens);else if(segment.type==="modify")modified+=Math.max(meaningfulTokenCount(segment.deleted),meaningfulTokenCount(segment.inserted));}
    result.innerHTML=renderDiffSegments(segments);result.classList.remove("placeholder");installCompareSentenceAnchors(before,after);
    $("#compareStats").textContent=deleted+inserted+modified===0?"无词语差异":`删除 ${deleted} · 新增 ${inserted} · 修改 ${modified} · 按句对齐`;
    scheduleScrollSyncRebuild();scheduleMirrorSelection();refreshFindHighlight(false);
  }catch(error){if(id!==state.compareJobId)return;result.textContent=error.message;result.classList.add("placeholder");$("#compareStats").textContent="对比失败";}
  finally{if(id===state.compareJobId)result.removeAttribute("aria-busy");}
}
function domText(root){return TextCoordinates.text(root);}
function indexedTokens(text){
  const tokens=[],pattern=/(?:\p{L}\p{M}*)+|\p{N}+|[^\p{L}\p{M}\p{N}\s]/gu;let match;
  while((match=pattern.exec(text)))tokens.push({value:match[0],start:match.index,end:match.index+match[0].length});
  return tokens;
}
function sourceSemanticTokens(text,type){
  const hidden=new Uint8Array(text.length);
  const hide=(start,end)=>{for(let index=Math.max(0,start);index<Math.min(text.length,end);index++)hidden[index]=1;};
  for(const token of HighlightMarkup.scan(text,type).tokens)hide(token.start,token.end);
  if(type==="tex"){
    for(let lineStart=0;lineStart<=text.length;){let lineEnd=text.indexOf("\n",lineStart);if(lineEnd<0)lineEnd=text.length;for(let index=lineStart;index<lineEnd;index++){if(text[index]!=="%")continue;let slashes=0;for(let cursor=index-1;cursor>=lineStart&&text[cursor]==="\\";cursor--)slashes++;if(slashes%2===0){hide(index,lineEnd);break;}}if(lineEnd===text.length)break;lineStart=lineEnd+1;}
    for(const match of text.matchAll(/\\(?:documentclass|usepackage|title|author|date)\s*(?:\[[^\]]*\])?\{[^{}]*\}/g))hide(match.index,match.index+match[0].length);
    for(const match of text.matchAll(/\\begin\{(?:tabular|longtable)\}\{[^{}]*\}|\\begin\{(?:tabular\*|tabularx)\}\{[^{}]*\}\{[^{}]*\}/g))hide(match.index,match.index+match[0].length);
    for(const match of text.matchAll(/\\(?:begin|end)\{[^}]+\}/g))hide(match.index,match.index+match[0].length);
    for(const match of text.matchAll(/\\[A-Za-z@]+\*?/g))hide(match.index,match.index+match[0].length);
  }else if(type==="md"){
    for(const match of text.matchAll(/<!--[\s\S]*?-->/g))hide(match.index,match.index+match[0].length);
  }
  const texSyntax=new Set(["\\","{","}","$","^","_","&"]);
  return indexedTokens(text).filter(token=>!hidden[token.start]&&!(type==="tex"&&texSyntax.has(token.value)));
}
function domSemanticTokens(root){
  const tokens=[],walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node,offset=0;
  while((node=walker.nextNode())){const value=node.nodeValue||"",insideMath=node.parentElement?.closest?.("mjx-container[data-source],.math-token[data-source]");if(!insideMath)for(const token of indexedTokens(value))tokens.push({value:token.value,start:offset+token.start,end:offset+token.end});offset+=value.length;}
  return tokens;
}
function sequentialTokenAlignment(sourceTokens,previewTokens){
  const entries=[];let sourceIndex=0;
  for(let previewIndex=0;previewIndex<previewTokens.length;previewIndex++){
    const previewToken=previewTokens[previewIndex];let bestIndex=-1,bestScore=-1,candidates=0;
    for(let candidate=sourceIndex;candidate<sourceTokens.length&&candidates<32;candidate++){
      if(sourceTokens[candidate].value!==previewToken.value)continue;candidates++;let scan=candidate,look=previewIndex,score=0,steps=0;
      while(scan<sourceTokens.length&&look<previewTokens.length&&look<previewIndex+8&&steps<80){if(sourceTokens[scan].value===previewTokens[look].value){score++;look++;}scan++;steps++;}
      if(score>bestScore){bestScore=score;bestIndex=candidate;if(score>=8)break;}
    }
    if(bestIndex<0)continue;const sourceToken=sourceTokens[bestIndex];entries.push({type:"equal",aStart:sourceToken.start,aEnd:sourceToken.end,bStart:previewToken.start,bEnd:previewToken.end});sourceIndex=bestIndex+1;
  }
  return entries;
}
function previewAlignment(){
  const aText=editorText(),bText=domText($("#preview")),type=documentType(),cache=state.previewAlignmentCache;
  if(cache?.aText===aText&&cache?.bText===bText&&cache?.type===type)return cache;
  const alignment=renderedAlignment($("#preview"),aText,type);if(state.previewDirty){alignment.entries=[];alignment.atoms=[];}
  state.previewAlignmentCache=alignment;return alignment;
}
function renderedAlignment(root,source,type){
  const mapped=type==="tex"?PaperRenderer.sourceMap(root):null;
  return{aText:source,bText:domText(root),type,entries:mapped?.entries||sequentialTokenAlignment(sourceSemanticTokens(source,type),domSemanticTokens(root)),atoms:mapped?.atoms||[]};
}
function revisedPreviewAlignment(){
  const source=compareText(),detected=detectSourceType(source),type=detected==="txt"?documentType():detected;
  return renderedAlignment($("#parallelRevisedPreview"),source,type);
}
function alignmentRange(entry,prefix){return{start:entry[`${prefix}Start`],end:entry[`${prefix}End`]};}
function rangesOverlap(a,b){return a.end>b.start&&a.start<b.end;}
function mergeMirrorRanges(ranges){
  const sorted=ranges.filter(range=>range.end>range.start).sort((a,b)=>a.start-b.start),merged=[];
  for(const range of sorted){const last=merged.at(-1);if(last&&range.start<=last.end+1)last.end=Math.max(last.end,range.end);else merged.push({...range});}
  return merged;
}
function nearestAlignmentRange(entries,index,prefix){
  for(let distance=1;distance<entries.length;distance++)for(const candidateIndex of [index-distance,index+distance]){const entry=entries[candidateIndex];if(!entry||entry.type!=="equal")continue;const range=alignmentRange(entry,prefix);if(range.end>range.start)return range;}
  return null;
}
function directTextCandidate(sourceText,targetText,selection){
  const selected=sourceText.slice(selection.start,selection.end),leading=selected.search(/\S/);if(leading<0)return null;const query=selected.trim();if(query.length<2)return null;
  const matches=[];let cursor=0;while((cursor=targetText.indexOf(query,cursor))>=0){matches.push(cursor);cursor+=Math.max(1,query.length);}if(!matches.length)return null;
  const relative=selection.start/Math.max(1,sourceText.length),best=matches.sort((a,b)=>Math.abs(a/Math.max(1,targetText.length)-relative)-Math.abs(b/Math.max(1,targetText.length)-relative))[0];return{start:best,end:best+query.length};
}
function fallbackProbableRange(sourceText,targetText,selection){const center=Math.round(selection.start/Math.max(1,sourceText.length)*targetText.length),length=Math.max(4,Math.min(80,selection.end-selection.start));return{start:Math.max(0,Math.min(targetText.length,center-Math.floor(length/2))),end:Math.max(0,Math.min(targetText.length,center+Math.ceil(length/2)))};}
function mapAlignmentSelection(entries,selection,fromPrefix,toPrefix,sourceText,targetText,isExact,useDirect=false,allowFallback=true){
  if(useDirect){const direct=directTextCandidate(sourceText,targetText,selection);if(direct)return{exact:[direct],probable:[]};}
  const exact=[],probable=[];let matched=false;
  entries.forEach((entry,index)=>{
    const from=alignmentRange(entry,fromPrefix);if(from.end<=from.start||!rangesOverlap(from,selection))return;matched=true;
    const target=alignmentRange(entry,toPrefix),exactMatch=isExact(entry,fromPrefix,toPrefix);
    if(target.end>target.start){
      if(exactMatch&&entry.linear!==false&&from.end-from.start===target.end-target.start){const left=Math.max(from.start,selection.start)-from.start,right=Math.min(from.end,selection.end)-from.start;exact.push({start:target.start+left,end:target.start+right});}
      else(exactMatch?exact:probable).push(target);
    }else if(!entry.element){const nearest=nearestAlignmentRange(entries,index,toPrefix);if(nearest)probable.push(nearest);}
  });
  if(!matched&&allowFallback){const direct=directTextCandidate(sourceText,targetText,selection);if(direct)exact.push(direct);else probable.push(fallbackProbableRange(sourceText,targetText,selection));}
  const mergedExact=mergeMirrorRanges(exact),mergedProbable=mergeMirrorRanges(probable).filter(range=>!mergedExact.some(exactRange=>rangesOverlap(range,exactRange)));return{exact:mergedExact,probable:mergedProbable};
}
function pairEntryIsExact(entry){return entry.type==="equal";}
function compareEntryIsExact(entry,fromPrefix,toPrefix){
  if(entry.type==="equal")return true;
  if(toPrefix==="result"&&fromPrefix==="old")return entry.type==="delete"||entry.type==="modify-old";
  if(toPrefix==="result"&&fromPrefix==="new")return entry.type==="insert"||entry.type==="modify-new";
  if(fromPrefix==="result"&&toPrefix==="old")return entry.type==="delete"||entry.type==="modify-old";
  if(fromPrefix==="result"&&toPrefix==="new")return entry.type==="insert"||entry.type==="modify-new";
  return false;
}
function domRangeFromOffsets(root,spec){const length=domText(root).length,start=Math.max(0,Math.min(length,spec.start)),end=Math.max(start,Math.min(length,spec.end));if(end<=start)return null;const startPoint=domPointAtTextOffset(root,start),endPoint=domPointAtTextOffset(root,end);if(!startPoint||!endPoint)return null;const range=document.createRange();try{range.setStart(startPoint.node,startPoint.offset);range.setEnd(endPoint.node,endPoint.offset);return range;}catch{return null;}}
function clearMirrorHighlights(){if(globalThis.CSS?.highlights){CSS.highlights.delete("mirror-selection-exact");CSS.highlights.delete("mirror-selection-probable");}$$('.mirror-element-exact,.mirror-element-probable').forEach(element=>element.classList.remove("mirror-element-exact","mirror-element-probable"));}
function paintMirrorHighlights(targets){
  if(!globalThis.CSS?.highlights||!globalThis.Highlight)return;
  const exact=[],probable=[];for(const target of targets){for(const spec of target.mapping.exact){const range=spec.range||domRangeFromOffsets(target.root,spec);if(range)exact.push(range);}for(const spec of target.mapping.probable){const range=spec.range||domRangeFromOffsets(target.root,spec);if(range)probable.push(range);}}
  if(exact.length)CSS.highlights.set("mirror-selection-exact",new Highlight(...exact));if(probable.length)CSS.highlights.set("mirror-selection-probable",new Highlight(...probable));
}
function mirrorMathFromSource(selection){
  for(const entry of previewAlignment().atoms)if(rangesOverlap({start:entry.aStart,end:entry.aEnd},selection))entry.element.classList.add("mirror-element-exact");
}
function sourceSelectionFromPreviewRange(range){
  if(state.previewDirty)return null;
  const selected=offsetsFromRange(range,$("#preview"));if(!selected)return null;const alignment=previewAlignment(),ranges=[];
  for(const entry of alignment.entries){
    const from=alignmentRange(entry,"b");if(!rangesOverlap(from,selected))continue;
    if(entry.linear&&from.end>from.start)ranges.push({start:entry.aStart+Math.max(from.start,selected.start)-from.start,end:entry.aStart+Math.min(from.end,selected.end)-from.start});
    else ranges.push(alignmentRange(entry,"a"));
  }
  for(const entry of alignment.atoms){let intersects=false;try{intersects=range.intersectsNode(entry.element);}catch{}if(intersects)ranges.push(alignmentRange(entry,"a"));}
  const merged=mergeMirrorRanges(ranges);if(!merged.length)return null;const source=editorText();let start=merged[0].start,end=merged.at(-1).end;
  while(start<end&&/\s/u.test(source[start]))start++;while(end>start&&/\s/u.test(source[end-1]))end--;
  return end>start?{start,end,text:source.slice(start,end)}:null;
}
function formattingMarkers(kind,type){
  if(type==="tex")return kind==="bold"?{prefix:"\\textbf{",suffix:"}"}:{prefix:"\\textit{",suffix:"}"};
  if(type==="md")return kind==="bold"?{prefix:"**",suffix:"**"}:{prefix:"*",suffix:"*"};
  return null;
}
function remapAnnotationsForWrap(annotations,start,end,prefixLength,suffixLength){
  const total=prefixLength+suffixLength;
  return annotations.map(annotation=>{
    const mappedStart=annotation.start>=end?annotation.start+total:annotation.start>=start?annotation.start+prefixLength:annotation.start;
    const mappedEnd=annotation.end>end?annotation.end+total:annotation.end>start?annotation.end+prefixLength:annotation.end;
    return{...annotation,start:mappedStart,end:mappedEnd};
  });
}
function restoreSourceSelection(spec){
  requestAnimationFrame(()=>{const range=domRangeFromOffsets($("#editor"),spec);if(!range)return;const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);state.sourceSelection={...spec,text:editorText().slice(spec.start,spec.end)};state.previewSelection=null;scheduleMirrorSelection();});
}
function formatSourceSelection(kind){
  if(!hasDocument())return toast("请先打开文档或使用临时输入");
  const selection=window.getSelection();if(!selection.rangeCount||selection.isCollapsed)return toast("请先在源码或渲染内容中选择文字");
  const range=selection.getRangeAt(0),inSource=$("#editor").contains(range.commonAncestorContainer),inPreview=$("#preview").contains(range.commonAncestorContainer);
  if(!inSource&&!inPreview)return toast("请先在源码或渲染内容中选择文字");
  if(inPreview&&state.previewDirty)return toast("请先将预览修改同步回源码，再添加格式");
  let selected=inSource?offsetsFromRange(range,$("#editor")):sourceSelectionFromPreviewRange(range);if(!selected)return toast("无法将当前选区可靠映射到源码");
  const text=editorText();while(selected.start<selected.end&&/\s/u.test(text[selected.start]))selected.start++;while(selected.end>selected.start&&/\s/u.test(text[selected.end-1]))selected.end--;
  if(selected.start>=selected.end)return toast("请选择包含文字的范围");
  if(/\n\s*\n/u.test(text.slice(selected.start,selected.end)))return toast("一次只能格式化一个段落");
  const type=documentType(),markers=formattingMarkers(kind,type);if(!markers)return toast("TXT 不支持斜体或加粗，请切换为 Markdown 或 LaTeX");
  currentAnnotations();const selectedText=text.slice(selected.start,selected.end),updated=text.slice(0,selected.start)+markers.prefix+selectedText+markers.suffix+text.slice(selected.end);
  state.annotations=remapAnnotationsForWrap(state.annotations,selected.start,selected.end,markers.prefix.length,markers.suffix.length);
  const restored={start:selected.start+markers.prefix.length,end:selected.end+markers.prefix.length};state.sourceSelection={...restored,text:selectedText};state.previewSelection=null;
  renderEditor(updated);setDirty();updateUI();if(inSource)restoreSourceSelection(restored);toast(kind==="bold"?"已在源码中加粗":"已在源码中设为斜体");
}
function findPanelOpen(){return !$("#findPanel").classList.contains("hidden");}
function clearFindHighlights(){
  if(globalThis.CSS?.highlights){CSS.highlights.delete("find-source-current");CSS.highlights.delete("find-related-current");CSS.highlights.delete("find-related-probable");}
  $$(".find-element-current").forEach(element=>element.classList.remove("find-element-current"));
}
function literalFindMatches(text,query){
  if(!query)return[];const escaped=query.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),pattern=new RegExp(escaped,"giu"),matches=[];let match;
  while((match=pattern.exec(text))){matches.push({start:match.index,end:match.index+match[0].length});if(!match[0].length)pattern.lastIndex++;}
  return matches;
}
function updateFindCount(){const total=state.findMatches.length,current=total?state.findIndex+1:0;$("#findCount").textContent=`${current} / ${total}`;$("#findCount").title=`仅统计源码中的 ${total} 处匹配`;}
function currentFindMatch(){return state.findIndex>=0&&state.findIndex<state.findMatches.length?state.findMatches[state.findIndex]:null;}
function findRelatedTargets(spec){
  const targets=[],preview=previewAlignment();
  targets.push({root:$("#preview"),mapping:mapAlignmentSelection(preview.entries,spec,"a","b",preview.aText,preview.bText,pairEntryIsExact,false,false)});
  if(translationComparisonActive())targets.push(...parallelReview.targetsForSourceRanges([...targets[0].mapping.exact,...targets[0].mapping.probable]));
  if($("#paperWrap").classList.contains("view-compare")){
    const texts={old:editorText(),new:compareText(),result:domText($("#compareResult"))},roots={new:$("#compareRevised"),result:$("#compareResult")};
    for(const prefix of ["new","result"])targets.push({root:roots[prefix],mapping:prefix==="result"?mapAlignmentSelection(state.compareAlignment,spec,"old",prefix,texts.old,texts[prefix],compareEntryIsExact,false,false):PaperComparison.mapContinuousSelection(state.compareAlignment,spec,"old",prefix,texts.old,texts[prefix])});
  }
  return targets;
}
function findScrollContainer(root){
  const wrap=$("#paperWrap");if(root===$("#compareResult"))return $("#comparePane");if(root===$("#compareRevised"))return root;
  if(root===$("#editor"))return wrap.classList.contains("view-split")||wrap.classList.contains("view-compare")?root:wrap;
  if(root===$("#preview"))return wrap.classList.contains("view-split")||translationComparisonActive()?root:wrap;return root;
}
function scrollFindRange(root,spec){
  if(!root||!spec||root.getClientRects().length===0)return;const range=spec.range||domRangeFromOffsets(root,spec);if(!range)return;const rect=range.getClientRects()[0]||range.getBoundingClientRect(),container=findScrollContainer(root),containerRect=container.getBoundingClientRect();if(!rect||!container.clientHeight)return;
  const target=container.scrollTop+(rect.top-containerRect.top)-container.clientHeight*.38;container.scrollTo({top:Math.max(0,target),behavior:"smooth"});
}
function refreshFindHighlight(shouldScroll=false){
  clearFindHighlights();if(!findPanelOpen())return;const spec=currentFindMatch();if(!spec)return;const sourceRange=domRangeFromOffsets($("#editor"),spec),exact=[],probable=[],targets=findRelatedTargets(spec);
  for(const target of targets){for(const item of target.mapping.exact){const range=item.range||domRangeFromOffsets(target.root,item);if(range)exact.push(range);}for(const item of target.mapping.probable){const range=item.range||domRangeFromOffsets(target.root,item);if(range)probable.push(range);}}
  if(globalThis.CSS?.highlights&&globalThis.Highlight){if(sourceRange)CSS.highlights.set("find-source-current",new Highlight(sourceRange));if(exact.length)CSS.highlights.set("find-related-current",new Highlight(...exact));if(probable.length)CSS.highlights.set("find-related-probable",new Highlight(...probable));}
  for(const element of $$("#preview [data-source-map=\"atomic\"]")){const start=Number(element.dataset.sourceStart),end=Number(element.dataset.sourceEnd);if(Number.isFinite(start)&&Number.isFinite(end)&&rangesOverlap({start,end},spec))element.classList.add("find-element-current");}
  if(shouldScroll){scrollFindRange($("#editor"),spec);for(const target of targets){const first=target.mapping.exact[0]||target.mapping.probable[0];if(first)scrollFindRange(target.root,first);}const math=$("#preview .find-element-current");if(math&&math.getClientRects().length)math.scrollIntoView({block:"center",behavior:"smooth"});}
}
function selectFindMatch(index,shouldScroll=true){
  if(!state.findMatches.length){state.findIndex=-1;state.sourceSelection=null;updateFindCount();clearFindHighlights();return;}
  state.findIndex=(index+state.findMatches.length)%state.findMatches.length;const spec=currentFindMatch(),text=editorText().slice(spec.start,spec.end);state.sourceSelection={...spec,text};state.previewSelection=null;state.selectedText=text;$("#selectedText").textContent=text;$("#selectedText").dataset.value=text;$("#selectedText").classList.remove("placeholder");updateFindCount();refreshFindHighlight(shouldScroll);
}
function rebuildFindMatches(anchor=null,shouldScroll=true){
  state.findQuery=$("#findInput").value;state.findMatches=literalFindMatches(editorText(),state.findQuery);
  if(!state.findMatches.length)return selectFindMatch(-1,shouldScroll);
  let index=0;if(Number.isFinite(anchor)){const found=state.findMatches.findIndex(match=>match.start>=anchor);index=found>=0?found:0;}selectFindMatch(index,shouldScroll);
}
function moveFindMatch(direction){if(!state.findMatches.length)return;selectFindMatch(state.findIndex+direction,true);}
function openFindPanel(){
  if(!hasDocument())return toast("请先打开文档或使用临时输入");
  hideAnnotationTooltip();const panel=$("#findPanel"),input=$("#findInput");panel.classList.remove("hidden");if(!input.value&&state.sourceSelection?.text&&state.sourceSelection.text.length<=100&&!/\n/.test(state.sourceSelection.text))input.value=state.sourceSelection.text;rebuildFindMatches(state.sourceSelection?.start??null,false);requestAnimationFrame(()=>{input.focus();input.select();refreshFindHighlight(true);});
}
function closeFindPanel(){$("#findPanel").classList.add("hidden");clearFindHighlights();}
function resetFindState(){closeFindPanel();state.findQuery="";state.findMatches=[];state.findIndex=-1;$("#findInput").value="";$("#replaceInput").value="";updateFindCount();}
function remapAnnotationsForReplacement(annotations,start,end,replacementLength){
  const delta=replacementLength-(end-start),mapStart=position=>position<=start?position:position>=end?position+delta:start,mapEnd=position=>position<=start?position:position>=end?position+delta:start+replacementLength;
  return annotations.map(annotation=>({...annotation,start:mapStart(annotation.start),end:mapEnd(annotation.end)})).filter(annotation=>annotation.end>annotation.start);
}
function replaceCurrentFind(){
  const spec=currentFindMatch();if(!spec)return toast("没有可替换的匹配");const replacement=$("#replaceInput").value,text=editorText();currentAnnotations();state.annotations=remapAnnotationsForReplacement(state.annotations,spec.start,spec.end,replacement.length);const updated=text.slice(0,spec.start)+replacement+text.slice(spec.end);renderEditor(updated);setDirty();updateUI();rebuildFindMatches(spec.start+replacement.length,true);toast("已替换并跳到下一处");
}
function updateMirrorSelection(){
  clearMirrorHighlights();const selection=window.getSelection();if(!selection.rangeCount||selection.isCollapsed)return;
  const range=selection.getRangeAt(0),wrap=$("#paperWrap");let root=null;
  if(translationComparisonActive()){
    root=[$("#editor"),$("#compareRevised"),...Object.values(parallelReview.roots())].find(element=>element.contains(range.commonAncestorContainer));
    if(root){
      const targets=parallelInputMirrorTargets(range,root);
      if(targets)paintMirrorHighlights(targets);
      else{
        const mirrored=parallelReview.targets(range,root),original=parallelReview.sourceSelection(range,root);
        const selected=original.range?(original.side==="old"?sourceSelectionFromPreviewRange(original.range):revisedSelectionFromPreviewRange(original.range)):null;
        if(selected)mirrored.push({root:$(original.side==="old"?"#editor":"#compareRevised"),mapping:{exact:[selected],probable:[]}});
        paintMirrorHighlights(mirrored);
      }
    }return;
  }
  if(wrap.classList.contains("view-split"))root=[$("#editor"),$("#preview")].find(element=>element.contains(range.commonAncestorContainer));
  else if(wrap.classList.contains("view-compare"))root=[$("#editor"),$("#compareRevised"),$("#compareResult")].find(element=>element.contains(range.commonAncestorContainer));
  if(!root)return;const selected=offsetsFromRange(range,root),previewSelected=root===$("#preview")?sourceSelectionFromPreviewRange(range):null;if(!selected||(!selected.text.trim()&&!previewSelected))return;const targets=[];
  if(wrap.classList.contains("view-split")){
    const alignment=previewAlignment(),from=root===$("#editor")?"a":"b",to=from==="a"?"b":"a",targetRoot=from==="a"?$("#preview"):$("#editor"),sourceText=from==="a"?alignment.aText:alignment.bText,targetText=from==="a"?alignment.bText:alignment.aText;
    targets.push({root:targetRoot,mapping:from==="b"?{exact:previewSelected?[previewSelected]:[],probable:[]}:mapAlignmentSelection(alignment.entries,selected,from,to,sourceText,targetText,pairEntryIsExact,false,false)});if(from==="a")mirrorMathFromSource(selected);
  }else{
    const prefix=root===$("#editor")?"old":root===$("#compareRevised")?"new":"result",roots={old:$("#editor"),new:$("#compareRevised"),result:$("#compareResult")},texts={old:editorText(),new:compareText(),result:domText($("#compareResult"))};
    for(const targetPrefix of ["old","new","result"]){if(targetPrefix===prefix)continue;targets.push({root:roots[targetPrefix],mapping:targetPrefix==="result"?mapAlignmentSelection(state.compareAlignment,selected,prefix,targetPrefix,texts[prefix],texts[targetPrefix],compareEntryIsExact,false):PaperComparison.mapContinuousSelection(state.compareAlignment,selected,prefix,targetPrefix,texts[prefix],texts[targetPrefix])});}
  }
  paintMirrorHighlights(targets);
}
function parallelInputMirrorTargets(range,root){
  const source=root===$("#editor")||root===$("#preview"),revised=root===$("#compareRevised")||root===$("#parallelRevisedPreview");if(!source&&!revised)return null;
  const side=source?"old":"new",input=$(source?"#editor":"#compareRevised"),preview=$(source?"#preview":"#parallelRevisedPreview"),fromInput=root===input,alignment=source?previewAlignment():revisedPreviewAlignment();
  const selected=fromInput?offsetsFromRange(range,input):source?sourceSelectionFromPreviewRange(range):revisedSelectionFromPreviewRange(range);if(!selected?.text.trim())return[];
  const mapping=fromInput?mapAlignmentSelection(alignment.entries,selected,"a","b",alignment.aText,alignment.bText,pairEntryIsExact,false,false):{exact:[],probable:[]};
  const projected=fromInput?[...mapping.exact,...mapping.probable]:[{...offsetsFromRange(range,preview),range:range.cloneRange()}];
  if(fromInput)for(const atom of alignment.atoms)if(rangesOverlap(alignmentRange(atom,"a"),selected)){
    atom.element.classList.add("mirror-element-exact");const atomRange=document.createRange();atomRange.selectNode(atom.element);projected.push({start:atom.bStart,end:atom.bEnd,range:atomRange});
  }
  // 同版本左侧沿用分屏的精确映射；翻译与跨修订版本仍按已记录的整句对应。
  const targets=parallelReview.targetsForSourceRanges(projected,side).filter(target=>target.root!==preview);
  if(fromInput&&parallelReview.roots().left===preview)targets.push({root:preview,mapping});
  if(!fromInput)targets.push({root:input,mapping:{exact:[selected],probable:[]}});
  return targets;
}
function scheduleMirrorSelection(){clearTimeout(state.mirrorTimer);state.mirrorTimer=setTimeout(updateMirrorSelection,45);}
function scheduleParagraphComparison(){clearTimeout(state.compareTimer);cancelComparison();state.compareJobId=(state.compareJobId||0)+1;if(!$("#paperWrap").classList.contains("view-compare")){if(translationComparisonActive())schedulePreview();return;}state.compareTimer=setTimeout(compareParagraphs,120);}
function setView(view){
  if(view==="translate"&&state.previewDirty){syncPreviewToSource();if(state.previewDirty)return;}
  clearParallelInputActivity();
  clearTimeout(state.parallelTimer);state.parallelTimer=null;parallelReview.stop();
  clearMirrorHighlights();cancelComparison();state.compareJobId=(state.compareJobId||0)+1;
  $("#promptTargetRow").classList.toggle("hidden",view!=="compare"&&view!=="translate");
  const wrap=$("#paperWrap");wrap.classList.remove("view-source","view-split","view-preview","view-compare","view-translate");wrap.classList.add(`view-${view}`);$$('.view-btn').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
  $("#preview").contentEditable=view==="translate"?"false":"true";$(".preview-label").innerHTML=view==="translate"?"ORIGINAL <span>原文渲染</span>":"LIVE PREVIEW <span>可直接编辑</span>";
  selectionAssistant?.beforeRender("source",editorText());selectionAssistant?.beforeRender("compare",compareText());
  if(view==="translate"){
    // 移动同一个输入框，保持临时内容、批注与现有输入事件，不建立第二份正文状态。
    $("#parallelSourceInputHost").append($("#editor"));$("#parallelDraftHost").append($(".compare-revised-panel"));parallelReview.setVersions($("#parallelSourceVersion").value,$("#parallelTranslationVersion").value);
    if(state.temporary&&!editorText().trim())toggleParallelSource(true);
  }else{
    const pane=$(".source-pane"),revised=$(".compare-revised-panel");pane.append(revised);pane.insertBefore($("#editor"),revised);toggleParallelInput(wrap.dataset.parallelInput||"source",false);$("#preview").classList.remove("parallel-hidden");
  }
  if(view==="compare"){clearTimeout(state.compareTimer);compareParagraphs();$("#syncPreviewBtn").classList.add("hidden");}
  else{if(state.previewDirty)$("#syncPreviewBtn").classList.remove("hidden");if(view==="split"||view==="preview"||view==="translate")schedulePreview();}
  selectionAssistant?.afterRender("source");selectionAssistant?.afterRender("compare");glossaryHighlighter.schedule();manualHighlightLayer.schedule();requestAnimationFrame(()=>refreshFindHighlight(true));
}

const TRANSLATION_SETTINGS_KEY="margin.translationSettings.v1";
let translationPromptDefinitions=null,translationPromptDrafts={},editingTranslationPrompt=null;
function translationPromptProfileFor(provider,model=""){
  return /translategemma/i.test(model)?"translategemma":provider==="ollama"?"ollama":"llm";
}
function captureTranslationPromptDraft(){
  const profile=editingTranslationPrompt,definition=translationPromptDefinitions?.[profile];if(!definition)return;
  const prompt={system:profile==="translategemma"?"":$("#translationSystemPrompt").value,user:$("#translationUserPrompt").value};
  if(prompt.system===definition.system&&prompt.user===definition.user)delete translationPromptDrafts[profile];
  else translationPromptDrafts[profile]=prompt;
}
function showTranslationPrompt(profile){
  const definition=translationPromptDefinitions?.[profile];if(!definition)return;
  editingTranslationPrompt=profile;const prompt=translationPromptDrafts[profile]||definition;
  $("#translationPromptProfile").value=profile;$("#translationSystemPrompt").value=prompt.system??definition.system;$("#translationUserPrompt").value=prompt.user??definition.user;
  $("#translationSystemPromptRow").classList.toggle("hidden",profile==="translategemma");
  $("#translationSystemPrompt").disabled=false;$("#translationUserPrompt").disabled=false;$("#resetTranslationPrompt").disabled=false;
  $("#translationPromptNote").textContent=profile==="translategemma"?"此模板用于名称含 TranslateGemma 的模型，只发送一条用户消息。":"系统 Prompt 设置规则，用户 Prompt 包含待译原文。可以修改后保存，空系统 Prompt 表示不发送系统消息。";
}
function updateTranslationPromptEditor(provider=$("#settingsEngineSelect").value){
  captureTranslationPromptDraft();const isModel=provider==="llm"||provider==="ollama";
  $("#translationPromptSection").classList.toggle("hidden",!isModel);$("#translationApiPromptNote").classList.toggle("hidden",isModel);
  if(!isModel)return;const model=provider==="ollama"?$("#ollamaModel").value:$("#llmModel").value;showTranslationPrompt(translationPromptProfileFor(provider,model));
}
async function loadTranslationPromptDefinitions(){
  if(translationPromptDefinitions)return;
  const data=await api("/api/translation/prompts");translationPromptDefinitions=data.profiles;
}
function resetTranslationPrompt(){
  if(!editingTranslationPrompt||!translationPromptDefinitions)return;delete translationPromptDrafts[editingTranslationPrompt];showTranslationPrompt(editingTranslationPrompt);
}
function loadTranslationSettings(){
  const defaults={prompts:{},provider:"google_free",baidu:{appId:"",secretKey:""},google_cloud:{apiKey:""},llm:{url:"",model:"",apiKey:""},ollama:{url:"http://localhost:11434",model:"",sourceLanguage:"en"}};
  try{const saved=JSON.parse(localStorage.getItem(TRANSLATION_SETTINGS_KEY)||"{}");return{...defaults,...saved,prompts:saved.prompts&&typeof saved.prompts==="object"?saved.prompts:{},baidu:{...defaults.baidu,...(saved.baidu||{})},google_cloud:{...defaults.google_cloud,...(saved.google_cloud||{})},llm:{...defaults.llm,...(saved.llm||{})},ollama:{...defaults.ollama,...(saved.ollama||{})}};}catch{return defaults;}
}
function storeTranslationSettings(config){try{localStorage.setItem(TRANSLATION_SETTINGS_KEY,JSON.stringify(config));}catch{}}
function translationSettingsValid(provider,config=loadTranslationSettings()){
  if(provider==="baidu")return Boolean(config.baidu.appId.trim()&&config.baidu.secretKey.trim());
  if(provider==="google_cloud")return Boolean(config.google_cloud.apiKey.trim());
  if(provider==="llm")return Boolean(config.llm.url.trim()&&config.llm.model.trim());
  if(provider==="ollama")return Boolean(config.ollama.url.trim()&&config.ollama.model.trim());
  return true;
}
function showTranslationSettingsFields(provider){$$('.engine-fields').forEach(group=>group.classList.toggle('hidden',group.dataset.engine!==provider));$("#translationSettingsError").classList.add("hidden");updateTranslationPromptEditor(provider);}
async function openTranslationSettings(provider=$("#translationEngine").value){
  const config=loadTranslationSettings();translationPromptDrafts=JSON.parse(JSON.stringify(config.prompts||{}));editingTranslationPrompt=null;$("#settingsEngineSelect").value=provider;$("#baiduAppId").value=config.baidu.appId;$("#baiduSecretKey").value=config.baidu.secretKey;$("#googleCloudKey").value=config.google_cloud.apiKey;$("#llmUrl").value=config.llm.url;$("#llmModel").value=config.llm.model;$("#llmApiKey").value=config.llm.apiKey;$("#ollamaUrl").value=config.ollama.url;$("#ollamaModel").value=config.ollama.model;$("#ollamaSourceLanguage").value=config.ollama.sourceLanguage;showTranslationSettingsFields(provider);$("#translationSettingsDialog").showModal();
  try{await loadTranslationPromptDefinitions();updateTranslationPromptEditor(provider);}catch(error){$("#translationPromptNote").textContent="无法读取默认 Prompt，请重启应用后重试："+error.message;}
}
function showTranslationSettingsError(message){const el=$("#translationSettingsError");el.textContent=message;el.classList.remove("hidden");}
function saveTranslationSettings(){
  const provider=$("#settingsEngineSelect").value,config=loadTranslationSettings();
  config.provider=provider;config.baidu={appId:$("#baiduAppId").value.trim(),secretKey:$("#baiduSecretKey").value.trim()};config.google_cloud={apiKey:$("#googleCloudKey").value.trim()};config.llm={url:$("#llmUrl").value.trim(),model:$("#llmModel").value.trim(),apiKey:$("#llmApiKey").value.trim()};config.ollama={url:$("#ollamaUrl").value.trim()||"http://localhost:11434",model:$("#ollamaModel").value.trim(),sourceLanguage:$("#ollamaSourceLanguage").value};
  if(!translationSettingsValid(provider,config)){const message=provider==="baidu"?"百度翻译需要 APP ID 和密钥。":provider==="google_cloud"?"Google Cloud 翻译需要 API Key。":provider==="ollama"?"请填写 Ollama 地址，并读取或输入模型名称。":"LLM 翻译需要接口 URL 和指定的模型名称。";return showTranslationSettingsError(message);}
  captureTranslationPromptDraft();
  for(const [profile,prompt]of Object.entries(translationPromptDrafts)){if(!/\{\{\s*TEXT\s*\}\}/.test(prompt.user||""))return showTranslationSettingsError(`${translationPromptDefinitions?.[profile]?.label||profile} 的用户 Prompt 需要保留 {{TEXT}}。`);}
  config.prompts=JSON.parse(JSON.stringify(translationPromptDrafts));storeTranslationSettings(config);$("#translationEngine").value=provider;$("#translationSettingsDialog").close();scheduleParallelTranslation();toast("翻译设置与 Prompt 已保存，并已设为默认引擎");
}
async function loadOllamaModels(){
  const button=$("#loadOllamaModels"),status=$("#ollamaModelStatus");button.disabled=true;status.textContent="正在读取模型…";
  try{const data=await api("/api/ollama/models",{method:"POST",body:JSON.stringify({settings:{url:$("#ollamaUrl").value.trim()||"http://localhost:11434"}})});$("#ollamaModelList").innerHTML=data.models.map(name=>`<option value="${escapeAttr(name)}"></option>`).join("");if(!$("#ollamaModel").value&&data.models.length)$("#ollamaModel").value=data.models[0];updateTranslationPromptEditor();status.textContent=data.models.length?`找到 ${data.models.length} 个本机模型，可选择或手动输入名称`:"没有已安装模型，请先在 Ollama 中安装翻译模型";}catch(error){status.textContent=error.message;}finally{button.disabled=false;}
}
function initTranslationSettings(){const config=loadTranslationSettings();$("#translationEngine").value=config.provider||"google_free";}
function liveTranslatableSelection(){
  const selection=window.getSelection();if(!selection.rangeCount||selection.isCollapsed)return"";
  const range=selection.getRangeAt(0),container=range.commonAncestorContainer;
  if($("#preview").contains(container))return sourceSelectionFromPreviewRange(range)?.text.trim()||TextCoordinates.normalize(range.toString()).trim();
  if(translationComparisonActive()&&Object.values(parallelReview.roots()).some(root=>root.contains(container)))return selectionFromParallelRange(range)?.selection?.text.trim()||TextCoordinates.normalize(range.toString()).trim();
  const allowed=$("#editor").contains(container)||$("#compareRevised").contains(container)||$("#compareResult").contains(container);
  return allowed?TextCoordinates.normalize(range.toString()).trim():"";
}
function revealTranslationResult(){
  $$('.tab').forEach(tab=>tab.classList.toggle('active',tab.dataset.tab==="translate"));
  $$('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id==="translatePanel"));
  requestAnimationFrame(()=>{const panel=$("#translatePanel"),card=$(".translation-card");const top=panel.scrollTop+card.getBoundingClientRect().top-panel.getBoundingClientRect().top-4;panel.scrollTo({top:Math.max(0,top),behavior:"smooth"});});
}
const translationView=new TranslationView($("#translationText"),{prepare:source=>prepareTranslationText(source,translationView.sourceText||editorText()),detectType:detectSourceType,md:renderMarkdown,tex:renderTex,txt:renderPlain});
try{const mode=localStorage.getItem("margin.translationRenderMode")||"auto";if(["auto","tex","md","txt"].includes(mode)){$("#translationRenderMode").value=mode;translationView.setMode(mode);}}catch{}
function clearTranslationProtectionWarning(){
  state.translationProtectionFallback=null;$("#translationProtectionWarning").classList.add("hidden");
}
function offerTranslationProtectionOverride(error){
  if(error.code!=="translation_protection"||typeof error.translation!=="string"||!error.translation.trim())return false;
  state.translationProtectionFallback=error.translation;translationView.showMessage(error.message);
  $("#translationProtectionWarning").classList.remove("hidden");return true;
}
async function ignoreTranslationProtectionWarning(){
  if(state.translationProtectionFallback===null)return;
  const text=state.translationProtectionFallback;clearTranslationProtectionWarning();await translationView.setText(text);toast("已忽略本次格式保留问题，使用当前译文");
}
async function streamLLMTranslation(payload,view=translationView,{signal,onText=()=>{}}={}){
  const response=await fetch("/api/translate/stream",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal});
  if(!response.ok){let message=`流式翻译请求失败（HTTP ${response.status}）`;try{const data=await response.json();message=data.error||message;}catch{}throw new Error(message);}
  if(!response.body)throw new Error("当前浏览器不支持流式读取");
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8");let buffer="",received=false;
  const consume=line=>{if(!line.trim()||signal?.aborted)return;let event;try{event=JSON.parse(line);}catch{return;}if(event.type==="error"){const error=new Error(event.error||"LLM 流式翻译失败");error.code=event.code;error.translation=event.translation;throw error;}if(event.type==="text"){received=true;view.setText(event.text,{streaming:true});onText();}};
  try{while(true){const {value,done}=await reader.read();if(signal?.aborted)return;buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});let newline;while((newline=buffer.indexOf("\n"))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);consume(line);}if(done)break;}
  if(buffer.trim())consume(buffer);if(!received)throw new Error("翻译模型没有返回可显示的流式译文");await view.flush();onText();}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function translationPayload(text=""){
  const config=loadTranslationSettings(),provider=$("#translationEngine").value,settings={...(config[provider]||{}),sourceFormat:documentType()};
  if(provider==="llm"||provider==="ollama"){const profile=translationPromptProfileFor(provider,settings.model);if(config.prompts[profile])settings.prompt=config.prompts[profile];}
  return{text,target:"zh-CN",provider,settings,glossaryPreset:glossaryManager.activeName};
}
function waitForFreeTranslation(seconds,{signal,onWait,limited}){
  return new Promise((resolve,reject)=>{
    let timer;const end=performance.now()+seconds*1000;
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener("abort",abort);};
    const abort=()=>{cleanup();reject(new DOMException("翻译已取消","AbortError"));};
    const tick=()=>{if(signal?.aborted)return abort();const remaining=Math.max(0,Math.ceil((end-performance.now())/1000));if(!remaining){cleanup();resolve();return;}onWait(`免密翻译${limited?"暂时限流":"正在排队"}，${remaining} 秒后${limited?"重试":"继续"}…`);timer=setTimeout(tick,Math.min(1000,end-performance.now()));};
    signal?.addEventListener("abort",abort,{once:true});tick();
  });
}
async function requestFreeTranslation(payload,{signal,onWait=()=>{}}={}){
  const started=performance.now();let retries=0;
  try{while(true){
    if(signal?.aborted)throw new DOMException("翻译已取消","AbortError");
    try{return await api("/api/translate",{method:"POST",body:JSON.stringify(payload),signal});}
    catch(error){
      if(signal?.aborted||error.name==="AbortError")throw new DOMException("翻译已取消","AbortError");
      if(!["translation_wait","translation_rate_limited"].includes(error.code))throw error;
      const seconds=Number(error.retryAfter),limited=error.code==="translation_rate_limited"||error.retryReason==="cooldown";
      if(!Number.isFinite(seconds)||seconds<=0)throw error;
      if(error.code==="translation_rate_limited"&&++retries>2)throw new Error("免密翻译仍受到限流，已停止自动重试；请稍后继续，或切换其他翻译引擎。");
      if(seconds>120||performance.now()-started+seconds*1000>180000)throw new Error(`免密翻译需要等待 ${Math.ceil(seconds)} 秒，已暂停自动重试；请稍后继续，或切换其他翻译引擎。`);
      await waitForFreeTranslation(seconds,{signal,onWait,limited});
    }
  }}finally{onWait(null);}
}
async function requestRenderedTranslation(payload,{view=translationView,signal,onText=()=>{},onWait=()=>{}}={}){
  if(payload.provider==="llm"||payload.provider==="ollama")return streamLLMTranslation(payload,view,{signal,onText});
  // 普通翻译接口不理解本地高亮命令，只发送去掉外壳的正文；不改输入框。
  payload={...payload,text:HighlightMarkup.strip(payload.text,payload.settings?.sourceFormat||"tex")};
  const result=payload.provider==="google_free"?await requestFreeTranslation(payload,{signal,onWait}):await api("/api/translate",{method:"POST",body:JSON.stringify(payload),signal});if(signal?.aborted)return;await view.setText(result.translation);onText();
}
const parallelReview=new ParallelReview({originalRoot:$("#preview"),originalTranslationRoot:$("#parallelTranslation"),revisedRoot:$("#parallelRevisedPreview"),revisedTranslationRoot:$("#parallelRevisedTranslation"),sourceDiffRoot:$("#parallelSourceDiff"),translationDiffRoot:$("#parallelTranslationDiff"),renderers:{detectType:detectSourceType,tex:renderTex,md:renderMarkdown,txt:renderPlain},request:requestRenderedTranslation,
  onStatus:({message,running,completed=0,total=0,failure})=>{
    $("#parallelTranslationStatus").textContent=message;$(".parallel-status").classList.toggle("has-error",Boolean(failure));
    $("#pauseParallelTranslation").classList.toggle("hidden",!running&&(!total||completed===total));$("#pauseParallelTranslation").textContent=running?"暂停":"继续";
    $("#ignoreParallelProtection").classList.toggle("hidden",!(failure?.error.code==="translation_protection"&&failure.error.translation));
    $(".parallel-paper").setAttribute("aria-busy",String(running));
  },onChange:()=>{scheduleScrollSyncRebuild();scheduleMirrorSelection();refreshFindHighlight(false);}});
const parallelInputActivity={keys:new Set(),composing:new Set(),mouseDown:null};
async function renderParallelSourceDiff(source){
  const revised=compareText(),format=detectSourceType(revised)==="txt"?documentType():detectSourceType(revised),root=$("#parallelRevisedPreview"),epoch=state.documentEpoch;
  root.innerHTML=revised.trim()?(format==="tex"?renderTex(revised):format==="md"?renderMarkdown(revised):renderPlain(revised)):"";
  await PaperRenderer.typesetMath(root,window.MathJax);
  // 光标活动可以推迟网络翻译，但不应使当前内容的本地差异失效。
  if(translationComparisonActive()&&epoch===state.documentEpoch&&source===editorText()&&revised===compareText())parallelReview.refreshSourceDiff(documentType(),revised.trim()?format:null);
}
function clearParallelInputActivity(){parallelInputActivity.keys.clear();parallelInputActivity.composing.clear();parallelInputActivity.mouseDown=null;}
function parallelInputBusy(){return parallelInputActivity.keys.size>0||parallelInputActivity.composing.size>0||parallelInputActivity.mouseDown!==null;}
function deferParallelTranslationForActivity(){
  if(!translationComparisonActive()||parallelReview.paused)return;
  // 只延后待完成的翻译；光标操作本身不应重建已经完成的译文或标记文档已修改。
  if(state.parallelTimer!==null||parallelReview.preparing||parallelReview.original.running||parallelReview.revised.running)scheduleParallelTranslation();
}
function scheduleParallelTranslation({force=false,immediate=false}={}){
  clearTimeout(state.parallelTimer);if(!translationComparisonActive())return;parallelReview.invalidate();const generation=parallelReview.generation;
  state.parallelTimer=setTimeout(async()=>{
    state.parallelTimer=null;
    if(generation!==parallelReview.generation||!translationComparisonActive())return;if(!hasDocument()||!editorText().trim()){parallelReview.reset();if(state.temporary)$("#parallelTranslationStatus").textContent="输入原文后自动翻译";return;}
    if(!immediate&&parallelInputBusy())return;
    const payload=translationPayload();if(!translationSettingsValid(payload.provider)){parallelReview.invalidate();$("#parallelTranslationStatus").textContent="请在右侧设置翻译引擎的地址、模型或密钥";return;}
    try{
      if(immediate){
        // 手动触发时先渲染最新输入，避免 180ms 的预览任务尚未执行就翻译旧内容。
        clearTimeout(state.renderTimer);state.renderTimer=null;await renderPreview({scheduleTranslation:false});
        if(generation!==parallelReview.generation||!translationComparisonActive())return;
      }
      const revised=compareText(),format=detectSourceType(revised)==="txt"?documentType():detectSourceType(revised),root=$("#parallelRevisedPreview");
      root.innerHTML=revised.trim()?(format==="tex"?renderTex(revised):format==="md"?renderMarkdown(revised):renderPlain(revised)):"";
      await PaperRenderer.typesetMath(root,window.MathJax);if(generation!==parallelReview.generation||!translationComparisonActive())return;
      const options={payload,format:documentType(),glossary:glossaryManager.presets[glossaryManager.activeName]||[]};
      await parallelReview.start(options,revised.trim()?{...options,format}:null,{force});
    }
    catch(error){if(error.name!=="AbortError")$("#parallelTranslationStatus").textContent=`翻译失败：${error.message}`;}
  },immediate?0:2500);
}
function revisedSelectionFromPreviewRange(range){
  const root=$("#parallelRevisedPreview"),selected=offsetsFromRange(range,root);if(!selected)return null;
  const source=compareText(),{entries,atoms}=revisedPreviewAlignment(),ranges=[];
  for(const entry of entries){const from=alignmentRange(entry,"b");if(!rangesOverlap(from,selected))continue;if(entry.linear)ranges.push({start:entry.aStart+Math.max(from.start,selected.start)-from.start,end:entry.aStart+Math.min(from.end,selected.end)-from.start});else ranges.push(alignmentRange(entry,"a"));}
  for(const atom of atoms)if(range.intersectsNode(atom.element))ranges.push(alignmentRange(atom,"a"));
  const merged=mergeMirrorRanges(ranges);if(!merged.length)return null;const start=merged[0].start,end=merged.at(-1).end;return{start,end,text:source.slice(start,end)};
}
function selectionFromParallelRange(range){
  const root=Object.values(parallelReview.roots()).find(root=>root.contains(range.commonAncestorContainer));if(!root)return null;
  if(root===$("#preview"))return{side:"old",selection:sourceSelectionFromPreviewRange(range)};
  if(root===$("#parallelRevisedPreview"))return{side:"new",selection:revisedSelectionFromPreviewRange(range)};
  const original=parallelReview.sourceSelection(range,root);return{side:original.side,selection:original.range?(original.side==="old"?sourceSelectionFromPreviewRange(original.range):revisedSelectionFromPreviewRange(original.range)):null};
}
function toggleParallelInput(target,open){
  const wrap=$("#paperWrap"),source=target==="source";wrap.dataset.parallelInput=target;wrap.classList.toggle("draft-open",open);
  $("#parallelSourceInputHost").classList.toggle("hidden",!source);$("#parallelDraftHost").classList.toggle("hidden",source);
  for(const [button,active]of [[$("#toggleParallelSource"),open&&source],[$("#toggleParallelDraft"),open&&!source]]){button.classList.toggle("active",active);button.setAttribute("aria-expanded",String(active));}
  scheduleScrollSyncRebuild();if(open)$(source?"#editor":"#compareRevised").focus();
}
function toggleParallelSource(open=!($("#paperWrap").classList.contains("draft-open")&&$("#paperWrap").dataset.parallelInput==="source")){
  if(open&&!hasDocument()){startTemporary();return;}toggleParallelInput("source",open);
}
function toggleParallelDraft(open=!($("#paperWrap").classList.contains("draft-open")&&$("#paperWrap").dataset.parallelInput==="compare")){
  toggleParallelInput("compare",open);
}
async function translateSelection(options={}) {
  if(options instanceof Event)options={};if(state.translating)return;
  const liveText=liveTranslatableSelection();if(liveText)captureSelection();
  const useFullText=Boolean(options.fullTextWhenEmpty&&!liveText);
  if(useFullText&&translationComparisonActive()){scheduleParallelTranslation({immediate:true});return;}
  const text=liveText||(useFullText&&hasDocument()?editorText():state.selectedText.trim());
  if(!text)return toast(options.fullTextWhenEmpty?"请先打开文档或使用临时输入":"请先选择要翻译的文字");
  if(useFullText){const preview=text.length>220?`${text.slice(0,220)}…`:text;$("#selectedText").textContent=`全文（${text.length} 字符）\n${preview}`;$("#selectedText").classList.remove("placeholder");}
  const config=loadTranslationSettings(),provider=$("#translationEngine").value;config.provider=provider;storeTranslationSettings(config);
  if(!translationSettingsValid(provider,config)){openTranslationSettings(provider);return toast("请先完成该翻译引擎的设置");}
  translationView.sourceText=text;clearTranslationProtectionWarning();state.translating=true;translationView.showMessage("正在连接翻译模型…");$("#translateBtn").disabled=true;$(".translation-card").classList.toggle("streaming",provider==="llm"||provider==="ollama");
  if(options.autoReveal)revealTranslationResult();
  try{await requestRenderedTranslation(translationPayload(text),{onWait:message=>{if(message)translationView.showMessage(message);}});}
  catch(e){if(!offerTranslationProtectionOverride(e)){clearTranslationProtectionWarning();translationView.showMessage(e.message);}toast(e.message);}finally{state.translating=false;$("#translateBtn").disabled=false;$(".translation-card").classList.remove("streaming");}
}
function captureSelection(){
  const selection=window.getSelection();if(!selection.rangeCount||selection.isCollapsed)return;
  const range=selection.getRangeAt(0);
  if(translationComparisonActive()){
    const related=selectionFromParallelRange(range);if(related?.selection){
      state.sourceSelection=related.side==="old"?related.selection:null;state.compareSelection=related.side==="new"?related.selection:null;state.previewSelection=null;state.selectedText=related.selection.text.trim();
      $("#selectedText").textContent=state.selectedText;$("#selectedText").dataset.value=state.selectedText;$("#selectedText").classList.remove("placeholder");return;
    }
  }
  const inSource=$("#editor").contains(range.commonAncestorContainer),inPreview=$("#preview").contains(range.commonAncestorContainer),inRevised=$("#compareRevised").contains(range.commonAncestorContainer),inComparison=$("#compareResult").contains(range.commonAncestorContainer);
  if(!inSource&&!inPreview&&!inRevised&&!inComparison)return;
  const previewSource=inPreview?sourceSelectionFromPreviewRange(range):null,text=TextCoordinates.normalize(previewSource?.text||range.toString()).trim();if(!text)return;
  state.selectedText=text;
  if(inSource){state.sourceSelection=offsetsFromRange(range);state.previewSelection=null;state.compareSelection=null;}
  else if(inPreview){state.previewSelection=offsetsFromRange(range,$("#preview"));state.sourceSelection=previewSource;state.compareSelection=null;}
  else if(inRevised){state.compareSelection=offsetsFromRange(range,$("#compareRevised"));state.sourceSelection=null;state.previewSelection=null;}
  else{state.sourceSelection=null;state.previewSelection=null;state.compareSelection=null;}
  $("#selectedText").textContent=text;$("#selectedText").dataset.value=text;$("#selectedText").classList.remove("placeholder");
}
let tooltipAnchor=null,tooltipHideTimer=null;
function positionAnnotationTooltip(){
  if(!tooltipAnchor||!tooltipAnchor.isConnected)return hideAnnotationTooltip();
  const tooltip=$("#annotationTooltip"),rect=tooltipAnchor.getBoundingClientRect(),edge=16;
  tooltip.style.maxHeight=`${Math.max(140,Math.min(420,window.innerHeight-edge*2))}px`;
  tooltip.style.left="0px";tooltip.style.top="0px";
  const width=tooltip.offsetWidth,height=tooltip.offsetHeight;
  const left=Math.min(Math.max(edge,rect.left),Math.max(edge,window.innerWidth-width-edge));
  let top=rect.top-height-10;if(top<edge)top=rect.bottom+10;if(top+height>window.innerHeight-edge)top=Math.max(edge,window.innerHeight-height-edge);
  tooltip.style.left=`${left}px`;tooltip.style.top=`${top}px`;
  const text=$("#annotationTooltipText");tooltip.classList.toggle("scrollable",text.scrollHeight>text.clientHeight+1);
}
function showAnnotationTooltip(anchor){
  clearTimeout(tooltipHideTimer);tooltipAnchor=anchor;const annotations=anchor.dataset.annotationTarget==="compare"?state.compareAnnotations:state.annotations,annotation=annotations.find(item=>item.id===anchor.dataset.id);$("#annotationTooltipText").textContent=annotation?.comment||anchor.dataset.comment||"";const tooltip=$("#annotationTooltip");tooltip.classList.add("visible");tooltip.setAttribute("aria-hidden","false");requestAnimationFrame(positionAnnotationTooltip);
}
function scheduleHideAnnotationTooltip(){clearTimeout(tooltipHideTimer);tooltipHideTimer=setTimeout(hideAnnotationTooltip,180);}
function hideAnnotationTooltip(){const tooltip=$("#annotationTooltip");tooltip.classList.remove("visible","scrollable");tooltip.setAttribute("aria-hidden","true");tooltipAnchor=null;}
function inlineAnnotated(text,annotations){let out=text,cursor=text.length+1;[...annotations].sort((a,b)=>b.start-a.start).forEach(a=>{if(a.end<=cursor){out=out.slice(0,a.start)+`【${out.slice(a.start,a.end)}（${a.comment}）】`+out.slice(a.end);cursor=a.start;}});return out;}
function selectedAnnotatedText(text,annotations,selection){
  if(!selection||selection.start<0||selection.end>text.length||selection.start>=selection.end)return "";
  const start=selection.start,end=selection.end,selected=text.slice(start,end);
  const selectedAnnotations=annotations.filter(a=>a.start<end&&a.end>start).map(a=>({...a,start:Math.max(a.start,start)-start,end:Math.min(a.end,end)-start}));
  return inlineAnnotated(selected,selectedAnnotations);
}
function promptPayload(){
  const useCompare=!$("#promptTargetRow").classList.contains("hidden")&&$("#promptTarget").value==="compare";
  if(useCompare){currentCompareAnnotations();return{text:compareText(),annotations:state.compareAnnotations,selection:state.compareSelection,label:"对比文段"};}
  currentAnnotations();return{text:editorText(),annotations:state.annotations,selection:state.sourceSelection,label:"源码"};
}
function applyTemplate(template,payload=promptPayload()){const {text,annotations,selection}=payload,comments=[...annotations].sort((a,b)=>a.start-b.start).map((a,i)=>`${i+1}. ${text.slice(a.start,a.end)} -> ${a.comment}`).join("\n");const values={ANNOTATED_TEXT:inlineAnnotated(text,annotations),PLAIN_TEXT:text,COMMENTS:comments,SELECTED_ANNOTATED_TEXT:selectedAnnotatedText(text,annotations,selection)};return template.replace(/\{\{\s*(ANNOTATED_TEXT|PLAIN_TEXT|COMMENTS|SELECTED_ANNOTATED_TEXT)\s*\}\}/g,(_,key)=>values[key]);}
async function copyPrompt(){if(!hasDocument())return toast("请先打开文档或使用临时输入");let payload=promptPayload();if(state.stripHighlightOnCopy)payload=HighlightMarkup.cleanPayload(payload,payload.label==="对比文段"?comparisonInputType():documentType());if(!payload.text.trim())return toast(`${payload.label}还没有内容`);const name=$("#templateSelect").value,template=state.templates[name]||"{{ANNOTATED_TEXT}}";if(/\{\{\s*SELECTED_ANNOTATED_TEXT\s*\}\}/.test(template)&&!selectedAnnotatedText(payload.text,payload.annotations,payload.selection))return toast(`请先在${payload.label}中选择要发送的原文`);await navigator.clipboard.writeText(applyTemplate(template,payload));toast(`${payload.label} Prompt 已复制，可以粘贴给 AI 了`);}
async function loadTemplates(){state.templates=await api("/api/templates");renderTemplateSelect();}
function savedDefaultTemplate(){try{return localStorage.getItem("margin.defaultTemplate")||"";}catch{return "";}}
function rememberDefaultTemplate(name){try{localStorage.setItem("margin.defaultTemplate",name);}catch{}}
function renderTemplateSelect(){const names=Object.keys(state.templates),select=$("#templateSelect"),current=select.value,saved=savedDefaultTemplate();select.innerHTML=names.map(n=>`<option>${escapeHtml(n)}</option>`).join("");const desired=state.templates[saved]?saved:state.templates[current]?current:names[0];if(desired){select.value=desired;rememberDefaultTemplate(desired);}}
function openTemplateDialog(){state.selectedTemplate=Object.keys(state.templates)[0];renderTemplateManager();$("#templateDialog").showModal();}
function renderTemplateManager(){$("#templateItems").innerHTML=Object.keys(state.templates).map(n=>`<button type="button" class="template-item ${n===state.selectedTemplate?"active":""}" data-name="${escapeAttr(n)}">${escapeHtml(n)}</button>`).join("");$$(".template-item").forEach(b=>b.onclick=()=>{state.selectedTemplate=b.dataset.name;renderTemplateManager();});$("#templateName").value=state.selectedTemplate||"";$("#templateBody").value=state.templates[state.selectedTemplate]||"";}
async function persistTemplates(){await api("/api/templates",{method:"POST",body:JSON.stringify(state.templates)});renderTemplateSelect();renderTemplateManager();}
async function saveTemplate(){const name=$("#templateName").value.trim(),body=$("#templateBody").value.trim();if(!name||!body)return toast("模板名称和内容不能为空");if(state.selectedTemplate&&name!==state.selectedTemplate)delete state.templates[state.selectedTemplate];state.templates[name]=body;state.selectedTemplate=name;await persistTemplates();toast("模板已保存");}
async function deleteTemplate(){if(Object.keys(state.templates).length<=1)return toast("至少保留一个模板");delete state.templates[state.selectedTemplate];state.selectedTemplate=Object.keys(state.templates)[0];await persistTemplates();toast("模板已删除");}
async function createFile(){const name=$("#newFileName").value.trim().replace(/\.(tex|md|txt)$/i,"");const suffix=$("#newFileSuffix").value;if(!name)return toast("请输入文件名称");try{const result=await api("/api/new",{method:"POST",body:JSON.stringify({path:name+suffix})});$("#newFileDialog").close();await loadFiles();await openDocument(result.path);}catch(e){toast(e.message);}}

const glossaryHighlighter=new GlossaryHighlighter([
  {root:$("#editor"),format:documentType},
  {root:$("#compareRevised"),format:()=>{const detected=detectSourceType(compareText());return detected==="txt"?documentType():detected;}},
  {root:$("#compareResult"),format:documentType},
  ...["#preview","#parallelRevisedPreview","#parallelSourceDiff","#parallelTranslation","#parallelRevisedTranslation","#parallelTranslationDiff","#translationText"].map(selector=>({root:$(selector)}))
]);
function updateGlossaryHighlights(){glossaryHighlighter.setEntries(glossaryManager.presets[glossaryManager.activeName]||[]);}
function comparisonInputType(){const detected=detectSourceType(compareText());return detected==="txt"?documentType():detected;}
const manualHighlightLayer=new HighlightMarkup.Layer([
  {root:$("#editor"),format:documentType},{root:$("#compareRevised"),format:comparisonInputType},{root:$("#compareResult"),format:documentType},
  {root:$("#translationText"),format:()=>"txt",enabled:()=>translationView.mode==="txt"}
]);
function clipboardText(text){return state.stripHighlightOnCopy?HighlightMarkup.strip(text,detectSourceType(text)):text;}
async function copyDocumentText(text){await navigator.clipboard.writeText(clipboardText(text));}
function assistantRoot(target){return $(target==="compare"?"#compareRevised":"#editor");}
function assistantText(target){return target==="compare"?compareText():editorText();}
function expandAssistantSelection(spec,root,text,format){
  const formats=[...HighlightMarkup.scan(text,format).spans.map(item=>({start:item.start,end:item.end})),...[...root.querySelectorAll("[data-format-start][data-format-end]")].map(element=>({start:Number(element.dataset.formatStart),end:Number(element.dataset.formatEnd)}))];
  if(format==="md")for(const match of text.matchAll(/\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`/g))formats.push({start:match.index,end:match.index+match[0].length});
  let start=spec.start,end=spec.end,changed=true;
  while(changed){changed=false;for(const item of formats){if(start<=item.start&&end>item.start&&end<item.end){end=item.end;changed=true;}if(start>item.start&&start<item.end&&end>=item.end){start=item.start;changed=true;}}}
  return{start,end,text:text.slice(start,end)};
}
function assistantVisibleText(range){
  const fragment=range.cloneContents();for(const node of fragment.querySelectorAll('mjx-container[data-source],.math-token[data-source],.tex-citation[data-tex-source]'))node.replaceWith(document.createTextNode(node.dataset.texSource||`$${node.dataset.source}$`));for(const node of fragment.querySelectorAll('[hidden],[data-source-generated]'))node.remove();return TextCoordinates.normalize(fragment.textContent||range.toString());
}
function captureAssistantSelection(){
  const selection=window.getSelection();if(!selection.rangeCount||selection.isCollapsed)return null;const range=selection.getRangeAt(0),container=range.commonAncestorContainer;
  let target=null,spec=null,rendered=null;
  if($("#editor").contains(container)){target="source";spec=offsetsFromRange(range,$("#editor"));}
  else if($("#compareRevised").contains(container)){target="compare";spec=offsetsFromRange(range,$("#compareRevised"));}
  else if($("#preview").contains(container)){if(state.previewDirty)throw new Error("请先同步渲染修改，再选择正文使用 AI 助手");target="source";spec=sourceSelectionFromPreviewRange(range);rendered=$("#preview");}
  else if($("#parallelRevisedPreview").contains(container)){target="compare";spec=revisedSelectionFromPreviewRange(range);rendered=$("#parallelRevisedPreview");}
  else if($("#compareResult").contains(container)){
    const selected=offsetsFromRange(range,$("#compareResult")),entries=state.compareAlignment.filter(entry=>rangesOverlap(alignmentRange(entry,"result"),selected)),old=entries.some(entry=>["delete","modify-old"].includes(entry.type)),revised=entries.some(entry=>["insert","modify-new"].includes(entry.type));
    if(entries.length&&!(old&&revised)){const side=old?"old":"new",text=old?editorText():compareText(),mapped=mapAlignmentSelection(entries,selected,"result",side,domText($("#compareResult")),text,compareEntryIsExact,false,false);if(!mapped.probable.length&&mapped.exact.length){const start=mapped.exact[0].start,end=mapped.exact.at(-1).end;if(text.slice(start,end)===selected.text){target=old?"source":"compare";spec={start,end,text:selected.text};}}}
  }
  if(target&&spec){
    const text=assistantText(target),root=assistantRoot(target),format=target==="compare"?comparisonInputType():documentType();
    if(domText(root)!==text||text.slice(spec.start,spec.end)!==spec.text)throw new Error("当前富文本选区无法可靠定位，请在原文输入区用纯文本重选");
    if(rendered)spec=expandAssistantSelection(spec,rendered,text,format);
    if(!rendered&&HighlightMarkup.scan(text,format).spans.some(span=>(span.start<spec.end&&span.contentStart>spec.start||span.contentEnd<spec.end&&span.end>spec.start)&&!(spec.start<=span.start&&spec.end>=span.end)))return{text:spec.text,target:null,format,epoch:state.documentEpoch,readOnly:true,label:"选区只含部分高亮标记 · 仅提问，改写请完整选择"};
    if(rendered&&format==="tex"&&PaperRenderer.renderTex(spec.text,citationContext()).includes('class="tex-incomplete"'))return{text:assistantVisibleText(range),target:null,format:"txt",epoch:state.documentEpoch,readOnly:true,label:"跨格式选区 · 仅提问，改写请在源码重选"};
    return{...spec,fullText:text,target,format,epoch:state.documentEpoch,readOnly:false,label:target==="compare"?"对比文段选区":"源码选区"};
  }
  const root=["#parallelTranslation","#parallelRevisedTranslation","#parallelTranslationDiff","#translationText","#parallelSourceDiff","#compareResult"].map(selector=>$(selector)).find(element=>element.contains(container));
  if(root)return{text:assistantVisibleText(range),target:null,format:"txt",epoch:state.documentEpoch,readOnly:true,label:root.matches("#parallelSourceDiff,#compareResult,#parallelTranslationDiff")?"差异选区 · 仅提问":"译文选区 · 仅提问"};return null;
}
function assistantAnnotations(target){return target==="compare"?currentCompareAnnotations():currentAnnotations();}
function applyAssistantReplacement(target,selected,replacement){
  const text=assistantText(target);if(text.slice(selected.start,selected.end)!==selected.text)throw new Error("原文选区已改变，未执行替换");
  const annotations=assistantAnnotations(target).map(note=>({...note})),touched=annotations.filter(note=>note.start<selected.end&&note.end>selected.start);
  if(!replacement&&!confirm(`本次建议会删除整个选区${touched.length?`及其中的 ${touched.length} 条批注`:""}，确认删除吗？`))return null;
  const next=text.slice(0,selected.start)+replacement+text.slice(selected.end),format=target==="compare"?comparisonInputType():documentType();
  if(format==="tex"&&!PaperRenderer.renderTex(text,citationContext()).includes('class="tex-incomplete"')&&PaperRenderer.renderTex(next,citationContext()).includes('class="tex-incomplete"'))throw new Error("改写会破坏 TeX 括号或命令，请先调整候选内容；原文未改动");
  const mapped=SelectionAssistant.remapAnnotations(annotations,text,selected.start,selected.end,replacement),record={target,epoch:state.documentEpoch,beforeText:text,beforeAnnotations:annotations,afterText:next,afterAnnotations:mapped,start:selected.start,end:selected.end};
  if(target==="compare"){state.compareAnnotations=mapped;renderCompareEditor(next);scheduleParagraphComparison();}else{state.annotations=mapped;renderEditor(next);setDirty();}updateUI();
  if(touched.length>1)record.noteMessage="范围内的重叠批注已合并保留";return record;
}
function undoAssistantReplacement(record){
  if(state.documentEpoch!==record.epoch||assistantText(record.target)!==record.afterText||JSON.stringify(assistantAnnotations(record.target))!==JSON.stringify(record.afterAnnotations))throw new Error("正文或批注已有后续修改，不能自动撤销，以免覆盖新内容");
  if(record.target==="compare"){state.compareAnnotations=record.beforeAnnotations.map(note=>({...note}));renderCompareEditor(record.beforeText);scheduleParagraphComparison();}else{state.annotations=record.beforeAnnotations.map(note=>({...note}));renderEditor(record.beforeText);setDirty();}updateUI();
}
function paintAssistantSelection(target,selected){
  const exact=[],range=domRangeFromOffsets(assistantRoot(target),selected);if(range)exact.push(range);
  const root=$(target==="compare"?"#parallelRevisedPreview":"#preview"),alignment=target==="compare"?revisedPreviewAlignment():previewAlignment();
  if(!(target==="source"&&state.previewDirty)){
    const mapped=mapAlignmentSelection(alignment.entries,selected,"a","b",alignment.aText,alignment.bText,pairEntryIsExact,false,false);for(const spec of mapped.exact){const projected=domRangeFromOffsets(root,spec);if(projected)exact.push(projected);}
    for(const atom of alignment.atoms)if(rangesOverlap(alignmentRange(atom,"a"),selected))atom.element.classList.add("ai-pending-element");
  }
  if(globalThis.CSS?.highlights&&globalThis.Highlight&&exact.length){const highlight=new Highlight(...exact);highlight.priority=2;CSS.highlights.set("ai-pending-replacement",highlight);}
}
selectionAssistant=new SelectionAssistant({
  document,observedRoots:[$("#editor"),$("#compareRevised"),$("#preview"),$("#parallelRevisedPreview")],capture:captureAssistantSelection,epoch:()=>state.documentEpoch,text:assistantText,
  range:(target,spec)=>domRangeFromOffsets(assistantRoot(target),spec),offsets:(range,target)=>range?offsetsFromRange(range,assistantRoot(target)):null,paint:paintAssistantSelection,
  request:api,notify:toast,translationSettings:loadTranslationSettings,copy:copyDocumentText,apply:applyAssistantReplacement,undo:undoAssistantReplacement,
  cleanCopy:(text,start,end,format)=>{if(!state.stripHighlightOnCopy)return null;const clean=HighlightMarkup.clean(text,format||"tex");return clean.text.slice(clean.mapOffset(start),clean.mapOffset(end));},
  showPanel:()=>{$$('.tab').forEach(tab=>tab.classList.toggle('active',tab.dataset.tab==="assistant"));$$('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id==="assistantPanel"));},
  reveal:(target,selected)=>{if(translationComparisonActive()){if(target==="compare")toggleParallelDraft(true);else toggleParallelSource(true);}else if(target==="compare")setView("compare");else if($("#paperWrap").classList.contains("view-preview"))setView("split");const range=domRangeFromOffsets(assistantRoot(target),selected);if(range){const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);scrollFindRange(assistantRoot(target),selected);}},
  answerView:new TranslationView($("#assistantAnswer"),{md:renderMarkdown,tex:renderTex,txt:renderPlain,detectType:detectSourceType},"md")
});
$("#stripHighlightOnCopy").checked=state.stripHighlightOnCopy;
$("#stripHighlightOnCopy").addEventListener("change",event=>{state.stripHighlightOnCopy=event.target.checked;try{localStorage.setItem("margin.stripHighlightOnCopy",String(state.stripHighlightOnCopy));}catch{}});
function handleHighlightClipboard(event){
  if(!state.stripHighlightOnCopy||event.defaultPrevented||!event.clipboardData)return;
  const active=document.activeElement;if(active?.closest("dialog")||active?.matches("textarea,select,input:not([type=checkbox]):not([type=radio]):not([type=button])"))return;
  const selection=window.getSelection();if(!selection.rangeCount||selection.isCollapsed)return;const range=selection.getRangeAt(0);
  const root=["#editor","#compareRevised","#preview","#parallelRevisedPreview","#parallelSourceDiff","#parallelTranslation","#parallelRevisedTranslation","#parallelTranslationDiff","#compareResult","#translationText","#selectedText"].map(selector=>$(selector)).find(element=>element.contains(range.commonAncestorContainer));if(!root)return;
  const format=root===$("#editor")?documentType():root===$("#compareRevised")?comparisonInputType():root===$("#translationText")&&translationView.mode==="txt"?"txt":detectSourceType(domText(root));
  const raw=root.matches("#editor,#compareRevised,#compareResult,#selectedText")||root===$("#translationText")&&translationView.mode==="txt";
  const copied=HighlightMarkup.copyRange(range,root,format,{raw});if(!copied)return;
  try{HighlightMarkup.copyOrCut(event,copied,root,range);}catch(error){toast(error.message);}
}
document.addEventListener("copy",handleHighlightClipboard);
document.addEventListener("cut",handleHighlightClipboard);

$("#editor").addEventListener("input",()=>{clearMirrorHighlights();state.previewAlignmentCache=null;setDirty();updateUI();schedulePreview();scheduleParagraphComparison();if(findPanelOpen())rebuildFindMatches(currentFindMatch()?.start??null,false);});$("#editor").addEventListener("mouseup",captureSelection);$("#editor").addEventListener("keyup",captureSelection);$("#preview").addEventListener("mouseup",captureSelection);$("#preview").addEventListener("keyup",captureSelection);$("#compareRevised").addEventListener("mouseup",captureSelection);$("#compareRevised").addEventListener("keyup",captureSelection);$("#compareResult").addEventListener("mouseup",captureSelection);
const parallelInputRoots=[$("#editor"),$("#compareRevised")];
for(const root of parallelInputRoots){
  root.addEventListener("focus",deferParallelTranslationForActivity);
  for(const type of ["copy","cut"])root.addEventListener(type,deferParallelTranslationForActivity);
  root.addEventListener("keydown",event=>{if(!translationComparisonActive())return;parallelInputActivity.keys.add(event.code||event.key||String(event.keyCode));deferParallelTranslationForActivity();});
  root.addEventListener("keyup",event=>{if(event.code)parallelInputActivity.keys.delete(event.code);else parallelInputActivity.keys.clear();deferParallelTranslationForActivity();});
  root.addEventListener("beforeinput",deferParallelTranslationForActivity);
  root.addEventListener("compositionstart",()=>{if(!translationComparisonActive())return;parallelInputActivity.composing.add(root);deferParallelTranslationForActivity();});
  root.addEventListener("compositionupdate",()=>{if(!translationComparisonActive())return;parallelInputActivity.composing.add(root);deferParallelTranslationForActivity();});
  root.addEventListener("compositionend",()=>{parallelInputActivity.composing.delete(root);parallelInputActivity.keys.clear();deferParallelTranslationForActivity();});
  root.addEventListener("mousedown",event=>{if(!translationComparisonActive()||event.button===3||event.button===4)return;if(event.button===0)parallelInputActivity.mouseDown=root;deferParallelTranslationForActivity();});
  root.addEventListener("click",event=>{if(event.button!==3&&event.button!==4)deferParallelTranslationForActivity();});
  root.addEventListener("wheel",()=>{if(root.contains(document.activeElement))deferParallelTranslationForActivity();},{passive:true});
  root.addEventListener("blur",()=>{parallelInputActivity.keys.clear();parallelInputActivity.composing.delete(root);if(parallelInputActivity.mouseDown===root)parallelInputActivity.mouseDown=null;deferParallelTranslationForActivity();});
}
document.addEventListener("mouseup",event=>{if(event.button===0&&parallelInputActivity.mouseDown!==null){parallelInputActivity.mouseDown=null;deferParallelTranslationForActivity();}},true);
window.addEventListener("blur",()=>{clearParallelInputActivity();deferParallelTranslationForActivity();});
window.addEventListener("focus",()=>{if(parallelInputRoots.some(root=>root.contains(document.activeElement)))deferParallelTranslationForActivity();});
$("#findInput").addEventListener("input",()=>rebuildFindMatches(null,true));
$("#findInput").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();moveFindMatch(e.shiftKey?-1:1);}});
$("#replaceInput").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();replaceCurrentFind();}});
$("#findPrevious").onclick=()=>moveFindMatch(-1);$("#findNext").onclick=()=>moveFindMatch(1);$("#replaceCurrent").onclick=replaceCurrentFind;$("#closeFind").onclick=closeFindPanel;
$("#commentInput").addEventListener("input",clearCommentError);
$("#commentInput").addEventListener("keydown",e=>{
  if(e.key!=="Enter"||e.isComposing||e.keyCode===229)return;
  if(e.ctrlKey)return;
  e.preventDefault();e.stopPropagation();saveComment();
});
$("#preview").addEventListener("input",()=>{clearMirrorHighlights();state.previewAlignmentCache=null;state.previewDirty=true;$("#syncPreviewBtn").classList.remove("hidden");scheduleScrollSyncRebuild();});
$("#compareRevised").addEventListener("input",()=>{clearMirrorHighlights();currentCompareAnnotations();updateUI();scheduleParagraphComparison();});
$("#compareRevised").addEventListener("beforeinput",e=>{if(e.inputType==="insertParagraph"||e.inputType==="insertLineBreak"){e.preventDefault();insertComparePlainText("\n");}});
$("#compareRevised").addEventListener("paste",e=>{e.preventDefault();insertComparePlainText(e.clipboardData?.getData("text/plain")||"");});
$("#editor").addEventListener("beforeinput",e=>{if(translationComparisonActive()&&!e.isComposing&&(e.inputType==="insertParagraph"||e.inputType==="insertLineBreak")){e.preventDefault();insertEditorPlainText("\n",$("#editor"));}});
$("#editor").addEventListener("paste",e=>{if(!translationComparisonActive())return;e.preventDefault();insertEditorPlainText(e.clipboardData?.getData("text/plain")||"",$("#editor"));});
$("#renderModeSelect").addEventListener("change",e=>{state.renderMode=e.target.value;updateRenderTypeUI();renderPreview();toast(state.renderMode==="auto"?`已自动识别为 ${documentType().toUpperCase()}`:`已切换为 ${documentType().toUpperCase()} 渲染`);});
$("#citationModeSelect").value=state.citationMode;
$("#citationModeSelect").addEventListener("change",async event=>{
  if(state.previewDirty){syncPreviewToSource();if(state.previewDirty){event.target.value=state.citationMode;return;}}
  state.citationMode=event.target.value;try{localStorage.setItem("margin.citationMode",state.citationMode);}catch{}
  if(translationComparisonActive())parallelReview.invalidate();await renderPreview();
  // 仅重新排版现有译文；引用修复与显示模式切换不调用翻译接口。
  await Promise.all([translationView.flush(),...[parallelReview.original,parallelReview.revised].flatMap(track=>track.units.map(unit=>unit.view.flush()))]);
  state.previewAlignmentCache=null;glossaryHighlighter.schedule();scheduleScrollSyncRebuild();scheduleMirrorSelection();
});
$("#templateSelect").addEventListener("change",e=>{rememberDefaultTemplate(e.target.value);toast(`已将“${e.target.value}”设为默认模板`);});
$("#translationEngine").addEventListener("change",e=>{const config=loadTranslationSettings(),label=e.target.selectedOptions[0]?.textContent||e.target.value;config.provider=e.target.value;storeTranslationSettings(config);scheduleParallelTranslation();if(!translationSettingsValid(e.target.value,config))openTranslationSettings(e.target.value);else toast(`已将“${label}”设为默认翻译引擎`);});
document.addEventListener("glossarychange",()=>{updateGlossaryHighlights();scheduleParallelTranslation();});
$("#translationSettingsBtn").onclick=()=>openTranslationSettings();
$("#settingsEngineSelect").addEventListener("change",e=>showTranslationSettingsFields(e.target.value));
$("#saveTranslationSettingsBtn").onclick=saveTranslationSettings;$("#loadOllamaModels").onclick=loadOllamaModels;
$("#translationPromptProfile").addEventListener("change",e=>{captureTranslationPromptDraft();showTranslationPrompt(e.target.value);});
$("#resetTranslationPrompt").onclick=resetTranslationPrompt;
[$("#ollamaModel"),$("#llmModel")].forEach(input=>input.addEventListener("change",()=>updateTranslationPromptEditor()));
$$('#translationSettingsDialog input,#translationSettingsDialog textarea').forEach(input=>input.addEventListener('input',()=>$("#translationSettingsError").classList.add("hidden")));
$("#saveBtn").onclick=saveDocument;$("#translateBtn").onclick=()=>translateSelection();$("#confirmCommentBtn").onclick=saveComment;$("#deleteCommentBtn").onclick=deleteComment;$("#copyPromptBtn").onclick=copyPrompt;$("#templateBtn").onclick=openTemplateDialog;$("#syncPreviewBtn").onclick=syncPreviewToSource;
$("#ignoreTranslationProtection").onclick=ignoreTranslationProtectionWarning;
$("#refreshParallelTranslation").onclick=()=>scheduleParallelTranslation({force:true,immediate:true});
$("#pauseParallelTranslation").onclick=()=>{if(parallelReview.preparing||parallelReview.original.running||parallelReview.revised.running){clearTimeout(state.parallelTimer);state.parallelTimer=null;parallelReview.pause();}else scheduleParallelTranslation({immediate:true});};
$("#ignoreParallelProtection").onclick=()=>parallelReview.ignoreProtection();
$("#copyParallelTranslation").onclick=async()=>{if(![parallelReview.original,parallelReview.revised].some(track=>track.units.some(unit=>unit.status==="done")))return toast("暂时没有已完成的译文");await copyDocumentText(parallelReview.roots().right.innerText);toast("当前显示的译文已复制；未完成的句子保留原文");};
[$("#parallelTranslation"),$("#parallelRevisedPreview"),$("#parallelRevisedTranslation"),$("#parallelSourceDiff"),$("#parallelTranslationDiff")].forEach(root=>{root.addEventListener("mouseup",captureSelection);root.addEventListener("keyup",captureSelection);root.addEventListener("scroll",()=>syncParagraphScroll(root),{passive:true});});
$("#toggleParallelSource").onclick=()=>toggleParallelSource();$("#toggleParallelDraft").onclick=()=>toggleParallelDraft();$("#closeParallelDraft").onclick=()=>toggleParallelInput($("#paperWrap").dataset.parallelInput||"source",false);
[$("#parallelSourceVersion"),$("#parallelTranslationVersion")].forEach(select=>select.addEventListener("change",()=>{clearMirrorHighlights();parallelReview.setVersions($("#parallelSourceVersion").value,$("#parallelTranslationVersion").value);if(!compareText().trim()&&(parallelReview.leftVersion!=="old"||parallelReview.rightVersion!=="old"))toggleParallelDraft(true);scheduleScrollSyncRebuild();refreshFindHighlight(true);}));
$("#parallelFontSize").addEventListener("change",event=>{const size=event.target.value;$("#paperWrap").style.setProperty("--parallel-font-size",`${size}px`);try{localStorage.setItem("margin.parallelFontSize",size);}catch{}scheduleScrollSyncRebuild();});
try{const size=localStorage.getItem("margin.parallelFontSize");if(["11","12","13","14","16","18"].includes(size)){$("#parallelFontSize").value=size;$("#paperWrap").style.setProperty("--parallel-font-size",`${size}px`);}}catch{}
$("#copyTranslation").onclick=async()=>{if(translationView.hasContent){await copyDocumentText(prepareTranslationText(translationView.raw,translationView.sourceText||editorText()));toast("翻译已复制");}};
$("#translationRenderMode").addEventListener("change",async e=>{const mode=e.target.value;try{localStorage.setItem("margin.translationRenderMode",mode);}catch{}await translationView.setMode(mode);});
$("#mathJaxLoader").addEventListener("load",async()=>{try{await window.MathJax?.startup?.promise;await PaperRenderer.typesetMath($("#preview"),window.MathJax);state.previewAlignmentCache=null;scheduleScrollSyncRebuild();scheduleMirrorSelection();await translationView.flush();if(translationComparisonActive())scheduleParallelTranslation();}catch{}});
$("#newFileBtn").onclick=()=>{$("#newFileName").value="";$("#newFileDialog").showModal();setTimeout(()=>$("#newFileName").focus(),30);};$("#confirmNewFileBtn").onclick=createFile;$("#newFileName").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();createFile();}});$("#tempInputBtn").onclick=startTemporary;
$("#addTemplateBtn").onclick=()=>{state.selectedTemplate=null;renderTemplateManager();$("#templateName").focus();};$("#saveTemplateBtn").onclick=saveTemplate;$("#deleteTemplateBtn").onclick=deleteTemplate;
$$('.view-btn').forEach(btn=>btn.onclick=()=>setView(btn.dataset.view));$$('.tab').forEach(tab=>tab.onclick=()=>{$$('.tab').forEach(x=>x.classList.remove('active'));$$('.tab-panel').forEach(x=>x.classList.remove('active'));tab.classList.add('active');$(`#${tab.dataset.tab}Panel`).classList.add('active');});
document.addEventListener("selectionchange",()=>{captureSelection();scheduleMirrorSelection();});
[$("#editor"),$("#compareRevised")].forEach(root=>{
  root.addEventListener("click",e=>{const annotation=e.target.closest?.(".annotation");if(!annotation||!root.contains(annotation))return;e.preventDefault();e.stopPropagation();hideAnnotationTooltip();editAnnotation(annotation.dataset.id,annotation.dataset.annotationTarget||"source");});
  root.addEventListener("mouseover",e=>{const annotation=e.target.closest?.(".annotation");if(annotation&&root.contains(annotation))showAnnotationTooltip(annotation);});
  root.addEventListener("mouseout",e=>{if(e.target.closest?.(".annotation"))scheduleHideAnnotationTooltip();});
});
$("#annotationTooltip").addEventListener("mouseenter",()=>clearTimeout(tooltipHideTimer));
$("#annotationTooltip").addEventListener("mouseleave",scheduleHideAnnotationTooltip);
$("#paperWrap").addEventListener("scroll",hideAnnotationTooltip,{passive:true});
$("#editor").addEventListener("scroll",()=>syncParagraphScroll($("#editor")),{passive:true});$("#preview").addEventListener("scroll",()=>syncParagraphScroll($("#preview")),{passive:true});$("#compareRevised").addEventListener("scroll",()=>syncParagraphScroll($("#compareRevised")),{passive:true});$("#comparePane").addEventListener("scroll",()=>syncParagraphScroll($("#comparePane")),{passive:true});
if(typeof ResizeObserver==="function"){
  const observer=new ResizeObserver(()=>{if(translationComparisonActive())scheduleScrollSyncRebuild();});
  for(const element of [$("#editor"),$("#compareRevised"),$("#preview"),$("#parallelRevisedPreview"),$("#parallelSourceDiff"),$("#parallelTranslation"),$("#parallelRevisedTranslation"),$("#parallelTranslationDiff")])observer.observe(element);
}
document.fonts?.ready.then(()=>{if(translationComparisonActive())scheduleScrollSyncRebuild();});
document.addEventListener("keydown",e=>{
  const key=e.key.toLowerCase();
  if(e.ctrlKey&&e.altKey&&key==="enter"&&!e.isComposing&&!document.querySelector("dialog[open]")&&!e.target.closest?.("input,textarea,select")){e.preventDefault();e.stopPropagation();selectionAssistant.open();return;}
  if(e.ctrlKey&&!e.shiftKey&&key==="f"){e.preventDefault();e.stopPropagation();openFindPanel();return;}
  if(e.key==="Escape"){if(findPanelOpen())closeFindPanel();else clearMirrorHighlights();return;}
  if(e.ctrlKey&&!e.shiftKey&&!e.altKey&&(key==="b"||key==="i")&&!e.target.closest?.("input,textarea,select")){e.preventDefault();e.stopPropagation();formatSourceSelection(key==="b"?"bold":"italic");return;}
  if(e.ctrlKey&&e.shiftKey&&key==="s"){e.preventDefault();e.stopPropagation();openCommentDialog();return;}
  if(e.ctrlKey&&!e.shiftKey&&key==="s"){e.preventDefault();saveDocument();return;}
  if(e.ctrlKey&&e.shiftKey&&key==="t"){e.preventDefault();translateSelection();}
});
window.addEventListener("mouseup",e=>{
  if(e.button===4){e.preventDefault();translateSelection({fullTextWhenEmpty:true,autoReveal:true});}
  else if(e.button===3){
    e.preventDefault();
    const selection=window.getSelection();
    if(selection?.rangeCount&&!selection.isCollapsed&&!document.querySelector("dialog[open]"))selectionAssistant.open();
  }
},true);
window.addEventListener("mousedown",e=>{if(e.button===3||e.button===4)e.preventDefault();},true);
window.addEventListener("auxclick",e=>{if(e.button===3||e.button===4)e.preventDefault();},true);
window.addEventListener("resize",()=>{if(tooltipAnchor)positionAnnotationTooltip();scheduleScrollSyncRebuild();});
window.addEventListener("beforeunload",e=>{if(state.dirty){e.preventDefault();e.returnValue="";}});
initTranslationSettings();
Promise.all([loadFiles(),loadTemplates(),glossaryManager.load()]).catch(e=>toast(e.message));
