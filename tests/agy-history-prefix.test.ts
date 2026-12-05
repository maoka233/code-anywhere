import test from 'node:test';
import assert from 'node:assert/strict';
import {agyLegacyForkPrefix} from '../server/agy-history-prefix.js';
import {nativeAgyFingerprint,type NativeAgyStep,type NativeAgyTrajectory} from '../server/agy-native-history.js';

const ROOT='03ea11b5-a2e6-57ec-a4c4-9a68c14c3e8b';
const SOURCE='0c45b11d-35fa-5639-8d81-1e103d7d4284';
const OTHER='440d8369-4fb7-5cbd-a697-1357b25d6894';
const DONE='CORTEX_STEP_STATUS_DONE',CLEARED='CORTEX_STEP_STATUS_CLEARED';
const created='2026-11-29T01:00:00.000Z',completed='2026-11-29T01:00:01.000Z',bookend='2026-11-29T01:00:02.000Z';
function metadata(index:number){
 return {createdAt:created,completedAt:completed,executionId:'execution-'+index,
  sourceTrajectoryStepInfo:{cascadeId:SOURCE,stepIndex:index},
  internalMetadata:{statusTransitions:[{updatedStatus:'CORTEX_STEP_STATUS_RUNNING',timestamp:created}],detail:{retained:'stable',omitted:'historical'}},
  historicalOnly:'archived'};
}
function steps():NativeAgyStep[]{
 return [
  {type:'CORTEX_STEP_TYPE_USER_INPUT',status:DONE,metadata:metadata(0),userInput:{items:[{text:'Inspect this image'},{media:{mimeType:'image/png',inlineData:'fixture-image-bytes'}},{text:'Preserve its order'}],annotation:'historical'}},
  {type:'CORTEX_STEP_TYPE_AGENT_RESPONSE',status:DONE,metadata:metadata(1),agentResponse:{text:'The saved response',details:{retained:7,omitted:true},parts:[{kind:'text',value:'one',old:1},{kind:'text',value:'two',old:2}]},historicalOnly:{value:'kept in archive'}}
 ];
}
function trajectory(items:NativeAgyStep[],id=ROOT):NativeAgyTrajectory{return {id,steps:structuredClone(items),status:'CASCADE_RUN_STATUS_IDLE',fingerprint:nativeAgyFingerprint(items)};}
function exact(){
 const original=steps(),legacy=trajectory(original),canonical=trajectory([...original,{type:'CORTEX_STEP_TYPE_AGENT_RESPONSE',status:DONE,agentResponse:{text:'Later independent continuation'}}]);
 return {legacy,canonical};
}
function cleared(){
 const pair=exact();
 for(const step of pair.canonical.steps.slice(0,2)){
  step.status=CLEARED;
  if(step.type!=='CORTEX_STEP_TYPE_USER_INPUT')step.type='CORTEX_STEP_TYPE_GENERIC';
  delete step.metadata!.historicalOnly;
  delete step.metadata!.internalMetadata.detail.omitted;
  if(step.userInput)delete step.userInput.annotation;
  if(step.agentResponse){delete step.agentResponse.details.omitted;step.agentResponse.parts=step.agentResponse.parts.map((p:any)=>({kind:p.kind,value:p.value}));}
  delete step.historicalOnly;
 }
 pair.canonical.fingerprint=nativeAgyFingerprint(pair.canonical.steps);
 return pair;
}
type Pair=ReturnType<typeof exact>;
function check(pair:Pair){pair.legacy.fingerprint=nativeAgyFingerprint(pair.legacy.steps);pair.canonical.fingerprint=nativeAgyFingerprint(pair.canonical.steps);return agyLegacyForkPrefix(pair.legacy,pair.canonical);}
function rejects(name:string,mutate:(pair:Pair)=>void,fixture=cleared){test(name,()=>{const pair=fixture();mutate(pair);assert.equal(check(pair),undefined);});}

