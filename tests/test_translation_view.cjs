const test=require('node:test'),assert=require('node:assert/strict');
const TranslationView=require('../proofreader/static/translation-view.js');
const Citations=require('../proofreader/static/citations.js');
function root(){return{classList:{remove(){},toggle(){},add(){}},closest:()=>null,ownerDocument:{defaultView:{}}};}

test('先依据原文修复裸引用，再做自动格式识别，保留模型原始文本',async()=>{
 const source=String.raw`Source \citep{delta2008,epsilon2018}.`,raw='译文 {delta2008,epsilon2018}。',element=root(),calls=[];
 const view=new TranslationView(element,{prepare:text=>{calls.push('修复');return Citations.repair(text,source);},detectType:text=>{calls.push('识别');return text.includes('\\citep{')?'tex':'txt';},tex:text=>{calls.push('渲染');return 'TEX:'+text;},txt:text=>'TXT:'+text});
 await view.setText(raw);assert.deepEqual(calls,['修复','识别','渲染']);assert.equal(view.raw,raw);assert.ok(element.innerHTML.includes('TEX:译文 \\citep{'));
});

test('显式纯文本模式保留原始输出，不自动改写引用',async()=>{
 const element=root(),raw='{delta2008}',view=new TranslationView(element,{prepare:()=>{throw new Error('纯文本模式不应修复');}},'txt');await view.setText(raw);assert.equal(element.textContent,raw);assert.equal(view.raw,raw);
});
