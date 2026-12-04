const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Coordinates=require('../proofreader/static/text-coordinates.js'),app=fs.readFileSync(require.resolve('../proofreader/static/app.js'),'utf8');
function editor(options={}){
 const calls=[],events=[],listeners=new Set();let mutations=0;
 const document={activeElement:null,queryCommandSupported:()=>options.supported!==false,createTextNode:nodeValue=>({nodeValue})};
 const range={commonAncestorContainer:{},deleteContents(){mutations++;},insertNode(node){mutations++;root.innerHTML=node.nodeValue;},setStartAfter(){},collapse(){}};
 const selection={rangeCount:options.empty?0:1,getRangeAt:()=>range,removeAllRanges(){},addRange(){}};
 const root={innerHTML:'before',contains:()=>!options.outside,getAttribute:()=>options.readonly?'false':'true',focus(){if(!options.noFocus)document.activeElement=root;},addEventListener(type,listener){if(type==='input')listeners.add(listener);},removeEventListener(type,listener){listeners.delete(listener);},normalize(){mutations++;},dispatchEvent(event){events.push(event);if(event.type==='input')for(const listener of listeners)listener(event);return!(event.type==='beforeinput'&&options.cancel);}};
 document.execCommand=(command,ui,value)=>{calls.push({command,value});if(options.throws)throw new Error('不支持原生编辑');if(options.reject)return false;root.innerHTML=value;if(options.nativeInput!==false)root.dispatchEvent({type:'input',inputType:'insertText',data:value});return true;};
 if(options.missing)delete document.execCommand;
 const context=vm.createContext({document,window:{getSelection:()=>selection},TextCoordinates:Coordinates,InputEvent:class{constructor(type,details){this.type=type;Object.assign(this,details);}},escapeHtml:value=>value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')});
 vm.runInContext(app.slice(app.indexOf('function insertEditorPlainText('),app.indexOf('function annotatedEditorHtml(')),context);
 return{root,calls,events,listeners,mutations:()=>mutations,insert:value=>context.insertEditorPlainText(value,root)};
}
test('纯文本插入使用原生编辑，不直接改动 DOM 或重复派发 input',()=>{
 const h=editor();assert.equal(h.insert('pasted'),true);assert.deepEqual(h.calls,[{command:'insertText',value:'pasted'}]);assert.equal(h.mutations(),0);assert.equal(h.events.filter(event=>event.type==='input').length,1);assert.equal(h.listeners.size,0);
});
test('多行插入规范化 CRLF 并安全转义，保留单个字面换行',()=>{
 const h=editor();assert.equal(h.insert('<script>\r\n& tail'),true);assert.deepEqual(h.calls,[{command:'insertHTML',value:'&lt;script&gt;\n&amp; tail'}]);assert.equal(h.mutations(),0);const enter=editor();enter.insert('\n');assert.deepEqual(enter.calls,[{command:'insertHTML',value:'\n'}]);
});
test('原生编辑未派发 input 时只补一次，保证预览和翻译防抖能收到修改',()=>{
 const h=editor({nativeInput:false});assert.equal(h.insert('text'),true);assert.equal(h.events.filter(event=>event.type==='input').length,1);assert.equal(h.events[0].data,'text');assert.equal(h.listeners.size,0);
});
test('原生编辑被拒绝时不使用 DOM 后门写入，也不伪造修改事件',()=>{
 const h=editor({reject:true});assert.equal(h.insert('text'),false);assert.equal(h.root.innerHTML,'before');assert.equal(h.mutations(),0);assert.equal(h.events.length,0);assert.equal(h.listeners.size,0);
});
test('没有原生编辑能力时保留原有后备插入，并只通知一次修改',()=>{
 for(const options of [{missing:true},{supported:false},{throws:true}]){const h=editor(options);assert.equal(h.insert('text\r\nnext'),true);assert.equal(h.root.innerHTML,'text\nnext');assert.equal(h.events.filter(event=>event.type==='input').length,1);assert.equal(h.events[0].type,'beforeinput');assert.equal(h.listeners.size,0);}
});
test('后备插入尊重 beforeinput 取消，不修改内容',()=>{
 const h=editor({supported:false,cancel:true});assert.equal(h.insert('text'),false);assert.equal(h.root.innerHTML,'before');assert.equal(h.mutations(),0);assert.equal(h.events.filter(event=>event.type==='input').length,0);assert.equal(h.listeners.size,0);
});
test('空选区、其他编辑区域、只读或无法聚焦时不误写',()=>{
 for(const options of [{empty:true},{outside:true},{readonly:true},{noFocus:true}]){const h=editor(options);assert.equal(h.insert('text'),false);assert.equal(h.calls.length,0);assert.equal(h.root.innerHTML,'before');assert.equal(h.mutations(),0);}
});
