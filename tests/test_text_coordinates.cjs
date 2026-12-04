const test=require('node:test');
const assert=require('node:assert/strict');
const Coordinates=require('../proofreader/static/text-coordinates.js');

function textRoot(parts){
 const nodes=parts.map(nodeValue=>({nodeValue}));
 return{nodes,textContent:parts.join(''),ownerDocument:{createTreeWalker(){let index=0;return{nextNode:()=>nodes[index++]||null};}}};
}
function prefixAt(root,point){const index=root.nodes.indexOf(point.node);return root.nodes.slice(0,index).map(node=>node.nodeValue).join('')+point.node.nodeValue.slice(0,point.offset);}

test('CRLF、单独 CR 和 LF 使用同一个换行，不改动 TeX 转义字符',()=>{
 assert.equal(Coordinates.normalize('a\r\nb\rc\nd'),'a\nb\nc\nd');
 assert.equal(Coordinates.normalize('\r\r\n'),'\n\n');
 const tex=String.raw`Fig.~\ref{fig:framework} and 95\%`;
 assert.equal(Coordinates.normalize(tex),tex);
});

test('规范化字符位置能反向定位到原始 CRLF 之后',()=>{
 const raw='first\r\npose';
 assert.equal(Coordinates.rawOffset(raw,0),0);
 assert.equal(Coordinates.rawOffset(raw,6),7);
 assert.equal(Coordinates.rawOffset(raw,9),10);
 assert.equal(raw.slice(Coordinates.rawOffset(raw,6),Coordinates.rawOffset(raw,10)),'pose');
});

test('CR 和 LF 位于两个文本节点时，反向边界仍在整个换行之后',()=>{
 const root=textRoot(['first\r','','\npose']);
 const point=Coordinates.pointAtOffset(root,6);
 assert.equal(point.node,root.nodes[2]);
 assert.equal(point.offset,1);
 assert.equal(Coordinates.normalize(prefixAt(root,point)),'first\n');
});

test('不同节点切分下的所有字符位置均可正反向对应',()=>{
 const raw='zero\r\none\rtwo\n😀\r\n\\ref{fig:a} 95\\%',canonical='zero\none\ntwo\n😀\n\\ref{fig:a} 95\\%';
 for(let split=0;split<=raw.length;split++){
  const root=textRoot([raw.slice(0,split),'',raw.slice(split)]);
  assert.equal(Coordinates.text(root),canonical);
  for(let offset=0;offset<=canonical.length;offset++){
   const point=Coordinates.pointAtOffset(root,offset);
   assert.ok(point);
   assert.equal(Coordinates.normalize(prefixAt(root,point)),canonical.slice(0,offset),`split=${split}, offset=${offset}`);
  }
 }
});

test('多处 CRLF 不会让后面的选词累计偏移',()=>{
 const raw=Array.from({length:1000},(_,index)=>`line${index}`).join('\r\n')+'\r\npose-conditioned',root=textRoot([raw]),canonical=Coordinates.text(root);
 const start=canonical.indexOf('pose-conditioned'),point=Coordinates.pointAtOffset(root,start);
 assert.equal(raw.slice(point.offset),'pose-conditioned');
 assert.equal(point.offset-start,1000);
});

test('越界位置保持在文本边界，空编辑器无反向定位点',()=>{
 const root=textRoot(['a\r','\nb']);
 assert.equal(prefixAt(root,Coordinates.pointAtOffset(root,-1)),'');
 assert.equal(prefixAt(root,Coordinates.pointAtOffset(root,999)),'a\r\nb');
 assert.equal(Coordinates.pointAtOffset(textRoot([]),0),null);
});
