const test=require('node:test');
const assert=require('node:assert/strict');
const ParallelTranslation=require('../proofreader/static/parallel-translation.js');

test('句子缓存只记录命中的原词规则，不把其他术语或译法当作原词',()=>{
  const entries=[{source:'agent',target:'智能体'},{source:'other',target:'Elsewhere'},{source:'unused',target:'无关'}];
  assert.deepEqual(ParallelTranslation.glossaryRules('The agent works. Elsewhere is unchanged.',entries),[{source:'agent',target:'智能体',note:'',caseSensitive:false}]);
  assert.deepEqual(ParallelTranslation.glossaryRules('An agentic model works.',entries),[]);
});
test('只改未命中条目或条目顺序时，句子的术语规则不变',()=>{
  const entries=[{source:'agent',target:'智能体'},{source:'memory',target:'记忆'},{source:'unused',target:'旧译法'}],text='An agent uses memory.';
  assert.deepEqual(ParallelTranslation.glossaryRules(text,entries),ParallelTranslation.glossaryRules(text,[{...entries[2],target:'新译法'},entries[1],entries[0]]));
});
test('长短语覆盖其中的短词时，只修改被覆盖的短词不影响本句规则',()=>{
  const entries=[{source:'memory retrieval',target:'记忆检索'},{source:'memory',target:'记忆'}];
  assert.deepEqual(ParallelTranslation.glossaryRules('Memory retrieval works.',entries),[{source:'memory retrieval',target:'记忆检索',note:'',caseSensitive:false}]);
  assert.deepEqual(ParallelTranslation.glossaryRules('Memory retrieval works.',entries),ParallelTranslation.glossaryRules('Memory retrieval works.',[entries[0],{...entries[1],target:'存储'}]));
  assert.notDeepEqual(ParallelTranslation.glossaryRules('Memory retrieval uses memory.',entries),ParallelTranslation.glossaryRules('Memory retrieval uses memory.',[entries[0],{...entries[1],target:'存储'}]));
});
test('命中术语的译法或说明改变时，只改变相应句子的规则',()=>{
  const entry={source:'memory',target:'记忆',note:'原说明'};
  assert.notDeepEqual(ParallelTranslation.glossaryRules('Memory works.',[entry]),ParallelTranslation.glossaryRules('Memory works.',[{...entry,target:'存储',note:'新说明'}]));
  assert.deepEqual(ParallelTranslation.glossaryRules('Other text.',[entry]),ParallelTranslation.glossaryRules('Other text.',[{...entry,target:'存储'}]));
});
test('新增、删除和修改原词都同时考虑原来与现在命中的句子',()=>{
  const old={source:'alpha',target:'甲'},next={source:'beta',target:'乙'};
  assert.notDeepEqual(ParallelTranslation.glossaryRules('Alpha works.',[old]),ParallelTranslation.glossaryRules('Alpha works.',[next]));
  assert.notDeepEqual(ParallelTranslation.glossaryRules('Beta works.',[old]),ParallelTranslation.glossaryRules('Beta works.',[next]));
  assert.deepEqual(ParallelTranslation.glossaryRules('Unchanged works.',[old]),ParallelTranslation.glossaryRules('Unchanged works.',[next]));
  assert.deepEqual(ParallelTranslation.glossaryRules('Alpha works.',[]),[]);
});
test('大小写、短语换行和中文匹配沿用已有术语高亮规则',()=>{
  const entries=[{source:'US',target:'美国',caseSensitive:true},{source:'working memory',target:'工作记忆'},{source:'记忆',target:'存储'}];
  assert.equal(ParallelTranslation.glossaryRules('us only.',entries).length,0);
  assert.equal(ParallelTranslation.glossaryRules('US and working\nmemory 管理记忆。',entries).length,3);
  assert.equal(ParallelTranslation.glossaryRules('us only.',[{...entries[0],caseSensitive:false}]).length,1);
});
test('公式和代码的隔离标记不允许术语跨越不可翻译片段拼接匹配',()=>{
  const entries=[{source:'working memory',target:'工作记忆'},{source:'memory',target:'记忆'}];
  assert.deepEqual(ParallelTranslation.glossaryRules('working\u0000memory.',entries),[{source:'memory',target:'记忆',note:'',caseSensitive:false}]);
  assert.deepEqual(ParallelTranslation.glossaryRules('Only prose\u0000here.',[{source:'mathword',target:'公式词'}]),[]);
});

function queue(request,texts=['First.','Second.']){
  const statuses=[],instance=new ParallelTranslation({sourceRoot:{},resultRoot:{},renderers:{},request,onStatus:value=>statuses.push(value)});
  instance.options={payload:{provider:'llm',settings:{model:'example'},glossaryPreset:'论文术语'},format:'tex'};
  instance.units=texts.map(text=>({text,status:'pending',element:{classList:{add(){},remove(){}}},view:{raw:'',async setText(value){this.raw=value;}}}));
  return{instance,statuses};
}

test('英中句子按显示次序分段，公式与代码内的句号不造成错配',()=>{
  const text='At $p<.001$, it works. Next sentence! 中文第一句。中文第二句。',start=text.indexOf('$'),end=text.indexOf('$',start+1)+1;
  const ranges=ParallelTranslation.sentenceParts(text,[{start,end}]);
  assert.deepEqual(ranges.map(({start,end})=>text.slice(start,end)),['At $p<.001$, it works.','Next sentence!','中文第一句。','中文第二句。']);
});

