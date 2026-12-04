(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory();
  else root.TextCoordinates=factory();
})(globalThis,function(){
  "use strict";
  const normalize=value=>String(value??"").replace(/\r\n?/g,"\n");
  const text=root=>normalize(root.textContent||"");

  function rawOffset(value,offset){
    offset=Math.max(0,offset);
    if(!value.includes("\r\n"))return Math.min(value.length,offset);
    let cursor=0,count=0;
    while(cursor<value.length&&count<offset){cursor+=value[cursor]==="\r"&&value[cursor+1]==="\n"?2:1;count++;}
    return cursor;
  }

  function pointAtOffset(root,offset){
    const walker=root.ownerDocument.createTreeWalker(root,4);
    let node,last=null,seen=0,previousCR=false,pending=null;
    offset=Math.max(0,offset);
    while((node=walker.nextNode())){
      last=node;const raw=node.nodeValue||"";if(!raw.length)continue;
      // CR 与 LF 可能落在批注两侧不同的文本节点中，仍只计作一个换行。
      if(pending)return raw[0]==="\n"?{node,offset:1}:pending;
      const skip=previousCR&&raw[0]==="\n"?1:0,value=raw.slice(skip),length=normalize(value).length;
      previousCR=raw.endsWith("\r");
      if(seen+length>=offset){
        const boundary=skip+rawOffset(value,offset-seen),point={node,offset:boundary};
        if(boundary===raw.length&&previousCR){pending=point;continue;}
        return point;
      }
      seen+=length;
    }
    return pending||(last?{node:last,offset:(last.nodeValue||"").length}:null);
  }

  function offsetsFromRange(range,root){
    if(!root.contains(range.commonAncestorContainer))return null;
    const prefix=root.ownerDocument.createRange();prefix.selectNodeContents(root);prefix.setEnd(range.startContainer,range.startOffset);
    const start=normalize(prefix.toString()).length;
    prefix.setEnd(range.endContainer,range.endOffset);
    const throughEnd=normalize(prefix.toString());
    // 起止点都按同一份规范化前缀计数，避免选区恰好切在 CRLF 中间时重复计数。
    return{start,end:throughEnd.length,text:throughEnd.slice(start)};
  }

  return{normalize,text,rawOffset,pointAtOffset,offsetsFromRange};
});
