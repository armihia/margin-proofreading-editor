const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../proofreader/static/app.js'),'utf8');
function scheduler(){
  let source='Latest source.',revised='',active=true,id=0;const timers=new Map(),starts=[],renders=[],diffs=[],nodes=new Map();
  const context=vm.createContext({
    state:{parallelTimer:null,renderTimer:null,temporary:true},
    parallelReview:{generation:0,preparing:false,paused:false,original:{running:false},revised:{running:false},invalidate(){this.generation++;this.preparing=true;},reset(){this.generation++;this.preparing=false;},async start(...args){starts.push(args);this.preparing=false;},refreshSourceDiff(...args){diffs.push(args);}},
    setTimeout(callback,delay){const timer=++id;timers.set(timer,{callback,delay});return timer;},clearTimeout(timer){timers.delete(timer);},
    translationComparisonActive:()=>active,hasDocument:()=>true,editorText:()=>source,compareText:()=>revised,
    translationPayload:()=>({provider:'google_free',settings:{}}),translationSettingsValid:()=>true,
    glossaryManager:{presets:{},activeName:''},documentType:()=> 'txt',detectSourceType:()=> 'txt',
    $(selector){if(!nodes.has(selector))nodes.set(selector,{});return nodes.get(selector);},
    renderTex:value=>value,renderMarkdown:value=>value,renderPlain:value=>value,
    PaperRenderer:{typesetMath:async()=>{}},window:{MathJax:{}},
    async renderPreview(options){renders.push({options,source});}
  });
  vm.runInContext(app.slice(app.indexOf('const parallelInputActivity='),app.indexOf('function revisedSelectionFromPreviewRange(')),context);
  return{context,timers,starts,renders,diffs,activity:vm.runInContext('parallelInputActivity',context),setSource(value){source=value;},setRevised(value){revised=value;},setActive(value){active=value;},async fire(){const [key,item]=[...timers].at(-1);timers.delete(key);await item.callback();}};
}

test('本地英文差异独立刷新，不等待或触发 2.5 秒翻译任务',async()=>{
  const h=scheduler();h.setRevised('Revised source.');h.context.scheduleParallelTranslation();await h.context.renderParallelSourceDiff('Latest source.');assert.equal(h.diffs.length,1);assert.deepEqual(h.diffs[0],['txt','txt']);assert.equal(h.starts.length,0);assert.equal(h.timers.size,1);assert.equal([...h.timers.values()][0].delay,2500);
});

test('光标活动重置翻译倒计时，不取消同一份内容的本地差异',async()=>{
  const h=scheduler();let release;h.context.PaperRenderer.typesetMath=()=>new Promise(resolve=>release=resolve);h.context.scheduleParallelTranslation();const local=h.context.renderParallelSourceDiff('Latest source.');h.context.deferParallelTranslationForActivity();release();await local;assert.equal(h.diffs.length,1);assert.equal(h.starts.length,0);assert.equal(h.timers.size,1);
});

test('本地差异渲染期间又修改内容、换文档或离开页面，不发布旧结果',async()=>{
  for(const change of [h=>h.setSource('New source.'),h=>h.setRevised('New revision.'),h=>h.context.state.documentEpoch=1,h=>h.setActive(false)]){
    const h=scheduler();let release;h.context.PaperRenderer.typesetMath=()=>new Promise(resolve=>release=resolve);const local=h.context.renderParallelSourceDiff('Latest source.');change(h);release();await local;assert.equal(h.diffs.length,0);
  }
});

test('修改稿输入和程序化改写在对照模式下安排本地预览，而不是只安排网络翻译',()=>{
  let previews=0;const context=vm.createContext({state:{},clearTimeout(){},cancelComparison(){},$:()=>({classList:{contains:()=>false}}),translationComparisonActive:()=>true,schedulePreview(){previews++;}});
  vm.runInContext(app.slice(app.indexOf('function scheduleParagraphComparison('),app.indexOf('function setView(')),context);context.scheduleParagraphComparison();assert.equal(previews,1);
});

