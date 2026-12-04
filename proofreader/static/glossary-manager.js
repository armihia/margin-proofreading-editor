(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory();
  else root.GlossaryManager=factory();
})(globalThis,function(){
  "use strict";
  const fields=entry=>({source:entry.source||"",target:entry.target||"",note:entry.note||"",caseSensitive:Boolean(entry.caseSensitive)});
  const clone=entry=>({...entry,...(entry.inheritedFrom?{inheritedFrom:{...entry.inheritedFrom}}:{}),...(entry._original?{_original:{...entry._original}}:{})});
  const natural=entry=>JSON.stringify([Boolean(entry.caseSensitive),entry.caseSensitive?entry.source:entry.source.toLowerCase()]);
  return class GlossaryManager{
    constructor({request,notify,escapeHtml,escapeAttr},document=globalThis.document){
      Object.assign(this,{document,request,notify,escapeHtml,escapeAttr});this.presets={};this.drafts=new Map();this.editingKey=null;this.busy=false;this.activeName="";this.askInheritance=true;
      try{this.activeName=document.defaultView.localStorage.getItem("margin.activeGlossary")||"";this.askInheritance=document.defaultView.localStorage.getItem("margin.askGlossaryInheritance")!=="false";}catch{}
      this.$("#glossarySelect").addEventListener("change",event=>this.activate(event.target.value));
      this.$("#manageGlossaries").onclick=()=>this.open().catch(error=>this.notify(error.message));
      this.$("#newGlossaryPreset").onclick=()=>this.newPreset();
      this.$("#addGlossaryTerm").onclick=()=>{if(this.busy)return;this.draft().entries.push(this.blankEntry());this.renderEditor();this.$("#glossaryEntries tr:last-child [data-field=source]")?.focus();};
      this.$("#saveGlossaryPreset").onclick=()=>this.save(false);this.$("#saveAndUseGlossary").onclick=()=>this.save(true);this.$("#deleteGlossaryPreset").onclick=()=>this.remove();
      this.$("#closeGlossaryDialog").onclick=()=>this.$("#glossaryDialog").close();this.$("#glossaryDialog form").addEventListener("submit",event=>event.preventDefault());
      this.$("#glossaryName").addEventListener("input",event=>{if(this.busy||this.editingKey===null)return;this.draft().name=event.target.value;this.clearError();});
      this.$("#glossaryPresetList").addEventListener("click",event=>{const button=event.target.closest("button[data-preset]");if(button)this.edit(button.dataset.preset);});
      this.$("#glossaryEntries").addEventListener("input",event=>{
        if(this.busy)return;const input=event.target,field=input.dataset.field,row=input.closest("tr[data-index]");if(!field||!row)return;
        this.draft().entries[Number(row.dataset.index)][field]=field==="caseSensitive"?input.checked:input.value;this.clearError();this.renderSelection();
      });
      this.$("#glossaryEntries").addEventListener("change",event=>{if(this.busy||!event.target.matches('[data-select]'))return;const entry=this.draft().entries[Number(event.target.dataset.select)];if(event.target.checked)this.draft().selected.add(entry);else this.draft().selected.delete(entry);this.renderSelection();});
      this.$("#glossaryEntries").addEventListener("click",event=>{const button=event.target.closest("button[data-remove]");if(!button||this.busy)return;const [removed]=this.draft().entries.splice(Number(button.dataset.remove),1);this.draft().selected.delete(removed);this.renderEditor();});
      this.$("#selectAllGlossaryTerms").onchange=event=>{if(this.busy)return;for(const entry of this.draft().entries)if(this.valid(entry)){if(event.target.checked)this.draft().selected.add(entry);else this.draft().selected.delete(entry);}this.renderSelection();};
      this.$("#extractGlossaryTerms").onclick=()=>this.extractSelected();this.$("#glossaryInheritFrom").onchange=event=>this.inheritFrom(event.target.value);this.$("#reloadGlossaryPreset").onclick=()=>this.reloadCurrent();
      this.$("#askGlossaryInheritance").checked=this.askInheritance;this.$("#askGlossaryInheritance").onchange=event=>{this.askInheritance=event.target.checked;try{this.document.defaultView.localStorage.setItem("margin.askGlossaryInheritance",String(this.askInheritance));}catch{}};
      for(const button of this.document.querySelectorAll('#glossarySyncDialog [data-scope]'))button.onclick=()=>this.$("#glossarySyncDialog").close(button.dataset.scope);
      this.$("#glossarySyncDialog form").addEventListener("submit",event=>event.preventDefault());
    }
    $(selector){return this.document.querySelector(selector);}
    has(name){return typeof name==="string"&&Object.hasOwn(this.presets,name);}
    blankEntry(){return{source:"",target:"",note:"",caseSensitive:false};}
    valid(entry){return Boolean(entry.source.trim()&&entry.target.trim());}
    draft(){return this.drafts.get(this.editingKey);}
    makeDraft(name,rows,selection=[]){
      const selectedIds=new Set(selection.map(entry=>entry.id).filter(Boolean)),selectedSources=new Set(selection.map(natural));
      const entries=rows.map(row=>{const entry=clone(row);if(!entry.id)entry._original={source:row.source,caseSensitive:Boolean(row.caseSensitive)};return entry;});
      return{name,baseName:name,baseRows:rows.map(clone),entries,selected:new Set(entries.filter(entry=>selectedIds.has(entry.id)||selectedSources.has(natural(entry)))),inheritParent:""};
    }
    dirty(draft){return draft.name!==draft.baseName||JSON.stringify(draft.entries.map(fields))!==JSON.stringify(draft.baseRows.map(fields));}
    persistSelection(){try{this.document.defaultView.localStorage.setItem("margin.activeGlossary",this.activeName);}catch{}}
    updateLibrary(presets,skip=null){
      this.presets=presets;
      const parents=new Map();for(const [name,rows]of Object.entries(presets))for(const row of rows)if(row.id)parents.set(row.id,name);
      for(const [key,draft]of this.drafts){
        if(key===skip)continue;const saved=this.presets[key];
        if(saved&&!this.dirty(draft)){this.drafts.set(key,this.makeDraft(key,saved,[...draft.selected]));continue;}
        if(saved)for(const entry of draft.entries){
          const stored=entry.id?saved.find(row=>row.id===entry.id):entry._original?saved.find(row=>natural(row)===natural(entry._original)):null;
          if(!stored)continue;if(stored.id)entry.id=stored.id;if(stored.inheritedFrom)entry.inheritedFrom={...stored.inheritedFrom};else delete entry.inheritedFrom;
        }
        for(const entry of draft.entries)if(entry.inheritedFrom?.entryId&&parents.has(entry.inheritedFrom.entryId))entry.inheritedFrom.preset=parents.get(entry.inheritedFrom.entryId);
        const origins=[...new Set(draft.entries.filter(entry=>entry.inheritedFrom).map(entry=>entry.inheritedFrom.preset))];if(draft.inheritParent&&origins.length===1)draft.inheritParent=origins[0];
      }
    }
    activate(name){this.activeName=this.has(name)?name:"";this.persistSelection();this.renderSelect();}
    renderSelect(){
      if(!this.has(this.activeName))this.activeName="";const select=this.$("#glossarySelect");
      select.innerHTML='<option value="">不使用术语表</option>'+Object.keys(this.presets).map(name=>`<option value="${this.escapeAttr(name)}">${this.escapeHtml(name)}</option>`).join("");select.value=this.activeName;
      this.$("#glossaryStatus").textContent=this.activeName?`已启用 · ${this.presets[this.activeName].length} 项术语`:"未启用术语表";
      this.document.dispatchEvent(new this.document.defaultView.CustomEvent("glossarychange"));
    }
    async load(){
      try{this.updateLibrary(await this.request("/api/glossaries/library"));}catch(error){if(error.status===404)throw new Error("术语继承功能需要重启 Python 服务，请先保存临时内容，再重新运行 start.bat");throw error;}
      if(!this.has(this.activeName))this.activeName="";this.persistSelection();this.renderSelect();
    }
    async open(){
      await this.load();const key=this.activeName||(this.editingKey!==null&&(this.drafts.has(this.editingKey)||this.has(this.editingKey))?this.editingKey:Object.keys(this.presets)[0]);
      if(key===undefined)this.newPreset();else this.edit(key);this.$("#glossaryDialog").showModal();
    }
    newPreset(){if(this.busy)return;if(!this.drafts.has(""))this.drafts.set("",{name:"",baseName:"",baseRows:[],entries:[this.blankEntry()],selected:new Set(),inheritParent:""});this.edit("");}
    edit(key){
      if(this.busy)return;if(!this.drafts.has(key)){if(!this.has(key))return;this.drafts.set(key,this.makeDraft(key,this.presets[key]));}
      this.editingKey=key;this.clearError();this.renderList();this.renderEditor();
    }
    renderList(){
      const names=Object.keys(this.presets);if(this.drafts.has(""))names.push("");
      this.$("#glossaryPresetList").innerHTML=names.map(name=>`<button type="button" class="glossary-preset-item${name===this.editingKey?" active":""}" data-preset="${this.escapeAttr(name)}"><span>${this.escapeHtml(name||"未保存的新预设")}</span><small>${name?`${this.presets[name].length} 项`:"草稿"}${name&&name===this.activeName?" · 已启用":""}</small></button>`).join("");
    }
    renderEditor(){
      const draft=this.draft();if(!draft)return;this.$("#glossaryName").value=draft.name;this.$("#glossaryInheritRow").classList.toggle("hidden",this.editingKey!=="");
      this.$("#glossaryInheritFrom").innerHTML='<option value="">不继承 · 独立预设</option>'+Object.keys(this.presets).map(name=>`<option value="${this.escapeAttr(name)}">${this.escapeHtml(name)}</option>`).join("")+(draft.inheritParent&&!this.has(draft.inheritParent)?`<option value="${this.escapeAttr(draft.inheritParent)}" disabled>来源已删除：${this.escapeHtml(draft.inheritParent)}</option>`:"");this.$("#glossaryInheritFrom").value=draft.inheritParent||"";
      this.$("#glossaryEntries").innerHTML=draft.entries.map((entry,index)=>`<tr data-index="${index}"><td class="glossary-pick"><input type="checkbox" data-select="${index}" aria-label="选择第 ${index+1} 项术语"></td><td><input data-field="source" aria-label="原词 ${index+1}" placeholder="memory retrieval" value="${this.escapeAttr(entry.source)}">${entry.inheritedFrom?`<span class="glossary-origin" title="继承来源；选择只改当前时仍保留关联">↳ ${this.escapeHtml(entry.inheritedFrom.preset)}</span>`:""}</td><td><input data-field="target" aria-label="指定译法 ${index+1}" placeholder="记忆检索" value="${this.escapeAttr(entry.target)}"></td><td><input data-field="note" aria-label="备注 ${index+1}" placeholder="可选：使用语境" value="${this.escapeAttr(entry.note||"")}"></td><td class="glossary-case"><input type="checkbox" data-field="caseSensitive" aria-label="第 ${index+1} 项区分大小写"${entry.caseSensitive?" checked":""}></td><td><button type="button" class="glossary-remove" data-remove="${index}" aria-label="移除第 ${index+1} 项">×</button></td></tr>`).join("");
      this.$("#deleteGlossaryPreset").disabled=!this.has(this.editingKey)||this.busy;this.$("#reloadGlossaryPreset").disabled=!this.has(this.editingKey)||this.busy;this.renderSelection();
    }
    renderSelection(){
      const draft=this.draft();if(!draft)return;const valid=draft.entries.filter(entry=>this.valid(entry));for(const entry of draft.selected)if(!valid.includes(entry))draft.selected.delete(entry);
      for(const input of this.document.querySelectorAll('#glossaryEntries [data-select]')){const entry=draft.entries[Number(input.dataset.select)];input.checked=draft.selected.has(entry);input.disabled=this.busy||!this.valid(entry);}
      const count=draft.selected.size,all=this.$("#selectAllGlossaryTerms");all.checked=Boolean(valid.length)&&count===valid.length;all.indeterminate=count>0&&count<valid.length;all.disabled=this.busy||!valid.length;
      const button=this.$("#extractGlossaryTerms");button.disabled=this.busy||!this.has(this.editingKey)||!count;button.textContent=count?`所选另存（${count}）`:"所选另存为预设";
    }
    uniqueName(base){let name=base,index=2;while(this.has(name))name=base+" "+index++;return name;}
    extractSelected(){
      if(this.busy)return;if(!this.has(this.editingKey))return this.showError("请先保存当前预设，再将所选术语另存");const draft=this.draft(),entries=draft.entries.filter(entry=>draft.selected.has(entry)).map(fields);if(!entries.length)return;
      if(this.drafts.has("")&&this.dirty(this.drafts.get(""))&&!this.document.defaultView.confirm("已有未保存的新预设草稿，是否用所选术语替换该草稿？"))return;
      this.drafts.set("",{name:this.uniqueName(this.editingKey+" - 摘选"),baseName:"",baseRows:[],entries,selected:new Set(),inheritParent:""});this.edit("");this.$("#glossaryName").focus();this.$("#glossaryName").select();this.notify(`已复制 ${entries.length} 项到独立预设草稿，原预设未改动`);
    }
    inheritFrom(parent){
      if(this.busy||this.editingKey!=="")return;const draft=this.draft();if(parent===draft.inheritParent)return;
      if(parent&&draft.entries.some(entry=>entry.source.trim()||entry.target.trim()||entry.note.trim())&&!this.document.defaultView.confirm("切换继承来源会替换当前新预设草稿中的条目，是否继续？")){this.$("#glossaryInheritFrom").value=draft.inheritParent||"";return;}
      if(parent&&!this.has(parent))return this.showError("继承来源已不存在，请重新载入");
      draft.entries=parent?this.presets[parent].map(row=>({...fields(row),inheritedFrom:{preset:parent,...(row.id?{entryId:row.id}:{source:row.source,caseSensitive:Boolean(row.caseSensitive)})}})):draft.entries.map(fields);
      draft.inheritParent=parent;draft.selected.clear();if(parent&&!draft.name.trim())draft.name=this.uniqueName(parent+" - 继承");this.clearError();this.renderEditor();
    }
    setBusy(value){
      this.busy=value;this.$("#glossaryFields").disabled=value;for(const selector of ["#saveGlossaryPreset","#saveAndUseGlossary","#newGlossaryPreset"])this.$(selector).disabled=value;
      this.$("#deleteGlossaryPreset").disabled=value||!this.has(this.editingKey);this.$("#reloadGlossaryPreset").disabled=value||!this.has(this.editingKey);this.renderSelection();
    }
    clearError(){this.$("#glossaryError").classList.add("hidden");}
    showError(message){this.$("#glossaryError").textContent=message;this.$("#glossaryError").classList.remove("hidden");this.$("#glossaryError").scrollIntoView({block:"nearest"});}
    linked(draft){return draft.entries.some(entry=>entry.inheritedFrom)||(this.presets[this.editingKey]||[]).some(entry=>entry.inheritedFrom)||Object.values(this.presets).some(rows=>rows.some(entry=>entry.inheritedFrom?.preset===this.editingKey));}
    dirtyTargets(names){return names.filter(name=>name!==this.editingKey&&this.drafts.has(name)&&this.dirty(this.drafts.get(name)));}
    askSync(plan){
      const dialog=this.$("#glossarySyncDialog"),parents=plan.parentPresets||[],all=plan.allPresets||[],siblings=all.filter(name=>!parents.includes(name));
      this.$("#glossarySyncName").textContent=this.draft().name.trim();this.$("#glossarySyncParents").textContent=parents.join("、")||"无（当前条目是母项）";this.$("#glossarySyncPeers").textContent=siblings.join("、")||"无";
      this.$("#glossarySyncChanges").innerHTML=plan.changes.map(change=>{const before=change.before,after=change.after;return`<li><strong>${this.escapeHtml(before.source===after.source?after.source:before.source+" → "+after.source)}</strong>${before.target!==after.target?`<p>${this.escapeHtml(before.target)} → ${this.escapeHtml(after.target)}</p>`:""}${before.note!==after.note?'<small>备注将同步更新</small>':""}${before.caseSensitive!==after.caseSensitive?'<small>大小写匹配规则将同步更新</small>':""}</li>`;}).join("");
      const parentButton=this.$('#glossarySyncDialog [data-scope=parent]'),allButton=this.$('#glossarySyncDialog [data-scope=all]'),dirty=this.dirtyTargets(all);
      parentButton.classList.toggle("hidden",!parents.length);parentButton.disabled=this.dirtyTargets(parents).length>0;allButton.disabled=dirty.length>0;
      this.$("#glossarySyncDraftWarning").textContent=dirty.length?`${dirty.join("、")} 还有未保存草稿。请先保存它们，或选择只改当前预设。`:"";this.$("#glossarySyncDraftWarning").classList.toggle("hidden",!dirty.length);
      dialog.returnValue="";return new Promise(resolve=>{dialog.addEventListener("close",()=>resolve(["all","parent","self"].includes(dialog.returnValue)?dialog.returnValue:null),{once:true});dialog.showModal();this.$('#glossarySyncDialog [data-scope=self]').focus();});
    }
    acceptLibrary(presets,currentName,selection=[]){
      this.updateLibrary(presets,this.editingKey);
      this.drafts.delete(this.editingKey);this.drafts.set(currentName,this.makeDraft(currentName,this.presets[currentName],selection));this.editingKey=currentName;
    }
    async save(enable){
      if(this.busy||this.editingKey===null)return;const draft=this.draft(),name=draft.name.trim(),previousName=this.editingKey||null;if(!name)return this.showError("请填写术语表预设名称");
      const currentVersion=draft.baseRows.map(row=>({...(row.id?{id:row.id}:{source:row.source,caseSensitive:Boolean(row.caseSensitive)}),revision:row.revision||0}));
      const payload={name,previousName,currentVersion,entries:draft.entries.map(clone),scope:"self"};this.setBusy(true);this.clearError();
      try{
        if(this.askInheritance&&this.linked(draft)){
          const plan=await this.request("/api/glossaries/library",{method:"POST",body:JSON.stringify({...payload,action:"plan"})});payload.expected=plan.expected;
          if(plan.hasLinkedChanges){if(!this.$("#glossaryDialog").open)return;const scope=await this.askSync(plan);if(!scope)return;payload.scope=scope;const dirty=this.dirtyTargets(scope==="all"?plan.allPresets:scope==="parent"?plan.parentPresets:[]);if(dirty.length)return this.showError(`${dirty.join("、")} 还有未保存草稿，请先保存后再联动`);}
        }
        const result=await this.request("/api/glossaries/library",{method:"POST",body:JSON.stringify({...payload,action:"save"})});this.acceptLibrary(result.presets,name,[...draft.selected]);
        if(enable||this.activeName===previousName)this.activeName=name;this.persistSelection();this.renderSelect();this.renderList();this.renderEditor();this.notify((enable?"术语表已保存并启用":"术语表预设已保存")+(result.syncedPresets?.length?`，已同步 ${result.syncedPresets.join("、")}`:""));
      }catch(error){this.showError(error.message);}finally{this.setBusy(false);}
    }
    async reloadCurrent(){
      if(this.busy||!this.has(this.editingKey))return;const key=this.editingKey;if(this.dirty(this.draft())&&!this.document.defaultView.confirm("重新载入会放弃当前预设未保存的修改，是否继续？"))return;this.setBusy(true);
      try{await this.load();this.drafts.delete(key);this.setBusy(false);if(this.has(key))this.edit(key);else{const next=Object.keys(this.presets)[0];if(next===undefined)this.newPreset();else this.edit(next);}}catch(error){this.showError(error.message);}finally{this.setBusy(false);}
    }
    async remove(){
      if(this.busy||!this.has(this.editingKey))return;const name=this.editingKey,children=Object.keys(this.presets).filter(key=>this.presets[key].some(entry=>entry.inheritedFrom?.preset===name));
      if(children.length&&!this.document.defaultView.confirm(`删除“${name}”后，${children.join("、")} 的已有术语会保留，但与该母预设的关联将解除。确认删除？`))return;
      this.setBusy(true);this.clearError();
      try{const result=await this.request("/api/glossaries/library",{method:"POST",body:JSON.stringify({action:"delete",name})});this.updateLibrary(result.presets,name);this.drafts.delete(name);if(this.activeName===name)this.activeName="";this.persistSelection();this.renderSelect();this.editingKey=null;this.setBusy(false);const next=Object.keys(this.presets)[0];if(next!==undefined)this.edit(next);else this.newPreset();this.notify(`已删除术语表预设“${name}”`);}catch(error){this.showError(error.message);}finally{this.setBusy(false);}
    }
  };
});
