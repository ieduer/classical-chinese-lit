import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../js/learning-chat.js',import.meta.url),'utf8');
const payload=()=>({explicitQuery:' 原问题\n不截断 '.repeat(300),selectedText:'原选段',poemContext:{order:29,title:'合成文章',text:'完整上下文',synthetic:true,notStudentWork:true}});
function fixture({fail}={}){
 const records=[],events={},storage=new Map();let count=0,clock=0;
 const service={scope:'synthetic-owner-a',build:(action,content,context,options)=>({operationId:'op-'+(++count),action,content:structuredClone(content),context:structuredClone(context),occurredAt:new Date(1000*(++clock)).toISOString(),...options}),record:async op=>{if(fail)await fail(op);records.push(structuredClone(op));},retry:async()=>({ok:true})};
 const root={BdfzLearningRecords:service,addEventListener:(k,f)=>events[k]=f,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}};
 vm.runInNewContext(source,{window:root,Map,JSON,Error});return{api:root.MfLearningChat,service,records,events,storage};
}
test('durable original question and request precede transport; full reply and model provenance are linked',async()=>{
 const f=fixture(),p=payload(),c=f.api.capture(p,'session');p.poemContext.title='changed after capture';const raw={reply:' 完整回答\n'.repeat(2000),model:'synthetic-fixture',modelVersion:'v1'};
 const out=await f.api.send(c,async sent=>{assert.equal(f.records.length,2);assert.equal(sent.poemContext.title,'合成文章');return raw;});
 assert(out.visible);assert.deepEqual(f.records.map(x=>x.action),['answer.submit','ai.request','assistant.reply']);assert.equal(f.records[0].content.text,p.explicitQuery);assert.equal(f.records[2].content.text,raw.reply);assert.deepEqual(f.records[2].content.response,raw);assert.equal(f.records[2].parentOperationId,f.records[1].operationId);assert.equal(f.records[1].parentOperationId,f.records[0].operationId);assert.equal(new Set(f.records.map(x=>x.occurredAt)).size,3);assert(f.records.every(x=>x.assessment.scoringEligibility==='record_only'));
});
test('storage failure before dispatch invokes no transport and exact operation survives storage retry',async()=>{
 let broken=true,calls=0;const f=fixture({fail:async()=>{if(broken)throw Error('disk');}}),c=f.api.capture(payload(),'session');await assert.rejects(f.api.send(c,async()=>{calls++;}));assert.equal(calls,0);assert.equal(f.api.pendingCount(),1);assert.throws(()=>f.api.capture(payload(),'another'));broken=false;await f.api.retryStorage();assert.equal(f.records[0].operationId,c.answer.operationId);assert.equal(f.records[0].occurredAt,c.answer.occurredAt);assert.equal(f.api.pendingCount(),0);
});
test('account change while initial storage waits prevents model dispatch',async()=>{
 let unblock;const gate=new Promise(r=>unblock=r);const f=fixture({fail:()=>gate}),c=f.api.capture(payload(),'s');let calls=0;const run=f.api.send(c,async()=>calls++);f.service.scope='synthetic-owner-b';f.events['bdfz:session-invalidated']();unblock();await assert.rejects(run);assert.equal(calls,0);assert.equal(f.records[0].context.captureScope,'synthetic-owner-a');
});
test('late response remains with original owner and is not rendered for new account',async()=>{
 const f=fixture(),c=f.api.capture(payload(),'s');const out=await f.api.send(c,async()=>{f.service.scope='synthetic-owner-b';f.events['bdfz:session-invalidated']();return{reply:'late full reply'};});assert.equal(out.visible,false);assert.equal(f.records[2].context.captureScope,'synthetic-owner-a');assert.equal(f.records[2].assessment.reportedModel,null);
});
test('transport failure is system ai.failure, never fabricated assistant feedback or score',async()=>{
 const f=fixture(),c=f.api.capture(payload(),'s');const out=await f.api.send(c,async()=>{throw Object.assign(Error('unavailable'),{status:503});});assert(out.error);assert.equal(f.records[2].action,'ai.failure');assert.equal(f.records[2].actor,'system');assert.equal(f.records[2].content.httpStatus,503);assert.equal(f.records[2].parentOperationId,f.records[1].operationId);
});
test('reply storage failure keeps full original bytes and does not repeat transport on save retry',async()=>{
 let broken=true,calls=0;const f=fixture({fail:async op=>{if(broken&&op.action==='assistant.reply')throw Error('disk');}}),c=f.api.capture(payload(),'s'),reply='保留全文'.repeat(10000);await assert.rejects(f.api.send(c,async()=>{calls++;return{reply};}));broken=false;await f.api.retryStorage();assert.equal(calls,1);assert.equal(f.records[2].content.text,reply);assert.equal(f.records[2].operationId,'op-3');
});
test('per-account per-poem parent survives next capture; another owner never inherits it',async()=>{
 const f=fixture(),a=f.api.capture(payload(),'s');await f.api.send(a,async()=>({reply:'r'}));const next=f.api.capture(payload(),'s2');assert.equal(next.answer.parentOperationId,a.answer.operationId);assert.equal(next.answer.revisesOperationId,undefined);f.service.scope='synthetic-owner-b';const other=f.api.capture(payload(),'s3');assert.equal(other.answer.parentOperationId,'');
});