test('exact full-payload prefix returns its original fingerprints and prefix length without mutating either history',()=>{
 const pair=exact(),before=structuredClone(pair),proof=agyLegacyForkPrefix(pair.legacy,pair.canonical);
 assert.deepEqual(proof,{kind:'exact-prefix',steps:2,clearedSteps:0,legacyFingerprint:pair.legacy.fingerprint,canonicalFingerprint:pair.canonical.fingerprint});
 assert.deepEqual(pair,before);
});
test('CLEARED projection accepts only retained identity and nested payload values from the archived prefix',()=>{
 const pair=cleared(),before=structuredClone(pair),proof=agyLegacyForkPrefix(pair.legacy,pair.canonical);
 assert.equal(proof?.kind,'native-cleared-prefix');assert.equal(proof?.steps,2);assert.equal(proof?.clearedSteps,2);assert.deepEqual(pair,before);
});
test('object field order does not change an exact prefix or ordered user media identity',()=>{
 const pair=cleared(),input=pair.canonical.steps[0].userInput!;
 input.items[1]={media:{inlineData:'fixture-image-bytes',mimeType:'image/png'}};
 assert.equal(check(pair)?.kind,'native-cleared-prefix');
});

for(const [name,mutate] of [
 ['changed user text',(s:NativeAgyStep)=>{s.userInput!.items[0].text='A different request';}],
 ['removed user image',(s:NativeAgyStep)=>{s.userInput!.items.splice(1,1);}],
 ['reordered user items',(s:NativeAgyStep)=>{s.userInput!.items.reverse();}],
 ['changed image bytes',(s:NativeAgyStep)=>{s.userInput!.items[1].media.inlineData='different-bytes';}],
 ['changed image MIME',(s:NativeAgyStep)=>{s.userInput!.items[1].media.mimeType='image/jpeg';}],
 ['reduced image object',(s:NativeAgyStep)=>{delete s.userInput!.items[1].media.inlineData;}],
 ['generic replacement of user input',(s:NativeAgyStep)=>{s.type='CORTEX_STEP_TYPE_GENERIC';}]
] as const)rejects('prefix rejects '+name,p=>mutate(p.canonical.steps[0]));

for(const [name,mutate] of [
 ['a new payload field',(s:NativeAgyStep)=>{s.unrelated='new';}],
 ['a new nested payload value',(s:NativeAgyStep)=>{s.agentResponse.details.retained=8;}],
 ['a new metadata field',(s:NativeAgyStep)=>{s.metadata!.newField='unseen';}],
 ['different createdAt',(s:NativeAgyStep)=>{s.metadata!.createdAt='2026-11-29T00:59:59.000Z';}],
 ['different executionId',(s:NativeAgyStep)=>{s.metadata!.executionId='foreign-execution';}],
 ['missing executionId',(s:NativeAgyStep)=>{delete s.metadata!.executionId;}],
 ['different source cascade',(s:NativeAgyStep)=>{s.metadata!.sourceTrajectoryStepInfo.cascadeId=OTHER;}],
 ['different source step index',(s:NativeAgyStep)=>{s.metadata!.sourceTrajectoryStepInfo.stepIndex=9;}],
 ['missing source identity',(s:NativeAgyStep)=>{delete s.metadata!.sourceTrajectoryStepInfo;}],
 ['a shorter retained payload array',(s:NativeAgyStep)=>{s.agentResponse.parts.pop();}],
 ['reordered retained payload array',(s:NativeAgyStep)=>{s.agentResponse.parts.reverse();}],
 ['a non-generic changed type',(s:NativeAgyStep)=>{s.type='CORTEX_STEP_TYPE_CODE_ACTION';}],
 ['GENERIC without CLEARED status',(s:NativeAgyStep)=>{s.status=DONE;}],
 ['a RUNNING canonical step',(s:NativeAgyStep)=>{s.status='CORTEX_STEP_STATUS_RUNNING';}]
] as const)rejects('CLEARED prefix rejects '+name,p=>mutate(p.canonical.steps[1]));

