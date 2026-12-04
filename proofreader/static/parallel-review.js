(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory(require("./parallel-translation.js"),require("./text-coordinates.js"),require("./comparison.js"),require("./vendor/diff.js"));
  else root.ParallelReview=factory(root.ParallelTranslation,root.TextCoordinates,root.PaperComparison,root.Diff);
})(globalThis,function(Translation,Coordinates,Comparison,Diff){
  "use strict";
  const overlap=(a,b)=>a.end>b.start&&a.start<b.end;
  const escape=value=>String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const blockTags=new Set(["P","DIV","H1","H2","H3","H4","H5","H6","LI","TR","FIGURE","FIGCAPTION","BLOCKQUOTE","PRE"]);
  function tokensFor(root,translation,translated=false){
    const tokens=[],document=root.ownerDocument;let offset=0,fragments=[];
    function sentenceAt(node,start,end){
      if(translated){const span=node.nodeType===1?node.closest(".parallel-sentence"):node.parentElement?.closest(".parallel-sentence");return span?Number(span.dataset.sentence):-1;}
      return translation.units.findIndex(unit=>overlap(unit,{start,end})||(start===end&&unit.start<=start&&unit.end>start));
    }
    function append(value,html,sentence=-1){tokens.push({value,html,sentence});}
    function formatted(text,node){
      let html=escape(text),parent=node.parentElement;
      while(parent&&parent!==root&&!blockTags.has(parent.tagName)&&!parent.classList.contains("parallel-sentence")){
        if(parent.dataset.texCommand==="highlight")html=`<span class="tex-highlight" data-tex-command="highlight">${html}</span>`;
        if(["STRONG","B","EM","I","U","SUP","SUB"].includes(parent.tagName))html=`<${parent.tagName.toLowerCase()}>${html}</${parent.tagName.toLowerCase()}>`;parent=parent.parentElement;
      }
      return html;
    }
    function flush(){
      // 先连起行内标签两侧的可见文字再分词，避免 the + ir 被误判为 their 的改写。
      if(!fragments.length)return;const text=fragments.map(fragment=>fragment.text).join("");let index=0,position=0;
      for(const value of Comparison.tokenize(text)){
        const first=fragments[index],start=first.start+position,html=[];let remaining=value.length,end=start;
        while(remaining){
          const fragment=fragments[index],length=Math.min(remaining,fragment.text.length-position);
          html.push(formatted(fragment.text.slice(position,position+length),fragment.node));end=fragment.start+position+length;position+=length;remaining-=length;
          if(position===fragment.text.length){index++;position=0;}
        }
        append(value,html.join(""),sentenceAt(first.node,start,end));
      }
      fragments=[];
    }
    function visit(node){
      if(node.nodeType===3){
        const text=Coordinates.normalize(node.nodeValue||"");if(text)fragments.push({text,node,start:offset});offset+=text.length;return;
      }
      if(node.nodeType!==1)return;
      const text=Coordinates.text(node);
      if(node.matches("[hidden],[data-source-generated],.parallel-placeholder")){offset+=text.length;return;}
      if(node.matches("mjx-container[data-source],.math-token[data-source],.math-block,.figure-placeholder,code,.tex-reference,.tex-citation")){
        flush();
        const range=document.createRange();range.selectNodeContents(node);const spec=Coordinates.offsetsFromRange(range,root),sentence=sentenceAt(node,spec.start,spec.end);
        const clone=node.cloneNode(true);clone.querySelectorAll("[id]").forEach(element=>{if(!element.closest("mjx-container"))element.removeAttribute("id");});clone.removeAttribute("id");
        const value=node.matches("mjx-container,.math-token,.math-block")?`\u0000math:${node.dataset.texSource||node.dataset.source}`:node.matches(".figure-placeholder")?`\u0000figure:${node.dataset.texSource||text}`:text;
        append(value,clone.outerHTML,sentence);offset+=text.length;return;
      }
      if(node.tagName==="BR"){flush();append("\n","\n");return;}
      const boundary=blockTags.has(node.tagName)||node.tagName==="TD"||node.tagName==="TH"||node.classList.contains("parallel-sentence");if(boundary)flush();
      for(const child of node.childNodes)visit(child);
      if(boundary)flush();
      if(blockTags.has(node.tagName))append("\n\n","\n\n");
      else if(node.tagName==="TD"||node.tagName==="TH")append(" | "," | ");
    }
    for(const child of root.childNodes)visit(child);flush();
    return tokens;
  }
  function changesFor(before,after){return Diff.diffArrays(before,after,{comparator:(a,b)=>a.value===b.value});}
  function sentenceLinks(before,after,oldCount,newCount){
    const scores=new Map();let a=0,b=0;
    for(const change of changesFor(before,after)){
      if(change.removed){a+=change.count;continue;}if(change.added){b+=change.count;continue;}
      for(let index=0;index<change.count;index++){
        const left=before[a+index],right=after[b+index];if(left.sentence<0||right.sentence<0||!/[\p{L}\p{N}]/u.test(left.value))continue;
        const key=`${left.sentence}:${right.sentence}`,item=scores.get(key)||{old:left.sentence,new:right.sentence,score:0};item.score++;scores.set(key,item);
      }a+=change.count;b+=change.count;
    }
    const links={old:new Map(),new:new Map()};
    for(const side of ["old","new"]){
      const other=side==="old"?"new":"old",count=side==="old"?oldCount:newCount,otherCount=side==="old"?newCount:oldCount;
      for(let index=0;index<count;index++){
        let best=null;for(const item of scores.values())if(item[side]===index&&(!best||item.score>best.score))best=item;
        if(otherCount)links[side].set(index,best?best[other]:Math.min(otherCount-1,Math.round(index*Math.max(0,otherCount-1)/Math.max(1,count-1))));
      }
    }
    return links;
  }
  function renderDifference(before,after,root){
    root.replaceChildren();const entries=[],parts=[],changes=changesFor(before,after),document=root.ownerDocument;let a=0,b=0;
    function append(token,sides,kind){
      const last=parts.at(-1);if(last&&!last.arrow&&last.kind===kind&&last.sides.old===sides.old&&last.sides.new===sides.new){last.html+=token.html;return;}
      parts.push({html:token.html,sides,kind});
    }
    for(let index=0;index<changes.length;){
      const change=changes[index];
      if(!change.added&&!change.removed){for(let k=0;k<change.count;k++)append(after[b+k],{old:before[a+k].sentence,new:after[b+k].sentence},"");a+=change.count;b+=change.count;index++;continue;}
      const removed=[],added=[];
      while(index<changes.length&&(changes[index].added||changes[index].removed)){
        const item=changes[index++];if(item.removed){for(let k=0;k<item.count;k++)removed.push(before[a++]);}else for(let k=0;k<item.count;k++)added.push(after[b++]);
      }
      const modified=removed.length&&added.length;
      for(const token of removed)append(token,{old:token.sentence},modified?"modify parallel-diff-old":"delete");
      if(modified)parts.push({arrow:true});
      for(const token of added)append(token,{new:token.sentence},modified?"modify parallel-diff-new":"add");
    }
    const fragment=document.createDocumentFragment();let offset=0;for(const part of parts){const span=document.createElement("span");if(part.arrow){span.className="diff-arrow";span.textContent=" → ";}else{span.className=`parallel-diff-token${part.kind?` diff-${part.kind}`:""}`;span.innerHTML=part.html;entries.push({element:span,sides:part.sides,spec:{start:offset,end:offset+Coordinates.text(span).length}});}offset+=Coordinates.text(span).length;fragment.append(span);}root.append(fragment);for(const entry of entries){const range=document.createRange();range.selectNodeContents(entry.element);entry.spec.range=range;}return entries;
  }

  return class ParallelReview{
    static sentenceLinks=sentenceLinks;
    static tokensFor=tokensFor;
    constructor({originalRoot,originalTranslationRoot,revisedRoot,revisedTranslationRoot,sourceDiffRoot,translationDiffRoot,renderers,request,onStatus=()=>{},onChange=()=>{}}){
      Object.assign(this,{originalRoot,originalTranslationRoot,revisedRoot,revisedTranslationRoot,sourceDiffRoot,translationDiffRoot,onStatus,onChange});
      this.leftVersion="old";this.rightVersion="old";this.generation=0;this.preparing=false;this.sourceDirty=false;this.paused=false;this.hasRevision=false;this.diffTimer=null;this.links={old:new Map(),new:new Map()};this.sourceEntries=[];this.translationEntries=[];
      const shared={renderers,request,onStatus:()=>this.status(),onChange:()=>{if(this.preparing||this.sourceDirty)return;this.scheduleTranslationDiff();onChange();}};
      this.original=new Translation({...shared,sourceRoot:originalRoot,resultRoot:originalTranslationRoot});
      this.revised=new Translation({...shared,sourceRoot:revisedRoot,resultRoot:revisedTranslationRoot});
    }
    roots(){return{left:this.leftVersion==="old"?this.originalRoot:this.leftVersion==="new"?this.revisedRoot:this.sourceDiffRoot,right:this.rightVersion==="old"?this.originalTranslationRoot:this.rightVersion==="new"?this.revisedTranslationRoot:this.translationDiffRoot};}
    setVersions(left,right){
      this.leftVersion=left;this.rightVersion=right;const roots=this.roots();
      if(this.originalRoot.parentElement)this.originalRoot.parentElement.dataset.parallelVersion=left;
      if(this.originalTranslationRoot.parentElement)this.originalTranslationRoot.parentElement.dataset.parallelVersion=right;
      for(const root of [this.originalRoot,this.revisedRoot,this.sourceDiffRoot])root.classList.toggle("parallel-hidden",root!==roots.left);
      for(const root of [this.originalTranslationRoot,this.revisedTranslationRoot,this.translationDiffRoot])root.classList.toggle("parallel-hidden",root!==roots.right);
      this.onChange();
    }
    stop(){this.generation++;this.preparing=false;this.original.stop();this.revised.stop();clearTimeout(this.diffTimer);}
    invalidate(){this.stop();this.preparing=true;this.status();}
    reset(){this.stop();this.original.reset();this.revised.reset();this.sourceDirty=false;this.sourceEntries=[];this.translationEntries=[];this.hasRevision=false;this.sourceDiffRoot.replaceChildren();this.translationDiffRoot.replaceChildren();this.status();}
    async start(originalOptions,revisedOptions,{force=false}={}){
      this.stop();const generation=this.generation;this.paused=false;this.preparing=true;this.hasRevision=Boolean(revisedOptions);this.status();
      if(this.revised.cache===this.original.cache)this.revised.cache=new Map(this.revised.cache);
      await this.original.start(originalOptions,{force,translate:false});if(generation!==this.generation)return;
      if(revisedOptions)await this.revised.start(revisedOptions,{force,translate:false});else{this.revised.reset();this.revisedRoot.textContent="在修改稿输入区粘贴需要对比的文段";this.revisedTranslationRoot.textContent="输入修改稿后自动翻译";}
      if(generation!==this.generation)return;
      if(revisedOptions&&this.original.context===this.revised.context){for(const [text,raw]of this.revised.cache)if(!this.original.cache.has(text))this.original.cache.set(text,raw);this.revised.cache=this.original.cache;}
      this.preparing=false;this.sourceDirty=false;this.buildSourceDiff();this.buildTranslationDiff();this.onChange();await this.resume();
    }
    failure(){return [this.original,this.revised].find(track=>track.failure)||null;}
    status(){
      if(!this.original||!this.revised)return;
      const tracks=this.hasRevision?[this.original,this.revised]:[this.original],completed=tracks.reduce((sum,track)=>sum+track.units.filter(unit=>unit.status==="done").length,0),total=tracks.reduce((sum,track)=>sum+track.units.length,0),running=this.preparing||tracks.some(track=>track.running),failed=this.failure();
      const counts=tracks.map((track,index)=>{const reused=track.units.filter(unit=>unit.reused).length;return`${index?"修改稿":"原文"} ${track.units.filter(unit=>unit.status==="done").length}/${track.units.length} 句${reused?`（复用 ${reused}）`:""}`;}).join(" · ");
      const waiting=tracks.find(track=>track.waiting)?.waiting;
      const message=failed?`${failed===this.revised?"修改稿":"原文"}：${failed.failure.error.message}`:this.preparing?"正在准备句子对照…":this.paused?`${counts} · 已暂停`:waiting?`${counts} · ${waiting}`:total?`${counts}${running?" · 翻译中…":""}`:"打开文档后自动翻译";
      this.onStatus({message,running,completed,total,failure:failed?.failure});
    }
    async resume(){
      const generation=++this.generation;this.paused=false;const tracks=this.rightVersion==="new"?[this.revised,this.original]:[this.original,this.revised];
      for(const track of tracks){if(generation!==this.generation)return;if(track===this.revised&&!this.hasRevision)continue;await track.resume();if(track.failure)break;}
      if(generation===this.generation){this.buildTranslationDiff();this.status();this.onChange();}
    }
    pause(){this.stop();this.paused=true;this.status();}
    async ignoreProtection(){const track=this.failure(),generation=this.generation;if(!track)return;await track.ignoreProtection();if(generation===this.generation&&!track.failure)await this.resume();}
    refreshSourceDiff(originalFormat,revisedFormat){
      // 本地差异不等待翻译，也不改动译文、缓存或请求队列。临时句子范围只用于本次对比。
      this.hasRevision=revisedFormat!==null;this.sourceDirty=true;
      const sourceTrack=(root,format)=>({units:Translation.buildUnits(root,root.cloneNode(false),format)});
      if(this.hasRevision)this.buildSourceDiff(sourceTrack(this.originalRoot,originalFormat),sourceTrack(this.revisedRoot,revisedFormat));else this.buildSourceDiff();this.onChange();
    }
    buildSourceDiff(original=this.original,revised=this.revised){
      if(!this.hasRevision){this.sourceDiffRoot.textContent="输入修改稿后显示英文差异";this.sourceEntries=[];return;}
      const a=tokensFor(this.originalRoot,original),b=tokensFor(this.revisedRoot,revised);
      this.links=sentenceLinks(a,b,original.units.length,revised.units.length);this.sourceEntries=renderDifference(a,b,this.sourceDiffRoot);
    }
    scheduleTranslationDiff(){clearTimeout(this.diffTimer);this.diffTimer=setTimeout(()=>{this.buildTranslationDiff();this.onChange();},250);}
    buildTranslationDiff(){
      clearTimeout(this.diffTimer);this.diffTimer=null;
      if(!this.hasRevision){this.translationDiffRoot.textContent="输入修改稿后显示中文译文差异";this.translationEntries=[];return;}
      if([this.original,this.revised].some(track=>track.units.some(unit=>unit.status!=="done"))){this.translationDiffRoot.textContent="两份译文完成后显示中文差异；可切到原文或修改稿查看实时译文。";this.translationEntries=[];return;}
      this.translationEntries=renderDifference(tokensFor(this.originalTranslationRoot,this.original,true),tokensFor(this.revisedTranslationRoot,this.revised,true),this.translationDiffRoot);
    }
    selectedUnits(range,root){
      const selected={old:new Set(),new:new Set()};
      for(const [side,track] of [["old",this.original],["new",this.revised]])if(root===track.sourceRoot||root===track.resultRoot){for(const unit of track.unitsForRange(range,root))selected[side].add(track.units.indexOf(unit));return selected;}
      const entries=root===this.sourceDiffRoot?this.sourceEntries:root===this.translationDiffRoot?this.translationEntries:[],spec=Coordinates.offsetsFromRange(range,root);
      if(!spec)return selected;
      for(const entry of entries)if(overlap(entry.spec,spec))for(const [side,index]of Object.entries(entry.sides))if(index>=0)selected[side].add(index);
      return selected;
    }
    expandUnits(selected){
      const expanded={old:new Set(selected.old),new:new Set(selected.new)};
      for(const side of ["old","new"])for(const index of selected[side]){const other=side==="old"?"new":"old",match=this.links[side].get(index);if(match!==undefined)expanded[other].add(match);}
      return expanded;
    }
    mapping(root,selected){
      for(const [side,track]of [["old",this.original],["new",this.revised]]){
        const units=[...selected[side]].sort((a,b)=>a-b).map(index=>track.units[index]).filter(Boolean);
        if(root===track.sourceRoot)return{exact:units.map(({start,end,range})=>({start,end,range:range.cloneRange()})),probable:[]};
        if(root===track.resultRoot)return{exact:track.resultRanges(units),probable:[]};
      }
      const entries=root===this.sourceDiffRoot?this.sourceEntries:this.translationEntries,ranges=[];
      for(const entry of entries)if(Object.entries(entry.sides).some(([side,index])=>selected[side].has(index)))ranges.push(entry.spec);
      if(!ranges.length)return{exact:[],probable:[]};
      // 差异窗也按整句连续高亮，避免删改词之间出现碎片。
      const range=ranges[0].range.cloneRange(),last=ranges.at(-1).range;range.setEnd(last.endContainer,last.endOffset);
      return{exact:[{start:ranges[0].start,end:ranges.at(-1).end,range}],probable:[]};
    }
    target(root,native,expanded){
      const mapping=this.mapping(root,expanded),old=root===this.originalRoot||root===this.originalTranslationRoot,revised=root===this.revisedRoot||root===this.revisedTranslationRoot;
      // 同版本的中英句子直接对应；跨修订版本的候选句沿用浅黄色提示。
      if((old&&!native.old.size&&native.new.size)||(revised&&!native.new.size&&native.old.size))return{root,mapping:{exact:[],probable:mapping.exact}};
      return{root,mapping};
    }
    targets(range,root){if(this.preparing||this.sourceDirty)return[];const selected=this.selectedUnits(range,root),expanded=this.expandUnits(selected);return Object.values(this.roots()).map(root=>this.target(root,selected,expanded));}
    targetsForSourceRanges(ranges,side="old"){
      if(this.preparing||this.sourceDirty)return Object.values(this.roots()).map(root=>({root,mapping:{exact:[],probable:[]}}));
      const track=side==="old"?this.original:this.revised,selected={old:new Set(),new:new Set()};
      track.units.forEach((unit,index)=>{if(ranges.some(spec=>{
        if(spec.range&&unit.range){
          // SVG 公式可能没有文本字符，使用 DOM 边界判断所属句，不向相邻句猜测。
          try{return unit.range.compareBoundaryPoints(3,spec.range)<0&&unit.range.compareBoundaryPoints(1,spec.range)>0;}catch{return false;}
        }
        return overlap(unit,spec);
      }))selected[side].add(index);});
      const expanded=this.expandUnits(selected);
      return Object.values(this.roots()).map(root=>this.target(root,selected,expanded));
    }
    sourceSelection(range,root){
      if(this.preparing||this.sourceDirty)return{side:"old",range:null};
      const selected=this.selectedUnits(range,root),side=selected.old.size?"old":"new",track=side==="old"?this.original:this.revised,units=[...selected[side]].sort((a,b)=>a-b).map(index=>track.units[index]);
      return{side,range:track.sourceRange(units)};
    }
    scrollPairs(referenceSide="old"){
      const {left,right}=this.roots(),pairs=[],track=referenceSide==="new"?this.revised:this.original;
      const anchor=(root,selected,referenceIndex)=>{
        for(const [side,version]of [["old",this.original],["new",this.revised]])if(root===version.sourceRoot||root===version.resultRoot){const index=side===referenceSide?referenceIndex:Math.min(...selected[side]),unit=version.units[index];if(!unit)return null;const range=root===version.sourceRoot?unit.range.cloneRange():root.ownerDocument.createRange();if(root===version.resultRoot)range.selectNodeContents(unit.element);return{rank:index,range};}
        const entries=root===this.sourceDiffRoot?this.sourceEntries:this.translationEntries;let index=entries.findIndex(entry=>entry.sides[referenceSide]===referenceIndex);
        if(index<0)index=entries.findIndex(entry=>Object.entries(entry.sides).some(([side,index])=>selected[side].has(index)));if(index<0)return null;const range=root.ownerDocument.createRange();range.selectNodeContents(entries[index].element);return{rank:index,range};
      };
      for(let index=0;index<track.units.length;index++){
        const native={old:new Set(),new:new Set()};native[referenceSide].add(index);const selected=this.expandUnits(native),a=anchor(left,selected,index),b=anchor(right,selected,index),last=pairs.at(-1);
        if(a&&b&&(!last||(a.rank>=last.leftRank&&b.rank>=last.rightRank)))pairs.push({left:a.range,right:b.range,leftRank:a.rank,rightRank:b.rank,reference:track.units[index].range.cloneRange(),referenceIndex:index});
      }
      return{left,right,pairs,referenceRoot:track.sourceRoot,referenceSide};
    }
  };
});
