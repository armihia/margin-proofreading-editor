const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../proofreader/static/app.js'),'utf8'),ParallelTranslation=require('../proofreader/static/parallel-translation.js');
const limited=(seconds,code='translation_rate_limited',reason='upstream')=>Object.assign(new Error('限流'),{code,retryAfter:seconds,retryReason:reason});
function harness(responses){
 let now=0,sequence=0;const timers=new Map(),calls=[],messages=[],renders=[],streams=[];
 const context=vm.createContext({performance:{now:()=>now},DOMException,AbortController,
  setTimeout(callback,delay){const id=++sequence;timers.set(id,{callback,at:now+delay});return id;},clearTimeout:id=>timers.delete(id),
  api:async(url,options)=>{calls.push({url,options,at:now});const value=responses.shift();if(value instanceof Error)throw value;return value;},
  translationView:{setText:async value=>renders.push(value)},HighlightMarkup:require('../proofreader/static/highlight-markup.js'),
  streamLLMTranslation:async payload=>streams.push(payload)
 });
 vm.runInContext(app.slice(app.indexOf('function waitForFreeTranslation('),app.indexOf('const parallelReview=')),context);
 async function settle(promise){let done=false,value,failure;promise.then(result=>{done=true;value=result;},error=>{done=true;failure=error;});
  for(let index=0;index<1000&&!done;index++){await Promise.resolve();await Promise.resolve();if(timers.size){const [id,item]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];timers.delete(id);now=item.at;item.callback();}}
  assert.equal(done,true,'等待任务没有结束');if(failure)throw failure;return value;
 }
 return{context,timers,calls,messages,renders,streams,settle,start:(signal)=>context.requestFreeTranslation({text:'Source',provider:'google_free'},{signal,onWait:value=>messages.push(value)})};
}
test('本机排队倒计时后重试，排队不消耗上游 429 重试次数',async()=>{
 const h=harness([limited(2,'translation_wait','interval'),limited(1,'translation_wait','queue'),{translation:'译文'}]);const result=await h.settle(h.start());assert.equal(result.translation,'译文');assert.deepEqual(h.calls.map(call=>call.at),[0,2000,3000]);assert.ok(h.messages.some(message=>message?.includes('2 秒后继续')));assert.equal(h.messages.at(-1),null);assert.equal(h.timers.size,0);
});
test('上游 429 按给定冷却等待，并显示限流倒计时',async()=>{
 const h=harness([limited(30),{translation:'恢复'}]);await h.settle(h.start());assert.deepEqual(h.calls.map(call=>call.at),[0,30000]);assert.ok(h.messages[0].includes('30 秒后重试'));assert.ok(h.messages.some(message=>message?.includes('1 秒后重试')));assert.equal(h.messages.at(-1),null);
});
test('其他页面触发的全局冷却也显示限流提示',async()=>{
 const h=harness([limited(3,'translation_wait','cooldown'),{translation:'恢复'}]);await h.settle(h.start());assert.ok(h.messages[0].includes('暂时限流'));assert.equal(h.calls[1].at,3000);
});
test('持续上游限流最多自动重试两次，不无限请求',async()=>{
 const h=harness([limited(30),limited(60),limited(120),{translation:'不应请求'}]);await assert.rejects(h.settle(h.start()),/停止自动重试/);assert.equal(h.calls.length,3);assert.deepEqual(h.calls.map(call=>call.at),[0,30000,90000]);assert.equal(h.timers.size,0);
});
test('长 Retry-After 不提前请求，只提示稍后继续',async()=>{
 const h=harness([limited(600),{translation:'不应请求'}]);await assert.rejects(h.settle(h.start()),/等待 600 秒/);assert.equal(h.calls.length,1);assert.equal(h.timers.size,0);
});
test('频繁排队也有总等待上限，不会永久卡住',async()=>{
 const h=harness(Array.from({length:4},()=>limited(90,'translation_wait','queue')));await assert.rejects(h.settle(h.start()),/暂停自动重试/);assert.equal(h.calls.length,3);assert.equal(h.calls.at(-1).at,180000);
});
test('暂停或编辑取消倒计时，不再发送旧内容',async()=>{
 const h=harness([limited(30),{translation:'旧内容'}]),controller=new AbortController(),pending=h.start(controller.signal);for(let tick=0;tick<20&&!h.timers.size;tick++)await Promise.resolve();assert.equal(h.timers.size,1);controller.abort();await assert.rejects(pending,error=>error.name==='AbortError');assert.equal(h.calls.length,1);assert.equal(h.timers.size,0);assert.equal(h.messages.at(-1),null);
});
test('已经取消的任务不请求；其他错误和坏的等待数据不自动重试',async()=>{
 const aborted=harness([{translation:'不应请求'}]),controller=new AbortController();controller.abort();await assert.rejects(aborted.start(controller.signal),error=>error.name==='AbortError');assert.equal(aborted.calls.length,0);
 for(const error of [new Error('连接失败'),limited(0),limited(NaN),limited(-1)]){const h=harness([error,{translation:'不应请求'}]);await assert.rejects(h.settle(h.start()));assert.equal(h.calls.length,1);assert.equal(h.timers.size,0);}
});
test('仅免密接口走等待逻辑；普通接口仍直连，LLM 和 Ollama 保留流式路径',async()=>{
 const h=harness([limited(1,'translation_wait','interval'),{translation:'免密译文'},{translation:'其他译文'}]);
 await h.settle(h.context.requestRenderedTranslation({provider:'google_free',text:String.raw`The\highlight{ir} model.`}));assert.equal(JSON.parse(h.calls[0].options.body).text,'Their model.');assert.equal(h.renders[0],'免密译文');
 await h.settle(h.context.requestRenderedTranslation({provider:'baidu',text:'Text'}));assert.equal(h.renders[1],'其他译文');
 await h.context.requestRenderedTranslation({provider:'llm',text:'Text'});await h.context.requestRenderedTranslation({provider:'ollama',text:'Text'});assert.deepEqual(h.streams.map(item=>item.provider),['llm','ollama']);assert.equal(h.calls.length,3);
});
test('HTTP 等待元数据传给翻译重试器，不丢失上游保护信息',async()=>{
 const context=vm.createContext({fetch:async()=>({ok:false,status:429,json:async()=>({error:'排队',code:'translation_wait',retry_after:2,reason:'interval'})})});
 vm.runInContext(app.slice(app.indexOf('async function api('),app.indexOf('function toast(')),context);await assert.rejects(context.api('/api/translate'),error=>error.status===429&&error.retryAfter===2&&error.retryReason==='interval'&&error.code==='translation_wait');
});
test('句子队列在等待期间可暂停，清掉提示且不启动下一句',async()=>{
 let entered,active;const started=new Promise(resolve=>entered=resolve),calls=[];
 const q=new ParallelTranslation({sourceRoot:{},resultRoot:{},renderers:{},request:async(payload,{signal,onWait})=>{calls.push(payload.text);onWait('免密翻译暂时限流，30 秒后重试…');entered();await new Promise((resolve,reject)=>{active=resolve;signal.addEventListener('abort',()=>reject(new DOMException('已取消','AbortError')),{once:true});});}});
 q.options={payload:{provider:'google_free',settings:{}},format:'txt'};q.units=['One.','Two.'].map(text=>({text,status:'pending',element:{classList:{add(){},remove(){}}},view:{setText:async()=>{}}}));
 const pending=q.resume();await started;assert.ok(q.waiting.includes('30 秒'));q.pause();await pending;active();assert.equal(q.waiting,null);assert.equal(q.running,false);assert.equal(q.failure,null);assert.deepEqual(calls,['One.']);
});
