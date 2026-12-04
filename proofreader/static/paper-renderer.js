(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory(require("./vendor/latex-parser.js"),require("./citations.js"));
  else root.PaperRenderer=factory(root.LatexParser,root.PaperCitations);
})(globalThis,function(Parser,Citations){
  "use strict";
  const escape=value=>String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  const start=node=>node?.position?.start?.offset;
  const envName=node=>typeof node.env==="string"?node.env:node.env?.content||"";
  const args=node=>(node.args||[]).filter(arg=>arg.openMark==="{");
  let renderingId=0;
  const end=node=>node?.position?.end?.offset;
  function normalizePositions(node,source,inMath=false){
    const math=inMath||["mathenv","displaymath","inlinemath"].includes(node.type);
    if(!math&&node.type==="string"&&/[{}]/.test(node.content))throw new Error("TeX 花括号尚未闭合");
    if(Array.isArray(node.content))for(const child of node.content)normalizePositions(child,source,math);
    let cursor=end(node)||0;
    for(const arg of node.args||[]){
      for(const child of arg.content||[])normalizePositions(child,source,math);
      const positioned=(arg.content||[]).filter(child=>Number.isFinite(start(child))),first=positioned[0],last=positioned.at(-1);
      if(first&&last){
        arg.sourceContentStart=start(first);arg.sourceContentEnd=end(last);
        const hasOpening=arg.openMark&&source.slice(start(first)-arg.openMark.length,start(first))===arg.openMark;
        const hasClosing=hasOpening&&arg.closeMark&&source.slice(end(last),end(last)+arg.closeMark.length)===arg.closeMark;
        arg.position={start:{offset:hasOpening?start(first)-arg.openMark.length:start(first)},end:{offset:end(last)+(hasClosing?arg.closeMark.length:0)}};
        cursor=Math.max(cursor,end(arg));
      }else if(arg.openMark){
        let candidate=cursor;while(/\s/.test(source[candidate]||"")&&candidate<source.length)candidate++;
        if(source.slice(candidate,candidate+arg.openMark.length+arg.closeMark.length)===arg.openMark+arg.closeMark){arg.sourceContentStart=arg.sourceContentEnd=candidate+arg.openMark.length;arg.position={start:{offset:candidate},end:{offset:candidate+arg.openMark.length+arg.closeMark.length}};cursor=end(arg);}
      }
    }
    if(node.position)node.position.end.offset=Math.max(end(node),cursor);
  }
  function visit(nodes,callback){
    for(const node of nodes||[]){callback(node);if(Array.isArray(node.content))visit(node.content,callback);for(const arg of node.args||[])visit(arg.content,callback);}
  }
  function argumentBounds(arg,source,fallback=0){
    if(Number.isFinite(arg?.sourceContentStart))return{start:arg.sourceContentStart,end:arg.sourceContentEnd};
    const positioned=(arg?.content||[]).filter(node=>Number.isFinite(start(node))),first=positioned[0],last=positioned.at(-1);
    if(first&&last)return{start:start(first),end:end(last)};
    const opening=source.indexOf(arg?.openMark||"{",fallback);return{start:opening<0?fallback:opening+1,end:opening<0?fallback:opening+1};
  }
  function plain(nodes){return(nodes||[]).map(node=>typeof node.content==="string"?node.content:Array.isArray(node.content)?plain(node.content):"").join("");}

  class TexRenderer{
    constructor(source,options={}){this.source=source;this.citationMode=options.citationMode||"keys";this.citationNumbers=new Map(options.citationNumbers||Citations.numbering(source));this.labels=new Map();this.targets=new WeakMap();this.section=[0,0,0,0];this.figures=0;this.tables=0;this.equations=0;this.footnotes=0;this.anchor=0;this.renderingId=++renderingId;}
    anchorId(){return`tex-${this.renderingId}-anchor-${++this.anchor}`;}
    raw(node){return this.source.slice(start(node)??0,end(node)??0);}
    argRaw(arg){const bounds=argumentBounds(arg,this.source);return this.source.slice(bounds.start,bounds.end);}
    attributes(a,b,mode="linear"){return Number.isFinite(a)&&Number.isFinite(b)?` data-source-start="${a}" data-source-end="${b}" data-source-map="${mode}"`:"";}
    text(value,a,b,mode="linear"){return value?`<span${this.attributes(a,b,mode)}>${escape(value)}</span>`:"";}
    atom(value,node,tag="span",className=""){return`<${tag} class="${className}"${this.attributes(start(node),end(node),"atomic")} data-tex-source="${escape(this.raw(node))}" contenteditable="false">${escape(value)}</${tag}>`;}
    citation(node){
      if(node.content==="nocite")return"";
      const keys=Citations.keysOf(this.argRaw(args(node).at(-1)));if(!keys.length)return this.text(this.raw(node),start(node),end(node));
      for(const key of keys)if(!this.citationNumbers.has(key))this.citationNumbers.set(key,this.citationNumbers.size+1);
      const core=this.citationMode==="numbers"?`[${keys.map(key=>this.citationNumbers.get(key)).join(", ")}]`:keys.map(key=>`<span class="citation-key">${escape(key)}</span>`).join(" ");
      const notes=(node.args||[]).filter(arg=>arg.openMark==="[").map(arg=>this.inline(arg.content)),before=notes.length>1&&notes[0]?`<span class="citation-note">${notes[0]}</span> `:"",after=notes.length&&notes.at(-1)?` <span class="citation-note">${notes.at(-1)}</span>`:"";
      return`<span class="tex-citation citation-${this.citationMode}" title="${escape(this.raw(node))}" data-citation-keys="${escape(JSON.stringify(keys))}"${this.attributes(start(node),end(node),"atomic")} data-tex-source="${escape(this.raw(node))}" contenteditable="false">${before}${core}${after}</span>`;
    }
    block(html,node,tag="p",extra=""){return`<${tag} data-block-start="${start(node)??0}" data-block-end="${end(node)??0}"${extra}>${html}</${tag}>`;}
    register(nodes,current=null){
      for(const node of nodes||[]){
        const name=envName(node),level=["section","subsection","subsubsection","paragraph"].indexOf(node.content);
        if(node.type==="macro"&&level>=0){const starred=(node.args||[]).some(arg=>plain(arg.content)==="*");if(!starred){this.section[level]++;for(let index=level+1;index<4;index++)this.section[index]=0;}current={number:starred?"?":this.section.slice(0,level+1).filter((value,index)=>value||index===level).join("."),kind:"Section",id:this.anchorId()};this.targets.set(node,current);}
        if(node.type==="environment"&&/^(figure|table)\*?$/.test(name)){const isFigure=name.startsWith("figure"),target={number:String(isFigure?++this.figures:++this.tables),kind:isFigure?"Figure":"Table",id:this.anchorId()};this.targets.set(node,target);this.register(node.content,target);continue;}
        if(node.type==="mathenv"){const numbered=!name.endsWith("*"),target={number:numbered?String(++this.equations):"?",kind:"Equation",id:this.anchorId()};this.targets.set(node,target);this.register(node.content,target);current=target;continue;}
        if(node.type==="macro"&&node.content==="label"){const key=this.argRaw(args(node).at(-1));if(current)this.labels.set(key,current);continue;}
        if(Array.isArray(node.content))this.register(node.content,current);
        for(const arg of node.args||[])this.register(arg.content,current);
      }
    }
    formattedText(node){
      const raw=this.raw(node),pattern=/---|--|``|''|~/g,parts=[];let cursor=0;
      for(const match of raw.matchAll(pattern)){if(match.index>cursor)parts.push(this.text(raw.slice(cursor,match.index),start(node)+cursor,start(node)+match.index));const value={"---":"—","--":"–","``":"“","''":"”","~":"\u00a0"}[match[0]];parts.push(this.text(value,start(node)+match.index,start(node)+match.index+match[0].length,"atomic"));cursor=match.index+match[0].length;}
      if(cursor<raw.length)parts.push(this.text(raw.slice(cursor),start(node)+cursor,end(node)));return parts.join("");
    }
    math(node){
      const raw=this.raw(node),name=envName(node),display=node.type!=="inlinemath";let math=raw;
      if(node.type==="mathenv")math=raw.replace(/\\label\s*\{[^{}]*\}/g,"");
      else if(raw.startsWith("$$"))math=raw.slice(2,-2);
      else if(raw.startsWith("\\(")||raw.startsWith("\\["))math=raw.slice(2,-2);
      else math=raw.slice(1,-1);
      const token=`<span class="math-token" data-source="${escape(math)}" data-display="${display}" data-tex-source="${escape(raw)}"${this.attributes(start(node),end(node),"atomic")} contenteditable="false">${display?"\\[":"\\("}${escape(math)}${display?"\\]":"\\)"}</span>`;
      if(!display)return token;
      const target=this.targets.get(node),number=target&&target.number!=="?"&&!/\\tag\b/.test(raw)?`<span class="equation-number" data-source-generated="true" contenteditable="false">(${escape(target.number)})</span>`:"";
      return this.block(token+number,node,"div",` class="math-block" data-tex-source="${escape(raw)}"${target?` id="${target.id}"`:""}`);
    }
    inline(nodes){
      const out=[];
      for(let index=0;index<(nodes||[]).length;index++){
        const node=nodes[index];
        if(node.type==="comment"){
          const raw=this.raw(node),prefix=raw.indexOf("%");if(prefix>0)out.push(this.text(" ",start(node),start(node)+prefix,"atomic"));
          out.push(`<span hidden class="tex-hidden" data-tex-source="${escape(raw.slice(Math.max(0,prefix)))}"></span>`);continue;
        }
        if(node.type==="whitespace"||node.type==="parbreak"){out.push(this.text(" ",start(node),end(node),(end(node)-start(node))===1?"linear":"atomic"));continue;}
        if(node.type==="string"){out.push(this.formattedText(node));continue;}
        if(node.type==="inlinemath"||node.type==="displaymath"||node.type==="mathenv"){out.push(this.math(node));continue;}
        if(node.type==="group"||node.type==="argument"){out.push(this.inline(node.content));continue;}
        if(node.type==="verb"){out.push(this.atom(node.content||"",node,"code"));continue;}
        if(node.type!=="macro"){if(Array.isArray(node.content))out.push(this.inline(node.content));continue;}
        const command=node.content,required=args(node),last=required.at(-1);
        if(command==="label"){out.push(`<span hidden class="tex-label" data-tex-source="${escape(this.raw(node))}"></span>`);continue;}
        const symbols={"%":"%","&":"&","_":"_","$":"$","#":"#","{":"{","}":"}","~":"~",textbackslash:"\\",textasciitilde:"~",textasciicircum:"^",ldots:"…",dots:"…",quad:"\u2003",qquad:"\u2003\u2003",",":"\u2009",";":"\u2005",":":"\u2005"," ":"\u00a0",enspace:"\u2002",LaTeX:"LaTeX",TeX:"TeX"};
        if(Object.hasOwn(symbols,command)){out.push(this.atom(symbols[command],node));continue;}
        if(["\\","newline","linebreak"].includes(command)){out.push(`<br data-tex-source="${escape(this.raw(node))}">`);continue;}
        if(["noindent","centering","raggedright","raggedleft","small","footnotesize","scriptsize","tiny","normalsize","large","Large","vspace","hspace","labelsep","protect","relax","hline","toprule","midrule","bottomrule","addlinespace","cline","cmidrule"].includes(command))continue;
        if(["textbf","textit","emph","texttt","textsc","underline","mbox","textrm","textnormal","highlight"].includes(command)){
          const tag={textbf:"strong",textit:"em",emph:"em",texttt:"code",underline:"u"}[command]||"span";
          out.push(`<${tag} class="tex-format${command==="textsc"?" small-caps":""}${command==="highlight"?" tex-highlight":""}" data-tex-command="${command}" data-format-start="${start(node)}" data-format-end="${end(node)}">${this.inline(last?.content||[])}</${tag}>`);continue;
        }
        if(["ref","eqref","autoref","cref","Cref","pageref"].includes(command)){
          const key=this.argRaw(last),target=this.labels.get(key);let value=target?.number||"?";if(command==="eqref")value=`(${value})`;else if(["autoref","cref","Cref"].includes(command)&&target)value=`${target.kind}\u00a0${value}`;
          out.push(`<a class="tex-reference" title="${escape(target?key:`未找到标签：${key}`)}"${target?` href="#${target.id}"`:""}${this.attributes(start(node),end(node),"atomic")} data-tex-source="${escape(this.raw(node))}" contenteditable="false">${escape(value)}</a>`);continue;
        }
        if(Citations.isCommand(command)){out.push(this.citation(node));continue;}
        if(command==="href"||command==="url"){
          const href=this.argRaw(required[0]),safe=/^(?:https?:\/\/|mailto:|#)/i.test(href),label=command==="url"?this.atom(href,node):this.inline(last?.content||[]);out.push(safe?`<a href="${escape(href)}"${command==="href"?` data-tex-command="href" data-tex-href="${escape(href)}"`:""}>${label}</a>`:label);continue;
        }
        if(command==="footnote"){out.push(this.atom(String(++this.footnotes),node,"sup","tex-footnote"));continue;}
        if(command==="includegraphics"){out.push(this.picture(node));continue;}
        if(command==="caption"||command==="subcaption"){out.push(this.inline(last?.content||[]));continue;}
        if(["documentclass","usepackage","title","author","date","maketitle","bibliography","bibliographystyle","newcommand","renewcommand","providecommand","setlength"].includes(command))continue;
        if(required.length)out.push(required.map(arg=>this.inline(arg.content)).join(""));
        else out.push(this.text(this.raw(node),start(node),end(node)));
      }
      return out.join("");
    }
    picture(node){
      const path=this.argRaw(args(node).at(-1));return`<div class="figure-placeholder" role="img" aria-label="图片占位：${escape(path)}"${this.attributes(start(node),end(node),"atomic")} data-tex-source="${escape(this.raw(node))}" contenteditable="false"><span class="figure-placeholder-icon" aria-hidden="true">▧</span><span>图片占位</span><span class="figure-path">${escape(path)}</span></div>`;
    }
    float(node){
      const figure=envName(node).startsWith("figure"),images=[],captions=[],tables=[],labels=[];visit(node.content,child=>{if(child.type==="macro"&&child.content==="includegraphics")images.push(child);if(child.type==="macro"&&child.content==="caption")captions.push(child);if(child.type==="macro"&&child.content==="label")labels.push(child);if(child.type==="environment"&&/^(tabular\*?|tabularx|longtable)$/.test(envName(child)))tables.push(child);});
      const target=this.targets.get(node),caption=captions[0],captionArg=args(caption||{}).at(-1),bounds=captionArg?argumentBounds(captionArg,this.source,end(caption)):null;
      const captionHtml=caption?`<${figure?"figcaption":"div"} class="${figure?"figure-caption":"table-caption"}"><span class="float-number" data-source-generated="true" contenteditable="false">${figure?"图":"表"} ${target?.number||""}. </span>${this.inline(captionArg?.content||[])}</${figure?"figcaption":"div"}>`:"";
      const content=figure?(images.length?images.map(image=>this.picture(image)).join(""):`<div class="figure-placeholder" contenteditable="false" data-source-generated="true">图片占位</div>`):tables.map(table=>this.table(table)).join("");
      const labelHtml=labels.map(label=>`<span hidden class="tex-label" data-tex-source="${escape(this.raw(label))}"></span>`).join("");
      return this.block((figure?content+captionHtml:captionHtml+content)+labelHtml,node,figure?"figure":"div",` class="${figure?"tex-figure":"tex-table-float"}" data-tex-source="${escape(this.raw(node))}"${target?` id="${target.id}"`:""}${bounds?` data-caption-start="${bounds.start-start(node)}" data-caption-end="${bounds.end-start(node)}"`:""}`);
    }
    table(node){
      const spec=this.argRaw(args(node).at(-1)),align=[];let depth=0;for(const char of spec){if(char==="{"){depth++;continue;}if(char==="}"){depth--;continue;}if(depth)continue;if("lcprmbXS".includes(char))align.push(char==="c"?"center":"rS".includes(char)?"right":"left");}
      const rows=[];let row=[],cell=[];const pushCell=()=>{row.push(cell);cell=[];},pushRow=()=>{pushCell();if(row.some(nodes=>plain(nodes).trim()))rows.push(row);row=[];};
      for(const child of node.content||[]){if(child.type==="macro"&&["hline","toprule","midrule","bottomrule","addlinespace","cline","cmidrule"].includes(child.content))continue;if(child.type==="string"&&child.content==="&")pushCell();else if(child.type==="macro"&&child.content==="\\")pushRow();else cell.push(child);}if(cell.length||row.length)pushRow();
      const renderRow=(cells,tag)=>{let column=0;return`<tr>${cells.map(nodes=>{const meaningful=nodes.filter(item=>item.type!=="whitespace"),multi=meaningful.length===1&&meaningful[0].content==="multicolumn"?meaningful[0]:null,columns=multi?Math.max(1,parseInt(this.argRaw(args(multi)[0]),10)||1):1,value=multi?args(multi).at(-1).content:nodes,columnAlign=multi?({c:"center",r:"right",l:"left"}[this.argRaw(args(multi)[1]).replace(/\|/g,"")]||align[column]):align[column];column+=columns;return`<${tag} class="align-${columnAlign||"left"}"${columns>1?` colspan="${columns}"`:""}>${this.inline(value)}</${tag}>`;}).join("")}</tr>`;};
      return this.block(`<table><thead>${rows.length?renderRow(rows[0],"th"):""}</thead><tbody>${rows.slice(1).map(cells=>renderRow(cells,"td")).join("")}</tbody></table>`,node,"div",` class="table-wrap" data-table-format="tex" data-column-spec="${escape(spec)}"`);
    }
    list(node){
      const tag=envName(node)==="enumerate"?"ol":"ul",items=[];for(const child of node.content||[])if(child.type==="macro"&&child.content==="item"){const content=child.args?.at(-1)?.content||[];items.push(`<li>${this.inline(content)}</li>`);}return this.block(items.join(""),node,tag);
    }
    blocks(nodes){
      const output=[];let paragraph=[];
      const flush=()=>{if(!paragraph.length)return;const visible=paragraph.some(node=>!["whitespace","comment","parbreak"].includes(node.type)&&!(node.type==="macro"&&["label","centering","noindent","small","normalsize"].includes(node.content))),html=this.inline(paragraph),first=paragraph.find(node=>Number.isFinite(start(node))),last=[...paragraph].reverse().find(node=>Number.isFinite(end(node)));if(visible&&html.trim())output.push(this.block(html,{position:{start:{offset:start(first)||0},end:{offset:end(last)||0}}}));else output.push(html);paragraph=[];};
      for(const node of nodes||[]){
        const name=envName(node),heading=node.type==="macro"&&["section","subsection","subsubsection","paragraph","subparagraph"].includes(node.content);
        if(node.type==="parbreak"){flush();continue;}
        if(heading){flush();const tag={section:"h1",subsection:"h2",subsubsection:"h3",paragraph:"h4",subparagraph:"h5"}[node.content],target=this.targets.get(node);output.push(this.block(this.inline(args(node).at(-1)?.content||[]),node,tag,target?` id="${target.id}"`:""));continue;}
        if(node.type==="displaymath"||node.type==="mathenv"){flush();output.push(this.math(node));continue;}
        if(node.type==="environment"){
          flush();if(/^figure\*?$|^table\*?$/.test(name))output.push(this.float(node));else if(/^(tabular\*?|tabularx|longtable)$/.test(name))output.push(this.table(node));else if(["itemize","enumerate"].includes(name))output.push(this.list(node));else if(["quote","quotation"].includes(name))output.push(this.block(this.blocks(node.content),node,"blockquote"));else output.push(this.blocks(node.content));continue;
        }
        if(node.type==="macro"&&node.content==="includegraphics"){flush();output.push(this.block(this.picture(node),node,"figure",' class="tex-figure"'));continue;}
        paragraph.push(node);
      }
      flush();return output.join("");
    }
    render(){
      const tree=Parser.parse(this.source);normalizePositions(tree,this.source);let content=tree.content;const documentNode=content.find(node=>node.type==="environment"&&envName(node)==="document");if(documentNode)content=documentNode.content;this.register(content);return this.blocks(content)||"<p></p>";
    }
  }

  function renderTex(source,options={}){
    try{return new TexRenderer(source,options).render();}
    catch{return`<p class="tex-incomplete" data-block-start="0" data-block-end="${source.length}" title="当前 TeX 尚未闭合，暂显示原文"><span data-source-start="0" data-source-end="${source.length}" data-source-map="linear">${escape(source)}</span></p>`;}
  }
  function sourceMap(root){
    const entries=[],atoms=[];let offset=0;
    function walk(node){
      if(node.nodeType===3){offset+=(node.nodeValue||"").length;return;}
      if(node.nodeType!==1)return;
      const a=Number(node.dataset.sourceStart),b=Number(node.dataset.sourceEnd),mode=node.dataset.sourceMap;
      if(mode&&Number.isFinite(a)&&Number.isFinite(b)){
        const text=node.textContent||"",entry={type:"equal",aStart:a,aEnd:b,bStart:offset,bEnd:offset+text.length,linear:mode==="linear"&&b-a===text.length,element:node};entries.push(entry);if(mode==="atomic")atoms.push(entry);offset+=text.length;return;
      }
      for(const child of node.childNodes)walk(child);
    }
    walk(root);return{entries,atoms};
  }
  async function typesetMath(root,mathJax){
    if(!mathJax?.tex2svgPromise)return;
    for(const token of [...root.querySelectorAll(".math-token")]){
      if(!root.contains(token))continue;
      try{const node=await mathJax.tex2svgPromise(token.dataset.source,{display:token.dataset.display==="true"});if(!root.contains(token))continue;for(const attribute of token.attributes)if(attribute.name.startsWith("data-"))node.setAttribute(attribute.name,attribute.value);node.contentEditable="false";token.replaceWith(node);}catch{}
    }
  }
  return{renderTex,sourceMap,typesetMath};
});