test('publish one complete conversation per turn and finish the save before accepting another',async()=>{
 const read=path=>fs.readFileSync(new URL('../'+path,import.meta.url),'utf8');
 const js=read(read('index.html').match(/src="(js\/script\.[a-f0-9]{8}\.js)"/)[1]);
 const extract=(a,b)=>js.slice(js.indexOf(a),js.indexOf(b,js.indexOf(a)));
 const snapshots=[],requests=[],btn={disabled:false},input={value:'first',style:{},dispatchEvent(){},focus(){}};
 let release;
 const slow=new Promise(resolve=>{release=resolve});
 const ctx=vm.createContext({
  window:{location:{href:'about:blank'},BdfzLearningRecords:{scope:'synthetic'},
   BdfzIdentity:{api:async (url,opts)=>{
    if (url==='/api/session') return {authenticated:true,user:{slug:'one'}};
    if (url==='/api/learning-operations?context=1') return {scope:'synthetic'};
    assert.equal(url,'/api/data-records');
    assert.equal(opts.body.expectedOwner,'one');
    snapshots.push(opts.body);await slow;
    return {ok:true,record:{recordKey:opts.body.recordKey,payload:{meta:opts.body.meta}}};
   }},
   MfLearningChat:{
    capture(p){requests.push(p);return {current:()=>true,answer:{operationId:'q'+requests.length}}},
    async send(){return {visible:true,text:'reply'+requests.length,reply:{operationId:'a'+requests.length}}}
   }},
  aiConversation:[],currentPoemObject:{title:'test',order:1},aiConversationSessionKey:'demo-chat',
  aiSendBtn:btn,aiInputElement:input,PROGRESS_SITE_KEY:'mf',currentSelection:'line',
  AbortSignal,document:{getElementById(){return null}},Event,appendAIMessage(){return {remove(){}}},callAIWorker(){throw Error('no external calls')}
 });
 vm.runInContext(extract('function resetAiConversationSession(', 'function poemItemKey(')
  +extract('async function handleAISend()', 'async function callAIWorker('),ctx);
 const first=ctx.handleAISend();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(snapshots.map(x=>x.messages.length),[2]);
 assert.equal(btn.disabled,true);
 input.value='second';
 await ctx.handleAISend();
 assert.equal(requests.length,1);
 release();await first;
 assert.equal(btn.disabled,false);
 await ctx.handleAISend();
 assert.deepEqual(snapshots.map(x=>x.messages.length),[2,4]);
 assert.equal(snapshots[1].sessionKey,'demo-chat');
 assert.deepEqual(Array.from(snapshots[1].messages,x=>x.id),['q1','a1','q2','a2']);
 assert.deepEqual(Array.from(snapshots[1].messages,x=>x.content),['first','reply1','second','reply2']);
 assert.equal(requests[1].history[0].question,'选文：line\n提问：first');
 assert.equal(requests[1].history[0].answer,'reply1');
 ctx.window.BdfzLearningRecords.scope='other';
 input.value='third';await ctx.handleAISend();
 assert.equal(requests.length,2);
});

