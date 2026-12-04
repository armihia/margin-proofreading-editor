(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory();
  else root.PaperCitations=factory();
})(globalThis,function(){
  "use strict";
  const commands=["cite","citep","citet","citealp","citealt","citeauthor","citeyear","citeyearpar","Citep","Citet","Citeauthor","Citealp","Citealt","autocite","Autocite","parencite","Parencite","textcite","Textcite","smartcite","footcite","supercite","nocite"];
  const names=[...commands].sort((a,b)=>b.length-a.length).join("|"),pattern=()=>new RegExp("\\\\("+names+")(\\*)?","g");
  function groupEnd(text,start){
    const open=text[start],close=open==="{"?"}":"]";let depth=1;
    for(let index=start+1;index<text.length;index++){if(text[index]==="\\"){index++;continue;}if(text[index]===open)depth++;else if(text[index]===close&&!--depth)return index+1;}
    return -1;
  }
  function prefix(text,match){
    let cursor=match.index+match[0].length,notes="";
    for(let count=0;count<2;count++){let next=cursor;while(/\s/u.test(text[next]||"")&&next<text.length)next++;if(text[next]!=="[")break;const end=groupEnd(text,next);if(end<0)break;notes+=text.slice(next,end);cursor=end;}
    while(/\s/u.test(text[cursor]||"")&&cursor<text.length)cursor++;
    return{cursor,command:match[1],lead:`\\${match[1]}${match[2]||""}${notes}`};
  }
  function keysOf(value){
    const lines=value.split(/\r?\n/).map(line=>{for(let index=0;index<line.length;index++)if(line[index]==="%"){
      let slashes=0;for(let before=index-1;before>=0&&line[before]==="\\";before--)slashes++;if(slashes%2===0)return line.slice(0,index);
    }return line;});return lines.join("\n").split(",").map(key=>key.trim()).filter(Boolean);
  }
  function excluded(text){
    const ranges=[],add=regex=>{for(const match of text.matchAll(regex))ranges.push({start:match.index,end:match.index+match[0].length});};
    add(/(?<!\\)\$\$[\s\S]*?\$\$|(?<![\\$])\$[^\n$]+\$(?!\$)|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\\begin\{(verbatim\*?|lstlisting|minted|comment)\}[\s\S]*?\\end\{\1\}|`[^`\n]*`|\\texttt\{[^{}]*\}/g);
    for(const match of text.matchAll(/\\texttt\s*\{/g)){const start=match.index+match[0].length-1,end=groupEnd(text,start);if(end>start)ranges.push({start:match.index,end});}
    add(/\\begin\{(equation\*?|align\*?|alignat\*?|gather\*?|multline\*?|flalign\*?|math|displaymath)\}[\s\S]*?\\end\{\1\}/g);
    add(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*(?:\n|$)/gm);
    for(let index=0;index<text.length;index++)if(text[index]==="%"){
      let slashes=0;for(let before=index-1;before>=0&&text[before]==="\\";before--)slashes++;
      if(slashes%2===0){let end=text.indexOf("\n",index);if(end<0)end=text.length;ranges.push({start:index,end});index=end;}
    }
    return ranges;
  }
  function extract(text){
    const result=[],blocked=excluded(text),regex=pattern();let match;
    while((match=regex.exec(text))){
      if(blocked.some(range=>range.start<=match.index&&range.end>match.index))continue;
      const info=prefix(text,match);if(text[info.cursor]!=="{")continue;const end=groupEnd(text,info.cursor);if(end<0)continue;
      const keys=keysOf(text.slice(info.cursor+1,end-1));
      if(info.command!=="nocite"&&keys.length)result.push({...info,start:match.index,end,keys,raw:text.slice(match.index,end)});regex.lastIndex=end;
    }
    return result;
  }
  function numbering(...sources){
    const numbers=new Map();for(const source of sources)for(const citation of extract(String(source||"")))for(const key of citation.keys)if(!numbers.has(key))numbers.set(key,numbers.size+1);return numbers;
  }
  function recoverGroups(text,references){
    const known=new Set(references.flatMap(item=>item.keys)),blocked=[...excluded(text),...extract(text)],argumentsOfMacros=[];
    // 宏参数不是独立引用，例如 \textbf{某词}、\label{标签} 和可选参数均不改写。
    const macros=/\\[A-Za-z@_:]+\*?/g;let macro;
    while((macro=macros.exec(text))){
      let cursor=macros.lastIndex;
      while(cursor<text.length){let start=cursor;while(/\s/u.test(text[start]||"")&&start<text.length)start++;if(text[start]!=="{"&&text[start]!=="[")break;const end=groupEnd(text,start);if(end<0)break;argumentsOfMacros.push({start,end});cursor=end;}
      macros.lastIndex=cursor;
    }
    const edits=[],protectedRanges=[...blocked,...argumentsOfMacros];
    for(const match of text.matchAll(/\{[^{}]+\}|\[[^\[\]\n]+\]/g)){
      const start=match.index,end=start+match[0].length;if(protectedRanges.some(range=>range.start<end&&range.end>start))continue;
      const content=match[0].slice(1,-1);let keys=keysOf(content);if(keys.some(key=>!known.has(key)))keys=keysOf(content.replace(/[，、]/g,","));
      if(!keys.length||keys.some(key=>!known.has(key))||keys.every(key=>/^\d+$/.test(key)))continue;
      const original=references.find(item=>item.keys.length===keys.length&&item.keys.every((key,index)=>key===keys[index]))||references.find(item=>item.keys.includes(keys[0]));
      edits.push({start,end,text:`\\${original.command}{${keys.join(",")}}`});
    }
    for(let index=edits.length-1;index>=0;index--){const edit=edits[index];text=text.slice(0,edit.start)+edit.text+text.slice(edit.end);}return text;
  }
  function repair(text,reference){
    text=String(text??"");const references=Array.isArray(reference)?reference:extract(String(reference||"")),keys=[...new Set(references.flatMap(item=>item.keys))].sort((a,b)=>b.length-a.length);
    if(!keys.length)return text;
    const valid=extract(text),blocked=excluded(text),edits=[],regex=pattern();let match;
    function keyAt(cursor){return keys.find(key=>text.startsWith(key,cursor)&&!/[A-Za-z0-9_:/-]/.test(text[cursor+key.length]||"")&&!/^\.[A-Za-z0-9_]/.test(text.slice(cursor+key.length)));}
    while((match=regex.exec(text))){
      if(match[1]==="nocite"||valid.some(item=>item.start<=match.index&&item.end>match.index)||blocked.some(item=>item.start<=match.index&&item.end>match.index))continue;
      const info=prefix(text,match);let cursor=info.cursor;if(text[cursor]==="{"){cursor++;while(/\s/u.test(text[cursor]||"")&&cursor<text.length)cursor++;}
      const found=[];let end=cursor;
      while(cursor<text.length){
        const key=keyAt(cursor);if(!key)break;found.push(key);end=cursor+key.length;
        let next=end;while(/\s/u.test(text[next]||"")&&next<text.length)next++;
        if(text[next]!==","&&text[next]!=="，")break;next++;while(/\s/u.test(text[next]||"")&&next<text.length)next++;if(!keyAt(next))break;cursor=next;
      }
      if(!found.length)continue;let close=end;while(/\s/u.test(text[close]||"")&&close<text.length)close++;if(text[close]==="}")end=close+1;
      edits.push({start:match.index,end,text:`${info.lead}{${found.join(",")}}`});regex.lastIndex=end;
    }
    for(let index=edits.length-1;index>=0;index--){const edit=edits[index];text=text.slice(0,edit.start)+edit.text+text.slice(edit.end);}return recoverGroups(text,references);
  }
  return{commands,isCommand:name=>commands.includes(name),keysOf,extract,numbering,repair};
});