test('常见学术缩写不拆句，段落和标题仍单独成句',()=>{
  const text='Heading\n\nSee Fig. 1 and Eq. 2, e.g. this case. Next one.';
  assert.deepEqual(ParallelTranslation.sentenceParts(text).map(({start,end})=>text.slice(start,end)),['Heading','See Fig. 1 and Eq. 2, e.g. this case.','Next one.']);
});

test('渲染中的 br 换行可以分句，但不改变选区字符坐标',()=>{
 const text='First sentence.Second sentence.';const boundary=text.indexOf('Second');
 const ranges=ParallelTranslation.sentenceParts(text,[],[boundary]);
 assert.deepEqual(ranges.map(({start,end})=>text.slice(start,end)),['First sentence.','Second sentence.']);assert.equal(ranges[1].start,boundary);
});

test('显示文字重新进入 TeX 渲染前正确转义，不把百分号当注释',()=>{
  assert.equal(ParallelTranslation.texEscape('95% & a_b # {x} $'),String.raw`95\% \& a\_b \# \{x\} \$`);
  assert.equal(ParallelTranslation.texEscape('\\~^'),String.raw`\textbackslash{}\textasciitilde{}\textasciicircum{}`);
});

test('句子串行翻译，继承指定模型、格式和术语表',async()=>{
  const calls=[];let active=0,max=0;
  const {instance,statuses}=queue(async(payload,{view})=>{active++;max=Math.max(max,active);calls.push(payload);await view.setText(`译：${payload.text}`);await Promise.resolve();active--;});
  await instance.resume();
  assert.equal(max,1);assert.deepEqual(calls.map(call=>call.text),['First.','Second.']);
  assert.ok(calls.every(call=>call.settings.sourceFormat==='tex'&&call.settings.model==='example'&&call.glossaryPreset==='论文术语'));
  assert.ok(instance.units.every(unit=>unit.status==='done'));assert.equal(statuses.at(-1).running,false);assert.equal(statuses.at(-1).completed,2);
});

test('重复句复用已完成译文，不重复请求',async()=>{
  let calls=0;const {instance}=queue(async(payload,{view})=>{calls++;await view.setText('译文。');},['Repeat.','Repeat.']);
  await instance.resume();assert.equal(calls,1);assert.deepEqual(instance.units.map(unit=>unit.raw),['译文。','译文。']);
});

test('暂停会取消正在请求的句子，并阻止请求后续句子',async()=>{
  let entered,release,calls=0;const started=new Promise(resolve=>entered=resolve);
  const {instance}=queue(async(payload,{signal})=>{calls++;entered();await new Promise((resolve,reject)=>{release=resolve;signal.addEventListener('abort',()=>reject(Object.assign(new Error('取消'),{name:'AbortError'})),{once:true});});});
  const pending=instance.resume();await started;instance.pause();await pending;release();
  assert.equal(calls,1);assert.equal(instance.running,false);assert.equal(instance.units[0].status,'pending');assert.equal(instance.units[1].status,'pending');
});

test('失败时停止队列，继续只重试未完成的句子',async()=>{
  let fail=true;const calls=[],{instance,statuses}=queue(async(payload,{view})=>{calls.push(payload.text);if(payload.text==='Second.'&&fail)throw new Error('连接失败');await view.setText('完成。');});
  await instance.resume();assert.equal(instance.failure.error.message,'连接失败');assert.ok(statuses.at(-1).message.includes('连接失败'));
  fail=false;await instance.resume();assert.deepEqual(calls,['First.','Second.','Second.']);assert.equal(instance.failure,null);assert.equal(instance.units[0].status,'done');
});

test('忽略保护问题直接采用收到的结果，不重译失败句，并继续下一句',async()=>{
  const calls=[],{instance}=queue(async(payload,{view})=>{calls.push(payload.text);if(payload.text==='First.')throw Object.assign(new Error('保护标记丢失'),{code:'translation_protection',translation:'可接受的译文。'});await view.setText('后续译文。');});
  await instance.resume();assert.equal(instance.failure.error.code,'translation_protection');await instance.ignoreProtection();
  assert.deepEqual(calls,['First.','Second.']);assert.equal(instance.units[0].raw,'可接受的译文。');assert.equal(instance.units[1].raw,'后续译文。');
});

test('一般连接错误不能通过忽略保护问题跳过',async()=>{
  const {instance}=queue(async()=>{throw new Error('连接失败');});await instance.resume();await instance.ignoreProtection();assert.equal(instance.units[0].status,'pending');assert.equal(instance.failure.error.message,'连接失败');
});

test('接受译文排版期间切走视图，不会意外重启已经停止的队列',async()=>{
 let release,entered,calls=0;const started=new Promise(resolve=>entered=resolve),{instance}=queue(async()=>{calls++;});
 const unit=instance.units[0];unit.view.setText=async value=>{unit.view.raw=value;entered();await new Promise(resolve=>release=resolve);};instance.failure={unit,error:{code:'translation_protection',translation:'译文。'}};
 const accepting=instance.ignoreProtection();await started;instance.stop();release();await accepting;assert.equal(calls,0);assert.equal(instance.running,false);
});
