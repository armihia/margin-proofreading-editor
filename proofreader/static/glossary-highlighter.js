(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory(require("./text-coordinates.js"));
  else root.GlossaryHighlighter=factory(root.TextCoordinates);
})(globalThis,function(Coordinates){
  "use strict";
  const name="glossary-term";
  const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const blocks=new Set(["P","DIV","H1","H2","H3","H4","H5","H6","LI","TD","TH","TR","FIGURE","FIGCAPTION","BLOCKQUOTE"]);
  function compile(entries){
    const patterns=[],seen=new Set();
    for(const entry of entries||[])for(const field of ["source","target"]){
      const value=String(entry[field]||"").trim();if(!value)continue;
      const sensitive=field==="target"||Boolean(entry.caseSensitive),key=JSON.stringify([sensitive,sensitive?value:value.toLowerCase()]);if(seen.has(key))continue;seen.add(key);
      let pattern=value.split(/\s+/u).map(escape).join("(?:[^\\S\\r\\n]+|[^\\S\\r\\n]*(?:\\r\\n?|\\n)[^\\S\\r\\n]*)");
      if(/^[A-Za-z0-9_]/.test(value))pattern="(?<![A-Za-z0-9_])"+pattern;
      if(/[A-Za-z0-9_]$/.test(value))pattern+="(?![A-Za-z0-9_])";
      patterns.push({value,sensitive,regex:new RegExp(pattern,sensitive?"gu":"giu")});
    }
    return patterns;
  }
  function matches(text,patterns,blocked=[]){
    const candidates=[];
    for(const item of patterns){item.regex.lastIndex=0;let match;while((match=item.regex.exec(text))){const start=match.index,end=start+match[0].length;if(!blocked.some(range=>range.start<end&&range.end>start))candidates.push({start,end,sensitive:item.sensitive});}}
    candidates.sort((a,b)=>a.start-b.start||b.end-a.end||Number(b.sensitive)-Number(a.sensitive));
    const result=[];let end=0;for(const item of candidates)if(item.start>=end){result.push({start:item.start,end:item.end});end=item.end;}return result;
  }
  function protectedRanges(text,format){
    const ranges=[];if(format!=="tex"&&format!=="md")return ranges;
    const add=regex=>{for(const match of text.matchAll(regex))ranges.push({start:match.index,end:match.index+match[0].length});};
    // 复用翻译保护的类别：这里仅确定显示范围，不改变文本或请求内容。
    add(/(?<!\\)\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<![\\$])\$[^\n$]+\$(?!\$)/g);
    add(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*(?:\n|$)|(`+)[^\n]*?\2/gm);
    if(format==="md"){
      add(/<!--[\s\S]*?(?:-->|$)|^[ \t]*\[(?:\/\/|comment)\]:[^\n]*/gmi);
    }else{
      add(/\\begin\{(equation\*?|align\*?|alignat\*?|gather\*?|multline\*?|flalign\*?|math|displaymath|verbatim\*?|lstlisting|minted|comment)\}[\s\S]*?\\end\{\1\}/g);
      add(/\\(?:[A-Za-z]*cite[A-Za-z]*|[A-Za-z]*ref|label|url|path|includegraphics|input|include|bibliography|bibliographystyle|documentclass|usepackage)\*?(?:\[[^\]]*\])?\{[^{}]*\}|\\verb\*?([^\w\s])[\s\S]*?\1|\\texttt\{[^{}]*\}|\\[A-Za-z@]+\*?/g);
      for(let index=0;index<text.length;index++)if(text[index]==="%"){
        let slashes=0;for(let before=index-1;before>=0&&text[before]==="\\";before--)slashes++;
        if(slashes%2===0){let end=text.indexOf("\n",index);if(end<0)end=text.length;ranges.push({start:index,end});index=end;}
      }
    }
    return ranges;
  }
  function collect(root,raw){
    const chunks=[];let text="",previousCR=false;
    const separate=value=>{if(text&&!text.endsWith(value)){text+=value;previousCR=false;}};
    function visit(node){
      if(node.nodeType===3){
        const value=node.nodeValue||"",skip=previousCR&&value.startsWith("\n")?1:0,normalized=Coordinates.normalize(value.slice(skip));if(!value)return;
        if(normalized)chunks.push({node,start:text.length,end:text.length+normalized.length,skip});text+=normalized;previousCR=value.endsWith("\r");return;
      }
      if(node.nodeType!==1)return;
      if(node.matches("[hidden],.tex-hidden,.tex-label"))return;
      if(node.matches(".diff-arrow")){separate("\u0000");return;}
      if(!raw&&node.matches("mjx-container,.math-token,.math-block,code,pre,.figure-placeholder,[data-source-generated],.tex-reference,.tex-citation,.tex-footnote")){separate("\u0000");return;}
      if(node.tagName==="BR"){text+="\n";previousCR=false;return;}
      const block=blocks.has(node.tagName)&&node!==root;if(block)separate(raw?"\n":"\n\n");
      for(const child of node.childNodes)visit(child);
      if(block)separate(raw?"\n":"\n\n");
    }
    visit(root);return{text,chunks};
  }
  function point(chunks,offset,isEnd){
    let low=0,high=chunks.length;
    while(low<high){const middle=(low+high)>>>1;if(isEnd?chunks[middle].end<offset:chunks[middle].end<=offset)low=middle+1;else high=middle;}
    const chunk=chunks[low];if(!chunk||offset<chunk.start||offset>chunk.end)return null;
    return{node:chunk.node,offset:chunk.skip+Coordinates.rawOffset((chunk.node.nodeValue||"").slice(chunk.skip),offset-chunk.start)};
  }
  function rangesFor(root,patterns,format=null){
    if(root.classList.contains("placeholder"))return[];
    const {text,chunks}=collect(root,Boolean(format)),blocked=protectedRanges(text,format),result=[];
    for(const match of matches(text,patterns,blocked)){
      const start=point(chunks,match.start,false),end=point(chunks,match.end,true);if(!start||!end)continue;
      const range=root.ownerDocument.createRange();range.setStart(start.node,start.offset);range.setEnd(end.node,end.offset);result.push(range);
    }
    return result;
  }
  class GlossaryHighlighter{
    constructor(descriptors){
      this.descriptors=descriptors;this.window=descriptors[0].root.ownerDocument.defaultView;this.patterns=[];this.timer=null;
      this.observer=new this.window.MutationObserver(()=>this.schedule());
      for(const {root}of descriptors)this.observer.observe(root,{childList:true,characterData:true,subtree:true});
    }
    setEntries(entries){this.patterns=compile(entries);this.refresh();}
    schedule(){if(!this.timer)this.timer=this.window.setTimeout(()=>this.refresh(),80);}
    refresh(){
      this.window.clearTimeout(this.timer);this.timer=null;const registry=this.window.CSS?.highlights,Highlight=this.window.Highlight;if(!registry||!Highlight)return;
      registry.delete(name);if(!this.patterns.length)return;
      const highlight=new Highlight();highlight.priority=-1;
      for(const descriptor of this.descriptors)for(const range of rangesFor(descriptor.root,this.patterns,descriptor.format?.()||null))highlight.add(range);
      if(highlight.size)registry.set(name,highlight);
    }
    disconnect(){this.observer.disconnect();this.window.clearTimeout(this.timer);this.window.CSS?.highlights?.delete(name);}
  }
  GlossaryHighlighter.compile=compile;GlossaryHighlighter.matches=matches;GlossaryHighlighter.protectedRanges=protectedRanges;GlossaryHighlighter.rangesFor=rangesFor;
  return GlossaryHighlighter;
});