for(const field of ['createdAt','executionId','sourceTrajectoryStepInfo'] as const)
 rejects('exact payload cannot bypass a changed '+field+' identity',pair=>{
  const meta=pair.canonical.steps[1].metadata!;
  if(field==='sourceTrajectoryStepInfo')meta[field]={cascadeId:OTHER,stepIndex:1};else meta[field]='different';
 },exact);

test('one exact old transition prefix followed by the same DONE bookend allows monotonic completion',()=>{
 const pair=cleared(),meta=pair.canonical.steps[1].metadata!;
 meta.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:bookend});meta.completedAt='2026-11-29T01:00:01.500Z';
 assert.equal(check(pair)?.kind,'native-cleared-prefix');
});
test('a terminal bookend permits an unchanged completion timestamp',()=>{
 const pair=cleared();pair.canonical.steps[1].metadata!.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:bookend});
 assert.equal(check(pair)?.kind,'native-cleared-prefix');
});
for(const [name,mutate] of [
 ['a new RUNNING transition',(meta:any)=>{meta.internalMetadata.statusTransitions.push({updatedStatus:'CORTEX_STEP_STATUS_RUNNING',timestamp:bookend});}],
 ['a different terminal status',(meta:any)=>{meta.internalMetadata.statusTransitions.push({updatedStatus:'CORTEX_STEP_STATUS_ERROR',timestamp:bookend});}],
 ['an altered old transition',(meta:any)=>{meta.internalMetadata.statusTransitions[0].timestamp=completed;meta.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:bookend});}],
 ['two appended transitions',(meta:any)=>{meta.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:completed},{updatedStatus:DONE,timestamp:bookend});}],
 ['a backwards transition timestamp',(meta:any)=>{meta.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:'2026-11-28T23:00:00.000Z'});}],
 ['a backwards completedAt',(meta:any)=>{meta.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:bookend});meta.completedAt=created;}],
 ['completedAt after the terminal bookend',(meta:any)=>{meta.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:bookend});meta.completedAt='2026-11-29T01:00:03.000Z';}],
 ['completedAt changed without a new bookend',(meta:any)=>{meta.completedAt=bookend;}],
 ['invalid terminal timestamps',(meta:any)=>{meta.internalMetadata.statusTransitions.push({updatedStatus:DONE,timestamp:'invalid'});}]
] as const)rejects('native lifecycle rejects '+name,p=>mutate(p.canonical.steps[1].metadata!));

rejects('legacy history must be IDLE',p=>{p.legacy.status='CASCADE_RUN_STATUS_RUNNING';});
rejects('canonical history must be IDLE',p=>{p.canonical.status='CASCADE_RUN_STATUS_RUNNING';});
rejects('the canonical root must be the same original native ID',p=>{p.canonical.id=OTHER;});
rejects('the native root ID must be a UUID',p=>{p.canonical.id=p.legacy.id='not-a-native-id';});
rejects('a longer legacy history cannot be a canonical prefix',p=>{p.canonical.steps=p.canonical.steps.slice(0,1);});
rejects('an empty legacy history cannot justify a migration',p=>{p.legacy.steps=[];});
rejects('a legacy RUNNING step is not eligible for cleared-history migration',p=>{p.legacy.steps[1].status='CORTEX_STEP_STATUS_RUNNING';});
rejects('a CLEARED step needs a valid native source UUID',p=>{p.legacy.steps[1].metadata!.sourceTrajectoryStepInfo.cascadeId='invalid';p.canonical.steps[1].metadata!.sourceTrajectoryStepInfo.cascadeId='invalid';});
rejects('a CLEARED step needs a nonnegative source step index',p=>{p.legacy.steps[1].metadata!.sourceTrajectoryStepInfo.stepIndex=-1;p.canonical.steps[1].metadata!.sourceTrajectoryStepInfo.stepIndex=-1;});