test('未改字的输入框操作也会重置待翻译任务的 2.5 秒倒计时',async()=>{
  const h=scheduler();h.context.scheduleParallelTranslation();const previous=[...h.timers.keys()][0];h.context.deferParallelTranslationForActivity();assert.equal(h.timers.size,1);assert.notEqual([...h.timers.keys()][0],previous);assert.equal([...h.timers.values()][0].delay,2500);assert.equal(h.starts.length,0);await h.fire();assert.equal(h.starts.length,1);
});
test('按住键、输入法组字和鼠标拖选期间不自动翻译，操作结束后重新等待',async()=>{
  for(const hold of [h=>h.activity.keys.add('ArrowRight'),h=>h.activity.composing.add('source'),h=>h.activity.mouseDown='source']){
    const h=scheduler();h.context.scheduleParallelTranslation();hold(h);await h.fire();assert.equal(h.starts.length,0);assert.equal(h.timers.size,0);h.context.clearParallelInputActivity();h.context.deferParallelTranslationForActivity();assert.equal([...h.timers.values()][0].delay,2500);await h.fire();assert.equal(h.starts.length,1);
  }
});
test('上侧键的立即翻译可以跳过键盘或输入法活动等待',async()=>{
  const h=scheduler();h.activity.keys.add('ShiftLeft');h.activity.composing.add('source');h.activity.mouseDown='source';h.context.scheduleParallelTranslation({immediate:true});assert.equal([...h.timers.values()][0].delay,0);await h.fire();assert.equal(h.starts.length,1);
});
test('没有待翻译任务、离开对照页或手动暂停后，纯光标操作不启动翻译',()=>{
  const h=scheduler();h.context.deferParallelTranslationForActivity();assert.equal(h.timers.size,0);h.context.parallelReview.preparing=true;h.setActive(false);h.context.deferParallelTranslationForActivity();assert.equal(h.timers.size,0);h.setActive(true);h.context.parallelReview.paused=true;h.context.deferParallelTranslationForActivity();assert.equal(h.timers.size,0);
});
test('原文渲染准备期间移动光标也会取消旧任务，而不是继续发出请求',async()=>{
  const h=scheduler();let release,entered=false;h.context.renderPreview=async()=>{entered=true;await new Promise(resolve=>release=resolve);};h.context.scheduleParallelTranslation({immediate:true});const pending=h.fire();await Promise.resolve();assert.equal(entered,true);h.context.deferParallelTranslationForActivity();release();await pending;assert.equal(h.starts.length,0);assert.equal([...h.timers.values()][0].delay,2500);
});
test('连续编辑重置 2.5 秒防抖，只保留最后一次待翻译任务',async()=>{
  const h=scheduler();for(const text of ['First edit.','Second edit.','Final edit.']){h.setSource(text);h.context.scheduleParallelTranslation();assert.equal(h.timers.size,1);assert.equal([...h.timers.values()][0].delay,2500);}assert.equal(h.starts.length,0);await h.fire();assert.equal(h.starts.length,1);assert.equal(h.context.state.parallelTimer,null);
});
test('手动翻译取消延迟任务与待执行预览，先渲染最新原文再立即开始',async()=>{
  const h=scheduler();h.context.scheduleParallelTranslation();h.context.state.renderTimer=h.context.setTimeout(()=>{throw new Error('旧预览不应执行');},180);h.setSource('Manually translated latest source.');h.setRevised('Latest revised text.');h.context.scheduleParallelTranslation({immediate:true});assert.equal([...h.timers.values()].filter(item=>item.delay===0).length,1);await h.fire();assert.equal(h.timers.size,0);assert.equal(h.renders.length,1);assert.equal(h.renders[0].source,'Manually translated latest source.');assert.equal(h.renders[0].options.scheduleTranslation,false);assert.equal(h.starts.length,1);assert.ok(h.starts[0][1]);assert.equal(h.starts[0][2].force,false);
});
test('手动重新翻译可明确跳过缓存，普通快捷键不强制重译未修改句子',async()=>{
  const h=scheduler();h.context.scheduleParallelTranslation({force:true,immediate:true});await h.fire();assert.equal(h.starts[0][2].force,true);
});
test('准备期间又输入新内容时，旧手动翻译不得继续发送请求',async()=>{
  const h=scheduler();let release,entered=false;h.context.renderPreview=async()=>{entered=true;await new Promise(resolve=>release=resolve);};h.context.scheduleParallelTranslation({immediate:true});const pending=h.fire();await Promise.resolve();assert.equal(entered,true);h.setSource('New typing.');h.context.scheduleParallelTranslation();release();await pending;assert.equal(h.starts.length,0);assert.equal(h.timers.size,1);assert.equal([...h.timers.values()][0].delay,2500);
});
test('离开翻译对照或清空输入后不发出延迟翻译',async()=>{
  const h=scheduler();h.context.scheduleParallelTranslation();h.setActive(false);await h.fire();assert.equal(h.starts.length,0);h.setActive(true);h.setSource('');h.context.scheduleParallelTranslation();await h.fire();assert.equal(h.starts.length,0);
});
test('对照页无选区时上侧键路径立即更新对照，而非另发全文侧栏翻译',async()=>{
  const schedules=[],context=vm.createContext({Event:class{},state:{translating:false},liveTranslatableSelection:()=>'',translationComparisonActive:()=>true,scheduleParallelTranslation:options=>schedules.push(options)});
  vm.runInContext(app.slice(app.indexOf('async function translateSelection('),app.indexOf('function captureSelection(')),context);await context.translateSelection({fullTextWhenEmpty:true,autoReveal:true});assert.equal(schedules.length,1);assert.equal(schedules[0].immediate,true);
});
