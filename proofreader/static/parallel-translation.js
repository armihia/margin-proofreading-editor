(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory(require("./text-coordinates.js"),require("./comparison.js"),require("./citations.js"),require("./highlight-markup.js"),require("./glossary-highlighter.js"));
  else root.ParallelTranslation=factory(root.TextCoordinates,root.PaperComparison,root.PaperCitations,root.HighlightMarkup,root.GlossaryHighlighter);
})(globalThis,function(Coordinates,Comparison,Citations,Highlights,Terms){
  "use strict";
  const blocks="p,h1,h2,h3,h4,h5,h6,div,ul,ol,li,table,thead,tbody,tfoot,tr,td,th,figure,figcaption,blockquote,pre";
  const skipped="[hidden],[data-source-generated],.figure-placeholder,.math-block,pre";
  const atoms="mjx-container[data-source],.math-token[data-source],code,.tex-reference,.tex-citation,.tex-footnote";
  const overlap=(a,b)=>a.end>b.start&&a.start<b.end;
  const texEscape=value=>value.replace(/[\\#$%&_{}~^]/g,char=>({"\\":"\\textbackslash{}","~":"\\textasciitilde{}","^":"\\textasciicircum{}"}[char]||`\\${char}`));

  function glossaryMatchers(entries){
    return(entries||[]).map(entry=>{
      const rule={source:String(entry.source||"").trim(),target:String(entry.target||"").trim(),note:String(entry.note||"").trim(),caseSensitive:Boolean(entry.caseSensitive)};
      return{rule,order:JSON.stringify(rule),patterns:Terms.compile([{source:rule.source,target:"",caseSensitive:rule.caseSensitive}])};
    }).filter(item=>item.rule.source&&item.rule.target).sort((a,b)=>a.order<b.order?-1:a.order>b.order?1:0);
  }
  function glossaryRules(prose,matchers){
    const candidates=[];for(const item of matchers)for(const range of Terms.matches(prose,item.patterns))candidates.push({...range,item});
    // 与已有术语高亮一致：重叠时优先长短语，其次优先区分大小写的条目。
    candidates.sort((a,b)=>a.start-b.start||b.end-a.end||Number(b.item.rule.caseSensitive)-Number(a.item.rule.caseSensitive));
    const used=new Set();let end=0;for(const hit of candidates)if(hit.start>=end){used.add(hit.item);end=hit.end;}
    return matchers.filter(item=>used.has(item)).map(item=>item.rule);
  }

  function serialize(node,format){
    if(node.nodeType===3)return format==="tex"?texEscape(node.nodeValue||""):node.nodeValue||"";
    if(node.nodeType!==1&&node.nodeType!==11)return"";
    if(node.nodeType===1){
      if(node.matches("[hidden],[data-source-generated],.figure-placeholder"))return"";
      if(node.matches("mjx-container[data-source],.math-token[data-source]"))return node.dataset.texSource||(node.dataset.display==="true"?`\\[${node.dataset.source}\\]`:`$${node.dataset.source}$`);
      if(format==="tex"&&node.dataset.sourceMap==="atomic"&&node.dataset.texSource)return node.dataset.texSource;
      if(node.tagName==="BR")return"\n";
    }
    const inner=[...node.childNodes].map(child=>serialize(child,format)).join("");
    if(node.nodeType===1&&node.dataset.texCommand==="highlight")return`\\highlight{${inner}}`;
    if(node.nodeType===11||format==="txt")return inner;
    const tag=node.tagName.toLowerCase();
    if(format==="tex"&&node.dataset.texCommand){const command=node.dataset.texCommand;return command==="href"?`\\href{${node.dataset.texHref}}{${inner}}`:`\\${command}{${inner}}`;}
    if(tag==="strong"||tag==="b")return format==="tex"?`\\textbf{${inner}}`:`**${inner}**`;
    if(tag==="em"||tag==="i")return format==="tex"?`\\emph{${inner}}`:`*${inner}*`;
    if(tag==="u"&&format==="tex")return`\\underline{${inner}}`;
    if(tag==="code")return format==="tex"?`\\texttt{${inner}}`:`\`${inner}\``;
    if(tag==="a"&&node.hasAttribute("href")&&!node.classList.contains("tex-reference"))return format==="tex"?`\\href{${node.getAttribute("href")}}{${inner}}`:`[${inner}](${node.getAttribute("href")})`;
    return inner;
  }
  function stripMapping(root){
    for(const node of [root,...root.querySelectorAll("*")]){
      for(const attribute of [...node.attributes])if(attribute.name==="contenteditable"||(node!==root&&attribute.name==="id"&&!node.closest("mjx-container"))||/^data-(?:source|block|format|caption)-/.test(attribute.name))node.removeAttribute(attribute.name);
      node.classList.remove("mirror-element-exact","mirror-element-probable","find-element-current");
    }
  }
  function sentenceParts(text,protectedRanges=[],lineBreaks=[]){
    // 按显示后的句子分段，公式、代码、引用里的句点不作为句号。
    let cursor=0,masked="";
    for(const item of [...protectedRanges].sort((a,b)=>a.start-b.start)){
      if(item.start<cursor)continue;
      masked+=text.slice(cursor,item.start)+"x".repeat(item.end-item.start);cursor=item.end;
    }
    masked+=text.slice(cursor);
    // <br> 没有 textContent，在分句时补空格，返回时仍还原为真实 DOM 字符坐标。
    const inserted=[];let spaced="";cursor=0;
    for(const position of [...lineBreaks].sort((a,b)=>a-b)){if(position<cursor||position>masked.length)continue;spaced+=masked.slice(cursor,position)+" ";inserted.push(spaced.length-1);cursor=position;}
    spaced+=masked.slice(cursor);const originalOffset=offset=>offset-inserted.filter(position=>position<offset).length;
    return Comparison.sentenceRanges(spaced).map(({start,end})=>({start:originalOffset(start),end:originalOffset(end)}));
  }
  function runRange(nodes,start,end){
    const document=nodes[0].ownerDocument,range=document.createRange(),texts=[];
    for(const node of nodes){if(node.nodeType===3)texts.push(node);else{const walker=document.createTreeWalker(node,4);let text;while((text=walker.nextNode()))texts.push(text);}}
    function point(offset,isEnd){
      let seen=0;
      for(const node of texts){const value=node.nodeValue||"",length=Coordinates.normalize(value).length;if(offset<seen+length||(isEnd&&offset===seen+length))return{node,offset:Coordinates.rawOffset(value,offset-seen)};seen+=length;}
      const node=texts.at(-1);return node?{node,offset:node.nodeValue.length}:null;
    }
    if(start===0)range.setStartBefore(nodes[0]);else{const a=point(start,false);if(!a)return null;range.setStart(a.node,a.offset);}
    const total=texts.reduce((sum,node)=>sum+Coordinates.normalize(node.nodeValue||"").length,0);
    if(end===total)range.setEndAfter(nodes.at(-1));else{const b=point(end,true);if(!b)return null;range.setEnd(b.node,b.offset);}
    return range;
  }
  function contextualContents(range,limit){
    let fragment=range.cloneContents(),ancestor=range.commonAncestorContainer;
    if(ancestor.nodeType===3)ancestor=ancestor.parentElement;
    while(ancestor&&ancestor!==limit&&!ancestor.matches(blocks)){
      const wrapper=ancestor.cloneNode(false);wrapper.append(fragment);fragment=range.startContainer.ownerDocument.createDocumentFragment();fragment.append(wrapper);ancestor=ancestor.parentElement;
    }
    return fragment;
  }
  function buildUnits(sourceRoot,resultRoot,format){
    const document=sourceRoot.ownerDocument,units=[],copies=new Map();
    resultRoot.innerHTML=sourceRoot.innerHTML;
    function mapNodes(a,b){copies.set(a,b);for(let i=0;i<a.childNodes.length;i++)mapNodes(a.childNodes[i],b.childNodes[i]);}
    mapNodes(sourceRoot,resultRoot);
    function run(nodes){
      if(!nodes.length)return;
      const range=document.createRange();range.setStartBefore(nodes[0]);range.setEndAfter(nodes.at(-1));
      const base=Coordinates.offsetsFromRange(range,sourceRoot);if(!base?.text.trim())return;
      const protectedRanges=[];
      for(const node of sourceRoot.querySelectorAll(atoms)){
        if(!range.intersectsNode(node))continue;
        const atom=document.createRange();atom.selectNodeContents(node);const spec=Coordinates.offsetsFromRange(atom,sourceRoot);
        if(spec&&spec.start>=base.start&&spec.end<=base.end)protectedRanges.push({start:spec.start-base.start,end:spec.end-base.start});
      }
      const lineBreaks=[];for(const br of sourceRoot.querySelectorAll("br")){if(!range.intersectsNode(br))continue;const prefix=document.createRange();prefix.selectNodeContents(sourceRoot);prefix.setEndBefore(br);lineBreaks.push(Coordinates.normalize(prefix.toString()).length-base.start);}
      for(const sentence of sentenceParts(base.text,protectedRanges,lineBreaks)){
        const start=base.start+sentence.start,end=base.start+sentence.end,selection=runRange(nodes,sentence.start,sentence.end);if(!selection)continue;
        const fragment=contextualContents(selection,nodes[0].parentElement),visible=fragment.cloneNode(true);
        visible.querySelectorAll('[hidden],[data-source-generated]').forEach(node=>node.remove());
        visible.querySelectorAll(atoms).forEach(node=>node.replaceWith(document.createTextNode("\u0000")));
        visible.querySelectorAll('br').forEach(node=>node.replaceWith(document.createTextNode("\n")));
        const prose=Coordinates.normalize(visible.textContent||"");if(!/\p{L}/u.test(prose))continue;
        const text=serialize(fragment,format);if(!text.trim())continue;
        units.push({start,end,text,prose,range:selection,targetRange:runRange(nodes.map(node=>copies.get(node)),sentence.start,sentence.end),original:fragment,status:"pending",raw:"",view:null,element:null});
      }
    }
    function visit(element){
      let inline=[];
      for(const node of element.childNodes){
        if(node.nodeType===1&&(node.matches(blocks)||node.matches(skipped))){
          run(inline);inline=[];if(!node.matches(skipped))visit(node);
        }else inline.push(node);
      }
      run(inline);
    }
    visit(sourceRoot);
    // 逆序插入保持左侧 DOM 和全篇坐标不变，不在源码中添加标记。
    for(let index=units.length-1;index>=0;index--){
      const unit=units[index],range=unit.targetRange,element=document.createElement("span");
      element.className="parallel-sentence pending";element.dataset.sentence=String(index);element.append(unit.original.cloneNode(true));
      range.deleteContents();range.insertNode(element);unit.element=element;delete unit.targetRange;
    }
    stripMapping(resultRoot);
    return units;
  }

  class ParallelTranslation{
    constructor({sourceRoot,resultRoot,renderers,request,onStatus=()=>{},onChange=()=>{}}){
      this.sourceRoot=sourceRoot;this.resultRoot=resultRoot;this.renderers=renderers;this.request=request;this.onStatus=onStatus;this.onChange=onChange;
      this.units=[];this.cache=new Map();this.context="";this.options=null;this.controller=null;this.running=false;this.generation=0;this.failure=null;this.waiting=null;
    }
    stop(){
      this.generation++;this.controller?.abort();this.controller=null;this.running=false;this.waiting=null;
      for(const unit of this.units)if(unit.status==="streaming"){unit.status="pending";unit.element.classList.remove("streaming");}
    }
    reset(){this.stop();this.units=[];this.options=null;this.failure=null;this.resultRoot.replaceChildren();this.onStatus({message:"打开文档后自动翻译",running:false});}
    async start(options,{force=false,translate=true}={}){
      this.stop();this.options=options;this.failure=null;
      const generation=this.generation;
      const settings={...options.payload.settings};delete settings.sourceFormat;delete settings.glossary;
      // 单句已按当前渲染格式序列化；仅格式识别变化不应清空其他未改句的译文。
      // 术语表只在命中的句子中生效，预设名称不属于全局模型设置。
      const payload={...options.payload,settings};delete payload.glossaryPreset;delete payload.text;const context=JSON.stringify(payload);
      const previous=this.units.filter(unit=>unit.status==="done").map(({text,raw,cacheKey})=>({text,raw,cacheKey}));
      const compatible=!force&&context===this.context;if(!compatible){this.cache.clear();this.context=context;}
      const staging=this.resultRoot.cloneNode(false),units=buildUnits(this.sourceRoot,staging,options.format),references=Citations.extract([...this.sourceRoot.querySelectorAll('.tex-citation')].map(node=>node.dataset.texSource||"").join("\n"));
      const conventional=options.payload.provider!=="llm"&&options.payload.provider!=="ollama";
      // 与实际请求正文一致：仅改变本地高亮不应触发重新翻译，也不能拆开单词。
      const canonical=text=>{const repaired=Citations.repair(text,references);return conventional?Highlights.strip(repaired,options.format):repaired;};
      const matchers=glossaryMatchers(options.glossary),keyFor=(text,rules)=>JSON.stringify([canonical(text),rules]);
      const normalizeKey=key=>{const [text,rules]=JSON.parse(key);return keyFor(text,rules);};
      for(const unit of units)unit.cacheKey=keyFor(unit.text,glossaryRules(unit.prose,matchers));
      if(compatible){
        const migrated=new Map();for(const [storedKey,raw]of this.cache){const key=normalizeKey(storedKey);if(!migrated.has(key))migrated.set(key,raw);}this.cache.clear();for(const [key,raw]of migrated)this.cache.set(key,raw);
        const old=previous.map(unit=>canonical(unit.text)),next=units.map(unit=>canonical(unit.text)),plan=Comparison.planSentenceReuse(old,next);
        for(const [nextIndex,oldIndex]of plan.reused){const oldUnit=previous[oldIndex],key=units[nextIndex].cacheKey;if(oldUnit.cacheKey&&normalizeKey(oldUnit.cacheKey)===key&&!this.cache.has(key))this.cache.set(key,oldUnit.raw);}
      }
      this.changedSentences=units.map((_,index)=>index).filter(index=>!this.cache.has(units[index].cacheKey));
      for(const unit of units){
        if(generation!==this.generation)return;
        const renderers={detectType:this.renderers.detectType||(()=>options.format),prepare:raw=>Citations.repair(raw,unit.text)};
        for(const type of ["tex","md","txt"])renderers[type]=raw=>this.inlineHtml(this.renderers[type](raw),unit);
        unit.view=new this.sourceRoot.ownerDocument.defaultView.TranslationView(unit.element,renderers);
        if(this.cache.has(unit.cacheKey)){unit.raw=this.cache.get(unit.cacheKey);unit.status="done";unit.reused=true;unit.element.classList.remove("pending");await unit.view.setText(unit.raw);}
      }
      if(generation!==this.generation)return;this.resultRoot.replaceChildren(...staging.childNodes);this.units=units;this.onChange();if(translate)return this.resume();
    }
    inlineHtml(html,unit){
      const wrapper=this.resultRoot.ownerDocument.createElement("div");wrapper.innerHTML=html;
      if(wrapper.childNodes.length===1&&wrapper.firstChild.nodeName==="P")wrapper.innerHTML=wrapper.firstChild.innerHTML;
      // 单句重渲染时，沿用整篇解析出的交叉引用编号，而不是重新解析成问号。
      for(const reference of wrapper.querySelectorAll(".tex-reference")){
        const original=[...unit.original.querySelectorAll(".tex-reference")].find(node=>node.dataset.texSource===reference.dataset.texSource);
        if(original)reference.replaceWith(original.cloneNode(true));
      }
      stripMapping(wrapper);return wrapper.innerHTML;
    }
    status(message=""){
      const completed=this.units.filter(unit=>unit.status==="done").length,total=this.units.length;
      this.onStatus({message:message||this.waiting||(this.failure?`翻译已暂停：${this.failure.error.message}`:total?`已译 ${completed} / ${total} 句${this.running?" · 翻译中…":""}`:"没有需要翻译的正文"),running:this.running,completed,total,failure:this.failure});
    }
    async resume(){
      if(this.running||!this.options)return;
      const generation=++this.generation,controller=new AbortController();this.controller=controller;this.running=true;this.failure=null;this.status();
      try{
        for(const unit of this.units){
          if(generation!==this.generation)break;
          if(unit.status==="done")continue;
          unit.status="streaming";unit.element.classList.remove("pending");unit.element.classList.add("streaming");this.status();
          try{
            if(this.cache.has(unit.cacheKey||unit.text)){unit.reused=true;await unit.view.setText(this.cache.get(unit.cacheKey||unit.text));}
            else await this.request({...this.options.payload,text:unit.text,settings:{...this.options.payload.settings,sourceFormat:this.options.format}},{view:unit.view,signal:controller.signal,onText:()=>{if(generation===this.generation)this.onChange();},onWait:message=>{if(generation===this.generation){this.waiting=message;this.status();}}});
            if(generation!==this.generation)break;
            unit.raw=unit.view.raw;unit.status="done";unit.element.classList.remove("streaming");this.cache.set(unit.cacheKey||unit.text,unit.raw);this.onChange();this.status();
          }catch(error){
            if(generation!==this.generation||error.name==="AbortError")break;
            unit.status="pending";unit.element.classList.remove("streaming");this.failure={error,unit};this.running=false;this.status(`第 ${this.units.indexOf(unit)+1} 句：${error.message}`);return;
          }
        }
      }finally{if(generation===this.generation){this.running=false;this.controller=null;this.waiting=null;this.status();}}
    }
    pause(){this.stop();this.status("翻译已暂停；点击继续可接着翻译");}
    async ignoreProtection(){
      const failure=this.failure;if(failure?.error.code!=="translation_protection"||!failure.error.translation)return;
      const {unit,error}=failure,generation=this.generation;await unit.view.setText(error.translation);if(generation!==this.generation)return;unit.raw=unit.view.raw;unit.status="done";this.cache.set(unit.cacheKey||unit.text,unit.raw);this.failure=null;this.onChange();await this.resume();
    }
    unitsForRange(range,root){
      const selected=Coordinates.offsetsFromRange(range,root);if(!selected)return[];
      if(root===this.sourceRoot)return this.units.filter(unit=>overlap(unit,selected));
      if(root!==this.resultRoot)return[];
      return this.units.filter(unit=>{const span=root.ownerDocument.createRange();span.selectNodeContents(unit.element);const spec=Coordinates.offsetsFromRange(span,root);return spec&&overlap(spec,selected);});
    }
    resultRanges(units){
      return units.map(unit=>{const range=this.resultRoot.ownerDocument.createRange();range.selectNodeContents(unit.element);const spec=Coordinates.offsetsFromRange(range,this.resultRoot);return spec?{...spec,range}:null;}).filter(spec=>spec?.end>spec?.start);
    }
    sourceRange(units){if(!units.length)return null;const range=units[0].range.cloneRange(),last=units.at(-1).range;range.setEnd(last.endContainer,last.endOffset);return range;}
    targets(range,root){
      const units=this.unitsForRange(range,root);if(!units.length)return[];
      return[{root:this.sourceRoot,mapping:{exact:units.map(({start,end,range})=>({start,end,range:range.cloneRange()})),probable:[]}},{root:this.resultRoot,mapping:{exact:this.resultRanges(units),probable:[]}}];
    }
    targetsForSourceRanges(ranges){
      const units=this.units.filter(unit=>ranges.some(range=>overlap(unit,range)));
      return{root:this.resultRoot,mapping:{exact:this.resultRanges(units),probable:[]}};
    }
  }
  ParallelTranslation.sentenceParts=sentenceParts;ParallelTranslation.serialize=serialize;ParallelTranslation.buildUnits=buildUnits;ParallelTranslation.texEscape=texEscape;ParallelTranslation.glossaryRules=(prose,entries)=>glossaryRules(prose,glossaryMatchers(entries));
  return ParallelTranslation;
});
