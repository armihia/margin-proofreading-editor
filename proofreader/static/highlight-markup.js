(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory(require("./text-coordinates.js"));
  else root.HighlightMarkup=factory(root.TextCoordinates);
})(globalThis,function(Coordinates){
  "use strict";
  function groupEnd(text,start,format){
    let depth=1;
    for(let index=start+1;index<text.length;index++){
      if(text[index]==="\\"){index++;continue;}
      if(format==="tex"&&text[index]==="%"){const end=text.indexOf("\n",index);if(end<0)return -1;index=end;continue;}
      if(text[index]==="{")depth++;else if(text[index]==="}"&&!--depth)return index+1;
    }return -1;
  }
  function scan(text,format="tex"){
    text=String(text??"");const spans=[],tokens=[];
    for(let index=0;index<text.length;){
      if(format==="tex"&&text[index]==="%"){const end=text.indexOf("\n",index);index=end<0?text.length:end+1;continue;}
      if(format==="md"&&text.startsWith("<!--",index)){const end=text.indexOf("-->",index+4);index=end<0?text.length:end+3;continue;}
      if(format==="md"&&(text[index]==="`"||text[index]==="~")){
        const match=text.slice(index).match(/^(`+|~{3,})/);if(match){const end=text.indexOf(match[0],index+match[0].length);if(end>=0){index=end+match[0].length;continue;}}
      }
      if(text[index]!=="\\"){index++;continue;}
      const verb=text.slice(index).match(/^\\verb\*?([^\w\s])/);if(format==="tex"&&verb){const end=text.indexOf(verb[1],index+verb[0].length);index=end<0?text.length:end+1;continue;}
      if(text.startsWith("\\highlight",index)&&!/[A-Za-z@_:]/.test(text[index+10]||"")){
        let opening=index+10;while(/\s/u.test(text[opening]||"")&&opening<text.length)opening++;
        if(text[opening]==="{"){const end=groupEnd(text,opening,format);if(end>=0){const span={start:index,contentStart:opening+1,contentEnd:end-1,end};spans.push(span);tokens.push({start:index,end:span.contentStart},{start:span.contentEnd,end});index=span.contentStart;continue;}}
      }
      index+=2;
    }
    tokens.sort((a,b)=>a.start-b.start);return{spans,tokens};
  }
  function clean(text,format="tex"){
    text=String(text??"");const {tokens}=scan(text,format);let value="",cursor=0;
    for(const token of tokens){value+=text.slice(cursor,token.start);cursor=token.end;}value+=text.slice(cursor);
    const mapOffset=position=>{let removed=0;for(const token of tokens){if(position<=token.start)break;if(position<token.end)return token.start-removed;removed+=token.end-token.start;}return position-removed;};
    return{text:value,mapOffset,tokens};
  }
  function strip(text,format="tex"){return clean(text,format).text;}
  function cleanPayload(payload,format="tex"){
    const result=clean(payload.text,format),annotations=(payload.annotations||[]).map(item=>({...item,start:result.mapOffset(item.start),end:result.mapOffset(item.end)}));
    let selection=payload.selection;if(selection){const start=result.mapOffset(selection.start),end=result.mapOffset(selection.end);selection={...selection,start,end,text:result.text.slice(start,end)};}
    return{...payload,text:result.text,annotations,selection};
  }
  function render(text,leaf,format="txt"){
    const math=format==="md"?[...text.matchAll(/(?<!\\)\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<![\\$])\$[^\n$]+\$(?!\$)/g)].map(match=>({start:match.index,end:match.index+match[0].length})):[];
    const spans=scan(text,format).spans.filter(span=>!math.some(range=>span.start>range.start&&span.start<range.end));let prefix="@@MANUAL_MARK";while(text.includes(prefix))prefix+="@";
    function part(start,end){let value="",cursor=start;const replacements=[];for(const span of spans)if(span.start>=cursor&&span.end<=end){const token=`${prefix}${replacements.length}@@`;value+=text.slice(cursor,span.start)+token;replacements.push(`<span class="tex-highlight" data-tex-command="highlight">${part(span.contentStart,span.contentEnd)}</span>`);cursor=span.end;}let html=leaf(value+text.slice(cursor,end));replacements.forEach((replacement,index)=>{html=html.replace(`${prefix}${index}@@`,()=>replacement);});return html;}
    return part(0,text.length);
  }
  function rangeFor(root,start,end){const a=Coordinates.pointAtOffset(root,start),b=Coordinates.pointAtOffset(root,end);if(!a||!b||end<=start)return null;const range=root.ownerDocument.createRange();range.setStart(a.node,a.offset);range.setEnd(b.node,b.offset);return range;}
  function plainText(fragment){
    const parts=[];const append=value=>{if(value)parts.push({value,synthetic:false});},breakLine=()=>{if(parts.length&&!parts.at(-1).value.endsWith("\n"))parts.push({value:"\n",synthetic:true});};
    function visit(node){
      if(node.nodeType===3){append(node.nodeValue||"");return;}if(node.nodeType!==1&&node.nodeType!==11)return;
      if(node.nodeType===1){
        if(node.matches("[hidden],[data-source-generated]"))return;
        if(node.matches("mjx-container[data-source],.math-token[data-source]")){append(node.dataset.texSource||(node.dataset.display==="true"?`\\[${node.dataset.source}\\]`:`$${node.dataset.source}$`));return;}
        if(node.tagName==="BR"){append("\n");return;}
      }
      const block=node.nodeType===1&&/^(P|DIV|H[1-6]|LI|TR|BLOCKQUOTE|PRE)$/.test(node.tagName);if(block)breakLine();
      for(const child of node.childNodes)visit(child);if(block)breakLine();if(node.nodeType===1&&/^(TD|TH)$/.test(node.tagName)&&node.nextElementSibling)append("\t");
    }
    visit(fragment);while(parts.at(-1)?.synthetic)parts.pop();return Coordinates.normalize(parts.map(part=>part.value).join(""));
  }
  function copyRange(range,root,format="tex",{raw=false}={}){
    const selected=Coordinates.offsetsFromRange(range,root);if(!selected)return null;
    const spans=scan(Coordinates.text(root),format).spans.filter(span=>{
      const point=Coordinates.pointAtOffset(root,span.start);if(!raw&&point?.node.parentElement?.closest("code,pre"))return false;
      const command=rangeFor(root,span.start,span.start+10);return !command?.cloneContents().querySelector("br,div,p,h1,h2,h3,h4,h5,h6,li,tr");
    }),tokens=spans.flatMap(span=>[{start:span.start,end:span.contentStart},{start:span.contentEnd,end:span.end}]).sort((a,b)=>a.start-b.start),removed=tokens.filter(token=>token.start<selected.end&&token.end>selected.start);
    const rendered=[...root.querySelectorAll('.tex-highlight,[data-tex-command="highlight"]')].some(node=>range.intersectsNode(node));
    if(!removed.length&&!rendered)return null;
    let fragment=range.cloneContents();
    // 只编辑副本；选区即使从标注内部开始，也能去掉其选中的闭括号。
    for(let index=removed.length-1;index>=0;index--){const token=removed[index],part=rangeFor(fragment,Math.max(0,token.start-selected.start),Math.min(selected.end,token.end)-selected.start);part?.deleteContents();}
    for(const node of [...fragment.querySelectorAll('.tex-highlight,[data-tex-command="highlight"]')])node.replaceWith(...node.childNodes);
    let ancestor=range.commonAncestorContainer.nodeType===1?range.commonAncestorContainer:range.commonAncestorContainer.parentElement;
    while(ancestor&&ancestor!==root&&!/^(P|DIV|H[1-6]|LI|TD|TH|TR)$/.test(ancestor.tagName)){
      if(/^(STRONG|B|EM|I|U|CODE|SUP|SUB|A)$/.test(ancestor.tagName)){const wrapper=ancestor.cloneNode(false);wrapper.removeAttribute("id");wrapper.append(fragment);fragment=root.ownerDocument.createDocumentFragment();fragment.append(wrapper);}ancestor=ancestor.parentElement;
    }
    const container=root.ownerDocument.createElement("div");container.append(fragment);
    return{text:plainText(container),html:container.innerHTML};
  }
  function editable(root){
    if(!root)return false;
    if(root.tagName==="TEXTAREA"||root.tagName==="INPUT")return!root.disabled&&!root.readOnly;
    return root.isContentEditable===true||root.contentEditable==="true"||(root.contentEditable!=="false"&&root.getAttribute("contenteditable")==="true");
  }
  function deleteSelection(root,range){
    if(!editable(root))return false;
    const document=root.ownerDocument,window=document.defaultView,field=root.tagName==="TEXTAREA"||root.tagName==="INPUT",selection=window.getSelection();
    const start=field?root.selectionStart:null,end=field?root.selectionEnd:null;
    if(field?(start===null||end===null||end<=start):(!range||range.collapsed||!root.contains(range.commonAncestorContainer)))return false;
    if(!field)for(const node of [range.startContainer,range.endContainer]){
      const parent=node.nodeType===1?node:node.parentElement,blocked=parent?.closest('[contenteditable="false"]');
      if(blocked&&root.contains(blocked))return false;
    }
    root.focus({preventScroll:true});
    if(document.activeElement!==root)return false;
    if(field)root.setSelectionRange(start,end);else{selection.removeAllRanges();selection.addRange(range);}
    const snapshot=()=>field?root.value:root.innerHTML,before=snapshot();let inputSeen=false,nativeAvailable=false;
    const observe=()=>{inputSeen=true;};root.addEventListener("input",observe,true);
    try{
      // 原生编辑命令可保留浏览器撤销记录；不支持时才使用已有的 DOM 编辑方式。
      try{nativeAvailable=typeof document.execCommand==="function"&&(typeof document.queryCommandSupported!=="function"||document.queryCommandSupported("delete"));if(nativeAvailable)document.execCommand("delete",false);}catch{}
      if(snapshot()===before&&!nativeAvailable){
        if(!root.dispatchEvent(new window.InputEvent("beforeinput",{bubbles:true,cancelable:true,inputType:"deleteByCut"})))return false;
        if(field)root.setRangeText("",start,end,"start");
        else{range.deleteContents();range.collapse(true);root.normalize();selection.removeAllRanges();selection.addRange(range);}
      }
      if(snapshot()===before)return false;
      if(!inputSeen)root.dispatchEvent(new window.InputEvent("input",{bubbles:true,inputType:"deleteByCut"}));
      return true;
    }finally{root.removeEventListener("input",observe,true);}
  }
  function copyOrCut(event,copied,root=null,range=null){
    if(event.defaultPrevented||!copied||!event.clipboardData||!["copy","cut"].includes(event.type))return false;
    try{event.clipboardData.setData("text/plain",copied.text);}catch{
      event.preventDefault();throw new Error(event.type==="cut"?"剪贴板写入失败，未执行剪切，请重试。":"剪贴板写入失败，请重试。");
    }
    if(typeof copied.html==="string")try{event.clipboardData.setData("text/html",copied.html);}catch{}
    event.preventDefault();
    if(event.type==="cut"&&editable(root)&&!deleteSelection(root,range))throw new Error("内容已复制，但未能删除选区，请重试剪切。");
    return true;
  }
  class Layer{
    constructor(descriptors){this.descriptors=descriptors;this.window=descriptors[0].root.ownerDocument.defaultView;this.timer=null;this.observer=new this.window.MutationObserver(()=>this.schedule());for(const item of descriptors)this.observer.observe(item.root,{subtree:true,childList:true,characterData:true});}
    schedule(){if(!this.timer)this.timer=this.window.setTimeout(()=>this.refresh(),80);}
    refresh(){
      this.window.clearTimeout(this.timer);this.timer=null;const registry=this.window.CSS?.highlights,Highlight=this.window.Highlight;if(!registry||!Highlight)return;registry.delete("manual-highlight");const highlight=new Highlight();highlight.priority=-2;
      for(const item of this.descriptors){if(item.enabled&&!item.enabled())continue;
        const blocked=[...item.root.querySelectorAll('.diff-delete,.diff-add,.diff-modify')].map(node=>{const range=item.root.ownerDocument.createRange();range.selectNodeContents(node);return Coordinates.offsetsFromRange(range,item.root);}).filter(Boolean).sort((a,b)=>a.start-b.start);
        for(const span of scan(Coordinates.text(item.root),item.format?.()||"tex").spans){let cursor=span.contentStart;for(const part of blocked){if(part.end<=cursor||part.start>=span.contentEnd)continue;const before=rangeFor(item.root,cursor,Math.min(part.start,span.contentEnd));if(before)highlight.add(before);cursor=Math.max(cursor,part.end);}const range=rangeFor(item.root,cursor,span.contentEnd);if(range)highlight.add(range);}
      }
      if(highlight.size)registry.set("manual-highlight",highlight);
    }
    disconnect(){this.observer.disconnect();this.window.clearTimeout(this.timer);this.window.CSS?.highlights?.delete("manual-highlight");}
  }
  return{scan,strip,clean,cleanPayload,render,copyRange,copyOrCut,Layer};
});