function panel() {
 const js=fs.readFileSync(new URL('../js/script.js',import.meta.url),'utf8');
 const state={owner:'A',calls:[],rows:[],shown:[]};
 const scope={scope:'A',prepare:async()=>{}};
 const record=(order=1)=>({siteKey:'mf',title:'篇目',recordKind:'conversation',sessionKey:'previous',
  payload:{meta:{poemOrder:order},messages:[{role:'user',id:'u',content:'一问'},{role:'assistant',id:'a',content:'一答'}]}});
 state.rows.push(record(2),record());
 const ctx=vm.createContext({
  AbortSignal,document:{getElementById:()=>({})},aiInputElement:{value:'',style:{}},aiMessagesElement:{style:{},replaceChildren(){state.shown=[]}},
  currentSelection:'',aiConversation:[],currentPoemObject:{order:1,title:'篇目'},PROGRESS_SITE_KEY:'mf',
  aiConversationSessionKey:'local',aiSendBtn:{disabled:false},appendAIMessage:text=>state.shown.push(text),
  window:{BdfzLearningRecords:scope,BdfzIdentity:{createSessionKey:()=>'branch',api:async (path,opts)=>{
   state.calls.push([path,opts?.method||'GET']);
   if(path==='/api/session')return {authenticated:true,user:{slug:state.owner}};
   if(path.includes('context=1'))return {scope:state.owner};
   if(state.beforeRead)await state.beforeRead();
   return {records:state.rows};
  }}}
 });
 vm.runInContext(js.slice(js.indexOf('function resetAiConversationSession('),js.indexOf('function poemItemKey(')),ctx);
 return {state,ctx};
}
test('reopen and sign in again restores complete pairs for one poem without mutating the source record',async()=>{
 const {ctx,state}=panel();
 state.rows[1].payload.meta.mfText=[{content:'一问',question:'选文：原句\n提问：一问'},{content:'一答'}];
 await ctx.restoreAiHistory();
 assert.deepEqual(state.shown,['选文：原句\n提问：一问','一答']);
 assert.equal(ctx.aiConversation[0].content,'一问');
 assert.equal(ctx.aiConversationSessionKey,'branch');
 assert.ok(state.calls.every(([,m])=>m==='GET'));
 ctx.clearAiHistory();
 await ctx.restoreAiHistory();
 assert.equal(state.shown.length,0);
 await ctx.restoreAiHistory(true);
 assert.equal(state.shown.length,2);
 ctx.maskAiHistory(true);
 state.owner='B';
 await ctx.recheckAiHistory();
 assert.equal(state.shown.length,0);
 assert.equal(ctx.aiConversation.length,0);
});
test('MF late history never overwrites a draft, another profile, another poem or a new chat',async()=>{
 for (const change of [
  (ctx,state)=>{ state.owner='B'; }, ctx=>{ctx.aiInputElement.value='新草稿';},
  ctx=>{ctx.currentPoemObject={order:2,title:'篇目'};}, ctx=>ctx.clearAiHistory(),
  (ctx,state)=>{state.rows[1].payload.messages.pop();},
 ]) {
  const {ctx,state}=panel();
  state.beforeRead=()=>change(ctx,state);
  await ctx.restoreAiHistory();
  assert.equal(state.shown.length,0);
  assert.equal(ctx.aiConversation.length,0);
 }
});

test('a storage failure stays with the original scope across account changes', async () => {
 const f=fixture({fail:async()=>{throw Error('disk');}});
 const c=f.api.capture(payload(),'s');
 await assert.rejects(f.api.send(c,()=>assert.fail()));
 assert.ok(f.api.failedFor('synthetic-owner-a'));
 f.service.scope='other';
 assert.equal(f.api.failedFor('other'),false);
 await f.api.retryStorage();
 assert.equal(f.api.pendingCount(),1);
});

test('B can ask independently while A keeps the failed operation for a manual save', async () => {
 const f = fixture({fail: async op => {
  if (op.operationId === 'op-1' && broken) throw Error('disk');
 }});
 let broken = true, calls = 0;
 const request = async () => { calls++; return {reply:'fixture'}; };
 const a = f.api.capture(payload(), 'first');
 const initial = f.api.send(a, request);
 assert.throws(() => f.api.capture(payload(), 'in-flight'));
 await assert.rejects(initial);
 assert.equal(calls, 0);
 broken = false;
 for (const scope of [null, 'b']) {
  f.events['bdfz:session-invalidated']();
  f.service.scope = scope;
  await f.api.retryStorage();
  assert.equal(f.records.length, 0);
 }
 await f.api.send(f.api.capture(payload(), 'second'), request);
 assert.equal(calls, 1);
 assert.equal(f.records.length, 3);
 assert.ok(f.records.every(op => op.operationId !== a.answer.operationId));
 f.events['bdfz:session-invalidated']();
 f.service.scope = 'synthetic-owner-a';
 assert.throws(() => f.api.capture(payload(), 'still pending'));
 await f.api.retryStorage();
 assert.deepEqual(f.records[3], structuredClone(a.answer));
 assert.equal(f.api.pendingCount(), 0);
 assert.equal(calls, 1);
});
