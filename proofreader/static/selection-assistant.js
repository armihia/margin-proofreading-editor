(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory(require("./comparison.js"),require("./highlight-markup.js"));
  else root.SelectionAssistant=factory(root.PaperComparison,root.HighlightMarkup);
})(globalThis,function(Comparison,Markup){
  "use strict";
  const SETTINGS="margin.selectionAssistant.v1",TEMPLATES="margin.selectionAssistantTemplates.v1";
  const defaults=[
    {id:"ask",name:"提问／解释选区",mode:"ask",body:"请根据选区回答我的问题，用中文解释；不要改写原文。\n格式：{{FORMAT}}\n\n选区：\n{{TEXT}}\n\n问题：\n{{REQUEST}}"},
    {id:"rewrite",name:"按要求改写选区",mode:"rewrite",body:"按要求改写选区，默认保持原文语言、原意、TeX/Markdown 格式、公式及引用键，不虚构事实。\n格式：{{FORMAT}}\n\n原文：\n{{TEXT}}\n\n修改要求：\n{{REQUEST}}"}
  ];
  function preserveBoundary(original,replacement){if(!replacement)return replacement;const before=original.match(/^\s*/u)[0],after=original.match(/\s*$/u)[0];return(before&&!/^\s/u.test(replacement)?before:"")+replacement+(after&&!/\s$/u.test(replacement)?after:"");}
  function diffBoundaries(text){
    const hide=value=>value.replace(/[^\r\n]/g,"x");
    let masked=text.replace(/\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|verbatim\*?|lstlisting|minted)\}[\s\S]*?\\end\{\1\}/g,hide);
    masked=masked.replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\\)\$[^\n$]+(?<!\\)\$|(`+)[\s\S]*?\1|(~{3,})[\s\S]*?\2|\\(?:[A-Za-z]*cite[A-Za-z]*|[A-Za-z]*ref|label|url|href)\*?(?:\s*\[[^\]]*\])*\s*\{[^{}]*\}/g,hide);
    masked=masked.replace(/\b(?:e\.g|i\.e|et al|Fig|Figs|Eq|Eqs|Sec|Dr|Mr|Mrs|Prof|vs)\./gi,value=>value.replace(/\./g,"x"));
    const points=new Set();
    for(const match of masked.matchAll(/[,.!?，。！？、;；:：\r\n]/g)){
      const index=match.index,before=masked[index-1]||"",after=masked[index+1]||"";
      if((match[0]==="."&&/\d/.test(after)&&!/\p{L}/u.test(before))||(match[0]===","&&/\d/.test(before)&&/\d/.test(after)))continue;
      let slashes=0;for(let cursor=index-1;cursor>=0&&masked[cursor]==="\\";cursor--)slashes++;if(slashes%2)continue;
      points.add(index);
    }
    return points;
  }
  function readableDiff(before,after){
    const oldBoundaries=diffBoundaries(before),newBoundaries=diffBoundaries(after),result=[];let oldOffset=0,newOffset=0,clause=[];
    function part(deleted,inserted){if(deleted.join("")===inserted.join(""))return{type:"equal",tokens:deleted};if(!deleted.length)return{type:"insert",tokens:inserted};if(!inserted.length)return{type:"delete",tokens:deleted};return{type:"modify",deleted,inserted};}
    function addTokens(target,tokens){for(const token of tokens)target.push(token);}
    function append(segment){const last=result.at(-1);if(last?.type==="equal"&&segment.type==="equal")addTokens(last.tokens,segment.tokens);else result.push(segment);}
    function flush(){
      const first=clause.findIndex(segment=>segment.type!=="equal");if(first<0){for(const segment of clause)append(segment);clause=[];return;}
      let last=clause.length-1;while(clause[last].type==="equal")last--;
      for(const segment of clause.slice(0,first))append(segment);
      const deleted=[],inserted=[];
      for(const segment of clause.slice(first,last+1)){
        if(segment.type==="equal"){addTokens(deleted,segment.tokens);addTokens(inserted,segment.tokens);}
        else if(segment.type==="modify"){addTokens(deleted,segment.deleted);addTokens(inserted,segment.inserted);}
        else addTokens(segment.type==="delete"?deleted:inserted,segment.tokens);
      }
      append(part(deleted,inserted));for(const segment of clause.slice(last+1))append(segment);clause=[];
    }
    function emit(segment,boundary=false){if(boundary){flush();append(segment);}else clause.push(segment);}
    function split(tokens,boundaryAt){
      const chunks=[];let normal=[],offset=0;
      for(const token of tokens){let boundary=false;for(let index=0;index<token.length;index++)if(boundaryAt(offset+index)){boundary=true;break;}
        if(boundary){if(normal.length)chunks.push({tokens:normal,boundary:false});chunks.push({tokens:[token],boundary:true});normal=[];}else normal.push(token);offset+=token.length;
      }
      if(normal.length)chunks.push({tokens:normal,boundary:false});return chunks;
    }
    // 只合并展示，不改变词级最小差异计算；两侧的标点都能截断合并。
    for(const segment of Comparison.compare(before,after)){
      if(segment.type==="equal"){
        for(const chunk of split(segment.tokens,index=>oldBoundaries.has(oldOffset+index)||newBoundaries.has(newOffset+index)))emit({type:"equal",tokens:chunk.tokens},chunk.boundary);
        const length=segment.tokens.join("").length;oldOffset+=length;newOffset+=length;continue;
      }
      const deleted=segment.type==="modify"?segment.deleted:segment.type==="delete"?segment.tokens:[],inserted=segment.type==="modify"?segment.inserted:segment.type==="insert"?segment.tokens:[];
      const left=split(deleted,index=>oldBoundaries.has(oldOffset+index)),right=split(inserted,index=>newBoundaries.has(newOffset+index));let a=0,b=0;
      while(a<left.length||b<right.length){
        const oldWords=left[a]&&!left[a].boundary?left[a++].tokens:[],newWords=right[b]&&!right[b].boundary?right[b++].tokens:[];
        if(oldWords.length||newWords.length)emit(part(oldWords,newWords));
        const oldMark=left[a]?.boundary?left[a++].tokens:[],newMark=right[b]?.boundary?right[b++].tokens:[];
        if(oldMark.length||newMark.length)emit(part(oldMark,newMark),true);
      }
      oldOffset+=deleted.join("").length;newOffset+=inserted.join("").length;
    }
    flush();return result;
  }
  function remapAnnotations(annotations,text,start,end,replacement){
    const delta=replacement.length-(end-start),mapped=annotations.map(note=>({
      ...note,oldQuote:text.slice(note.start,note.end),
      start:note.start<=start?note.start:note.start>=end?note.start+delta:start,
      end:note.end<=start?note.end:note.end>=end?note.end+delta:start+replacement.length
    })).filter(note=>note.end>note.start).sort((a,b)=>a.start-b.start);
    const groups=[];for(const note of mapped){const last=groups.at(-1);if(last&&note.start<last.end){last.end=Math.max(last.end,note.end);last.items.push(note);}else groups.push({start:note.start,end:note.end,items:[note]});}
    return groups.map(group=>({id:group.items[0].id,start:group.start,end:group.end,comment:group.items.length===1?group.items[0].comment:group.items.map((note,index)=>`${index+1}. 原文「${note.oldQuote}」\n${note.comment}`).join("\n\n")}));
  }
  class SelectionAssistant{
    constructor(host){
      this.host=host;this.document=host.document;this.window=this.document.defaultView;this.job=null;this.controller=null;this.generation=0;this.timer=null;this.pendingRender=null;this.modelDrafts={};this.editingProvider=null;
      this.templates=this.loadTemplates();this.settings=this.loadSettings();this.lastTemplate=this.settings.template||"ask";
      this.answerView=host.answerView;
      this.$("#openSelectionAssistant").onmousedown=event=>{if(event.button===0)event.preventDefault();};this.$("#openSelectionAssistant").onclick=()=>this.open();this.$("#submitSelectionAssistant").onclick=()=>this.submit();
      this.$("#selectionAssistantDialog form").addEventListener("submit",event=>event.preventDefault());for(const id of ["#closeSelectionAssistant","#cancelSelectionAssistant"])this.$(id).onclick=()=>this.$("#selectionAssistantDialog").close();
      this.$("#assistantProvider").onchange=()=>this.providerChanged();this.$("#assistantTemplate").onchange=()=>this.templateChanged();
      this.$("#saveAssistantTemplate").onclick=()=>this.saveTemplate();this.$("#newAssistantTemplate").onclick=()=>this.newTemplate();this.$("#deleteAssistantTemplate").onclick=()=>this.deleteTemplate();
      this.$("#assistantLoadModels").onclick=()=>this.loadModels();
      this.$("#assistantAccept").onclick=()=>this.accept();this.$("#assistantReject").onclick=()=>this.reject();this.$("#assistantUndo").onclick=()=>this.undo();
      this.$("#assistantContinue").onclick=()=>{if(!this.job?.result){this.run();return;}this.$("#assistantFeedbackBox").classList.remove("hidden");this.$("#assistantFeedback").focus();};
      this.$("#assistantSendFeedback").onclick=()=>this.continue();this.$("#assistantStop").onclick=()=>this.stop();
      this.$("#assistantLocate").onclick=()=>{const location=this.resolve();if(location)this.host.reveal(this.job.snapshot.target,location);};
      this.$("#assistantCopy").onclick=async()=>{const job=this.job;if(!job?.result)return;await this.host.copy(job.result.kind==="rewrite"?this.$("#assistantReplacement").value:job.result.answer);this.host.notify("助手结果已复制");};
      this.$("#assistantReplacement").addEventListener("input",()=>this.renderDiff());
      for(const type of ["copy","cut"])this.$("#assistantReplacement").addEventListener(type,event=>{const input=event.currentTarget;if(input.selectionStart===input.selectionEnd)return;const text=this.host.cleanCopy?.(input.value,input.selectionStart,input.selectionEnd,this.job?.snapshot.format);if(text===null||text===undefined)return;try{Markup.copyOrCut(event,{text},input);}catch(error){this.host.notify(error.message);}});
      this.$("#assistantRequirement").addEventListener("keydown",event=>{if(event.ctrlKey&&!event.altKey&&event.key==="Enter"&&!event.isComposing){event.preventDefault();this.submit();}});
      this.$("#assistantFeedback").addEventListener("keydown",event=>{if(event.ctrlKey&&event.key==="Enter"&&!event.isComposing){event.preventDefault();this.continue();}});
      this.observer=new this.window.MutationObserver(()=>this.schedule());for(const root of host.observedRoots)this.observer.observe(root,{childList:true,characterData:true,subtree:true});
    }
    $(selector){return this.document.querySelector(selector);}
    loadTemplates(){try{const entries=JSON.parse(this.window.localStorage.getItem(TEMPLATES)||"null");if(Array.isArray(entries)&&entries.length&&entries.every(item=>typeof item.id==="string"&&typeof item.name==="string"&&typeof item.body==="string"&&["ask","rewrite"].includes(item.mode)))return entries;}catch{}return defaults.map(item=>({...item}));}
    loadSettings(){try{const value=JSON.parse(this.window.localStorage.getItem(SETTINGS)||"{}");return value&&typeof value==="object"&&!Array.isArray(value)?value:{};}catch{return{};}}
    persist(){try{this.window.localStorage.setItem(SETTINGS,JSON.stringify(this.settings));this.window.localStorage.setItem(TEMPLATES,JSON.stringify(this.templates));}catch{}}
    fillTemplates(id=this.lastTemplate){const select=this.$("#assistantTemplate");select.replaceChildren();for(const template of this.templates){const option=this.document.createElement("option");option.value=template.id;option.textContent=template.name;select.append(option);}select.value=this.templates.some(item=>item.id===id)?id:this.templates[0].id;this.templateChanged();}
    templateChanged(){const template=this.templates.find(item=>item.id===this.$("#assistantTemplate").value);if(!template)return;this.$("#assistantTemplateName").value=template.name;this.$("#assistantTemplateMode").value=template.mode;this.$("#assistantTemplateBody").value=template.body;this.$("#submitSelectionAssistant").textContent=template.mode==="rewrite"?"生成改写建议":"发送问题";}
    saveTemplate(){const current=this.templates.find(item=>item.id===this.$("#assistantTemplate").value),name=this.$("#assistantTemplateName").value.trim(),body=this.$("#assistantTemplateBody").value.trim();if(!name||!body)return this.error("#assistantDialogError","模板名称和内容不能为空");Object.assign(current,{name,body,mode:this.$("#assistantTemplateMode").value});this.persist();this.fillTemplates(current.id);this.host.notify("选区模板已保存");}
    newTemplate(){const id="custom-"+Date.now()+"-"+Math.random().toString(36).slice(2);this.templates.push({id,name:"新模板",mode:"rewrite",body:defaults[1].body});this.fillTemplates(id);this.$("#assistantTemplateEditor").open=true;this.$("#assistantTemplateName").focus();}
    deleteTemplate(){if(this.templates.length===1)return this.error("#assistantDialogError","至少保留一个选区模板");const id=this.$("#assistantTemplate").value;this.templates=this.templates.filter(item=>item.id!==id);this.persist();this.fillTemplates();}
    inherited(){const existing=this.host.translationSettings(),preferred=["llm","ollama"].includes(existing.provider)?existing.provider:existing.llm?.url&&existing.llm?.model?"llm":existing.ollama?.model?"ollama":"llm";return{provider:preferred,llm:{...existing.llm},ollama:{...existing.ollama}};}
    providerChanged(){if(this.editingProvider)this.modelDrafts[this.editingProvider]={url:this.$("#assistantUrl").value,model:this.$("#assistantModel").value,apiKey:this.$("#assistantApiKey").value};const provider=this.$("#assistantProvider").value,config=this.modelDrafts?.[provider]||this.settings[provider]||this.inherited()[provider]||{};this.editingProvider=provider;this.$("#assistantUrl").value=config.url||(provider==="ollama"?"http://localhost:11434":"");this.$("#assistantModel").value=config.model||"";this.$("#assistantApiKey").value=config.apiKey||"";this.$("#assistantApiKeyRow").classList.toggle("hidden",provider==="ollama");this.$("#assistantLoadModels").classList.toggle("hidden",provider!=="ollama");}
    async loadModels(){try{const result=await this.host.request("/api/ollama/models",{method:"POST",body:JSON.stringify({settings:{url:this.$("#assistantUrl").value}})});const list=this.$("#assistantModelList");list.replaceChildren();for(const name of result.models){const option=this.document.createElement("option");option.value=name;list.append(option);}this.host.notify(`读取到 ${result.models.length} 个本机模型，请选择通用对话模型`);}catch(error){this.error("#assistantDialogError",error.message);}}
    error(selector,message=""){const element=this.$(selector);element.textContent=message;element.classList.toggle("hidden",!message);}
    open(){
      if(this.controller)return this.host.notify("模型仍在处理，请先等待或停止");let snapshot;try{snapshot=this.host.capture();}catch(error){return this.host.notify(error.message);}
      if(!snapshot?.text?.trim())return this.host.notify("请先在原文、渲染内容、对比文段或译文中选择文字");
      if(this.job?.status==="pending"&&this.job.result?.kind==="rewrite"&&!this.window.confirm("已有待确认改写。开始新的选区任务会丢弃它，继续吗？"))return;
      this.draft=snapshot;this.$("#assistantSelectionQuote").textContent=snapshot.text;this.$("#assistantSelectionLabel").textContent=snapshot.label||(snapshot.readOnly?"译文选区 · 仅提问":snapshot.target==="compare"?"对比文段选区":"源码选区");
      this.error("#assistantDialogError");this.fillTemplates(snapshot.readOnly?(this.templates.find(item=>item.mode==="ask")?.id||this.lastTemplate):this.lastTemplate);
      this.editingProvider=null;this.modelDrafts={};this.$("#assistantProvider").value=this.settings.provider||this.inherited().provider;this.providerChanged();this.$("#assistantModelSettings").open=!this.$("#assistantUrl").value||!this.$("#assistantModel").value;this.$("#assistantRequirement").value="";this.$("#selectionAssistantDialog").showModal();this.$("#assistantRequirement").focus();
    }
    async submit(){
      if(this.controller)return;const snapshot=this.draft,requirement=this.$("#assistantRequirement").value.trim(),template=this.templates.find(item=>item.id===this.$("#assistantTemplate").value),provider=this.$("#assistantProvider").value;
      if(!snapshot||!requirement)return this.error("#assistantDialogError","请填写问题或修改要求");if(snapshot.readOnly&&template.mode==="rewrite")return this.error("#assistantDialogError","当前选区仅支持提问；请选源码或对比文段后改写");
      const settings={url:this.$("#assistantUrl").value.trim(),model:this.$("#assistantModel").value.trim(),apiKey:this.$("#assistantApiKey").value.trim()};if(!settings.url||!settings.model)return this.error("#assistantDialogError","请展开模型配置，填写 URL 和模型名称");
      this.settings={...this.settings,...this.modelDrafts,provider,[provider]:settings,template:template.id};this.lastTemplate=template.id;this.persist();this.$("#selectionAssistantDialog").close();this.clearPurple();
      this.job={snapshot,mode:template.mode,template:template.body,requirement,provider,settings,history:[],status:"pending",result:null,anchor:snapshot.readOnly?null:this.host.range(snapshot.target,snapshot),lastText:snapshot.fullText,lastStart:snapshot.start,lastEnd:snapshot.end,invalidated:false};
      this.$("#assistantResultQuote").textContent=snapshot.text;this.$("#assistantFeedback").value="";this.$("#assistantFeedbackBox").classList.add("hidden");this.host.showPanel();await this.run();
    }
    async run(feedback=""){
      const job=this.job;if(!job)return;const generation=++this.generation,controller=new this.window.AbortController();this.controller=controller;job.busy=true;this.error("#assistantPanelError");if(job.mode==="rewrite")this.window.getSelection()?.removeAllRanges();this.render();this.refresh();
      try{
        const result=await this.host.request("/api/assistant",{method:"POST",signal:controller.signal,body:JSON.stringify({mode:job.mode,text:job.snapshot.text,requirement:job.requirement,template:job.template,format:job.snapshot.format,provider:job.provider,settings:job.settings,history:job.history,feedback})});
        if(generation!==this.generation||this.job!==job)return;
        if(!result||!["ask","rewrite"].includes(result.kind)||result.kind==="ask"&&(typeof result.answer!=="string"||!result.answer.trim())||result.kind==="rewrite"&&(job.mode!=="rewrite"||job.snapshot.readOnly||typeof result.replacement!=="string"))throw new Error("助手结果格式不正确，未执行任何替换");
        if(feedback)job.history.push({role:"user",content:feedback});job.history.push({role:"assistant",content:result.kind==="rewrite"?`<replacement>${result.replacement}</replacement><explanation>${result.explanation||""}</explanation>`:`<answer>${result.answer}</answer>`});job.result=result;
        if(result.kind==="rewrite"){job.candidateInitial=preserveBoundary(job.snapshot.text,result.replacement);this.$("#assistantReplacement").value=job.candidateInitial;}else await this.answerView.setText(result.answer);
        this.$("#assistantFeedback").value="";this.$("#assistantFeedbackBox").classList.add("hidden");
      }catch(error){if(generation===this.generation&&error.name!=="AbortError")this.error("#assistantPanelError",error.status===404||error.message==='Not found'?"本地服务尚未加载选区助手，请重启 Python 服务后重试":error.message);}
      finally{if(generation===this.generation){this.controller=null;job.busy=false;this.render();this.refresh();}}
    }
    async continue(){if(!this.job||this.controller)return;let feedback=this.$("#assistantFeedback").value.trim();if(!feedback)return this.error("#assistantPanelError","请填写继续修改的要求");if(!this.job.snapshot.readOnly&&!this.resolve())return this.error("#assistantPanelError","原选区已改变，请重新选择后开始新的任务");if(this.job.result?.kind==="rewrite"&&this.$("#assistantReplacement").value!==this.job.candidateInitial)feedback+="\n\n我当前手动调整的草稿（尚未应用）：\n"+this.$("#assistantReplacement").value;await this.run(feedback);}
    stop(){this.generation++;this.controller?.abort();this.controller=null;if(this.job){this.job.busy=false;this.error("#assistantPanelError","请求已停止，原文未被改动");this.render();}}
    resolve(){
      const job=this.job;if(!job||job.snapshot.readOnly||job.invalidated||job.snapshot.epoch!==this.host.epoch())return null;
      const text=this.host.text(job.snapshot.target);let selected=this.host.offsets(job.anchor,job.snapshot.target);
      if((!selected||selected.text!==job.snapshot.text)&&text===job.lastText&&text.slice(job.lastStart,job.lastEnd)===job.snapshot.text){job.anchor=this.host.range(job.snapshot.target,{start:job.lastStart,end:job.lastEnd});selected=this.host.offsets(job.anchor,job.snapshot.target);}
      if(!selected||selected.start===selected.end||selected.text!==job.snapshot.text||text.slice(selected.start,selected.end)!==job.snapshot.text)return null;
      job.lastText=text;job.lastStart=selected.start;job.lastEnd=selected.end;return selected;
    }
    beforeRender(target,text){const job=this.job;if(!job||job.status!=="pending"||job.snapshot.target!==target)return;if(text!==this.host.text(target)){job.invalidated=true;return;}const selected=this.resolve();if(selected)this.pendingRender={target,start:selected.start,end:selected.end};}
    afterRender(target){if(this.pendingRender?.target===target&&this.job){this.job.anchor=this.host.range(target,this.pendingRender);this.pendingRender=null;}this.schedule();}
    schedule(){this.window.clearTimeout(this.timer);this.timer=this.window.setTimeout(()=>this.refresh(),70);}
    clearPurple(){this.window.CSS?.highlights?.delete("ai-pending-replacement");this.document.querySelectorAll('.ai-pending-element').forEach(element=>element.classList.remove('ai-pending-element'));}
    refresh(){this.clearPurple();const job=this.job;if(!job||job.status!=="pending"||job.mode!=="rewrite")return;const selected=this.resolve();if(selected)this.host.paint(job.snapshot.target,selected);this.render();}
    renderDiff(){const job=this.job;if(!job?.result||job.result.kind!=="rewrite")return;const root=this.$("#assistantDiff");root.replaceChildren();for(const part of readableDiff(job.snapshot.text,this.$("#assistantReplacement").value)){
      const append=(tag,text,className)=>{const node=this.document.createElement(tag);node.className=className;node.textContent=text;root.append(node);};
      if(part.type==="equal")root.append(this.document.createTextNode(part.tokens.join("")));else if(part.type==="delete")append("del",part.tokens.join(""),"diff-delete");else if(part.type==="insert")append("ins",part.tokens.join(""),"diff-add");else{append("del",part.deleted.join(""),"diff-delete");append("span"," → ","diff-arrow");append("ins",part.inserted.join(""),"diff-add");}
    }}
    render(){
      const job=this.job;if(!job)return;const rewrite=job.result?.kind==="rewrite",pending=job.status==="pending",stale=pending&&!job.snapshot.readOnly&&!this.resolve();
      this.$("#assistantEmpty").classList.add("hidden");this.$("#assistantJob").classList.remove("hidden");this.$("#assistantStatus").textContent=job.busy?"模型处理中…":job.status==="applied"?"已替换，可撤销本次操作":job.status==="rejected"?job.mode==="ask"?"对话已结束":"已放弃改写，原文未改动":stale?"原选区已改变，禁止自动替换":rewrite?"改写建议待确认":"回答已就绪";
      this.$("#assistantQuestionResult").classList.toggle("hidden",rewrite||!job.result);this.$("#assistantRewriteResult").classList.toggle("hidden",!rewrite);this.$("#assistantExplanation").textContent=job.result?.explanation||"";
      this.$("#assistantResultQuote").classList.toggle("pending-rewrite",job.mode==="rewrite"&&pending);
      this.$("#assistantActions").classList.toggle("hidden",!pending||job.busy&&!job.result);this.$("#assistantAccept").classList.toggle("hidden",!rewrite);this.$("#assistantAccept").disabled=job.busy||stale;this.$("#assistantContinue").disabled=job.busy||stale;this.$("#assistantContinue").textContent=!job.result?"重试":job.mode==="ask"?"继续提问":"继续修改";this.$("#assistantReject").textContent=job.mode==="ask"?"结束":"不改";this.$("#assistantSendFeedback").disabled=job.busy;this.$("#assistantStop").classList.toggle("hidden",!job.busy);this.$("#assistantUndo").classList.toggle("hidden",job.status!=="applied");this.$("#assistantLocate").classList.toggle("hidden",job.snapshot.readOnly);this.$("#assistantReplacement").disabled=job.busy||!pending;this.renderDiff();
    }
    accept(){
      const job=this.job;if(!job||job.busy||job.status!=="pending"||job.result?.kind!=="rewrite")return;const location=this.resolve();if(!location)return this.error("#assistantPanelError","原选区已改变，未执行替换，请重新选择");
      const replacement=this.$("#assistantReplacement").value.replace(/\r\n?/g,"\n");try{job.status="applying";const undo=this.host.apply(job.snapshot.target,location,replacement);if(!undo){job.status="pending";this.render();return;}job.undo=undo;job.status="applied";this.clearPurple();this.render();this.host.notify("已确认替换，尚未自动保存文件"+(undo.noteMessage?"；"+undo.noteMessage:""));}catch(error){job.status="pending";this.error("#assistantPanelError",error.message);this.render();}
    }
    reject(){if(!this.job)return;this.stop();this.job.status="rejected";this.error("#assistantPanelError");this.clearPurple();this.render();}
    undo(){const job=this.job;if(!job?.undo)return;try{this.host.undo(job.undo);job.status="pending";job.invalidated=false;job.lastText=job.undo.beforeText;job.lastStart=job.undo.start;job.lastEnd=job.undo.end;job.anchor=this.host.range(job.snapshot.target,{start:job.lastStart,end:job.lastEnd});this.error("#assistantPanelError");this.refresh();this.host.notify("已撤销本次 AI 替换");}catch(error){this.error("#assistantPanelError",error.message);}}
    disconnect(){this.stop();this.observer.disconnect();this.window.clearTimeout(this.timer);this.clearPurple();}
  }
  SelectionAssistant.remapAnnotations=remapAnnotations;SelectionAssistant.preserveBoundary=preserveBoundary;SelectionAssistant.defaultTemplates=defaults;SelectionAssistant.readableDiff=readableDiff;
  return SelectionAssistant;
});
