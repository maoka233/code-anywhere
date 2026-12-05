import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {root,readPiVersion} from '../server/config.js';
import {phaseBridgeRules,transformPhaseSource,verifyPiUiPhaseBridge} from '../scripts/pi-ui-phase-bridge.mjs';

const cli=join(root,'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js');
const verified=verifyPiUiPhaseBridge(cli);
const serializer=verified.modules.find(m=>m.file==='chunk-CMRUVXTE.js')!;
function decodeFunction(source:string){
  const start=source.indexOf('function toJsonAssistantMessageEvent(event){');
  const end=source.indexOf('function toJsonEvent(event){',start);
  assert.ok(start>=0&&end>start);
  // Execute only this explicitly bounded dependency serializer, not its CLI.
  return new Function('return ('+source.slice(start,end)+')')() as (e:any)=>any;
}
const original=decodeFunction(serializer.source),fixed=decodeFunction(serializer.transformed);

test('phase bridge verifies both pinned original dependency files without a disk patch',()=>{
  assert.equal(verified.version,'0.86.1');assert.equal(verified.modules.length,2);
  for(const module of verified.modules){const actual=readFileSync(new URL(module.url),'utf8');assert.equal(actual,module.source);const rule=phaseBridgeRules.find(r=>r.file===module.file)!;assert.equal(createHash('sha256').update(actual).digest('hex'),rule.sha256);assert.notEqual(module.transformed,actual);}
});
test('original RPC drops text signature; repaired RPC carries it on start, delta and end only',()=>{
  const textSignature=JSON.stringify({v:1,id:'msg_fixture',phase:'commentary'});
  for(const type of ['text_start','text_delta','text_end']){
    const event={type,contentIndex:0,delta:'delta',content:'content',partial:{role:'assistant',content:[{type:'text',text:'message',textSignature}]}};
    const raw=JSON.stringify(event);assert.equal(original(event).textSignature,undefined);
    const output=fixed(event);assert.equal(output.textSignature,textSignature);assert.equal(output.partial,undefined);assert.equal(JSON.stringify(event),raw);
    const {textSignature:_signature,...unchanged}=output;assert.deepEqual(unchanged,original(event));
  }
});
test('bridge leaves native thinking deltas and opaque reasoning signatures alone',()=>{
  const e={type:'thinking_delta',contentIndex:0,delta:'summary',partial:{content:[{type:'thinking',thinking:'summary',thinkingSignature:'encrypted-private-fixture'}]}};
  assert.deepEqual(fixed(e),original(e));assert.ok(!JSON.stringify(fixed(e)).includes('encrypted-private-fixture'));
});
test('bridge preserves the exact native toolcall serialization',()=>{
  const e={type:'toolcall_start',contentIndex:0,partial:{content:[{type:'toolCall',id:'call1',name:'read',arguments:{path:'example'}}]}};
  assert.deepEqual(fixed(e),original(e));
});
test('phase bridge refuses modified source and unknown target instead of guessing replacements',()=>{
  assert.throws(()=>transformPhaseSource(serializer.source+'\n',serializer.file),/source mismatch/);
  assert.throws(()=>transformPhaseSource(serializer.source,'other.js'),/Unknown/);
});
test('Responses bridge retains item phase when the text block is created, not just at the end',()=>{
  const module=verified.modules.find(m=>m.file==='chunk-WIUZI2CJ.js')!;
  assert.ok(module.transformed.includes('textSignature:encodeTextSignatureV1(item.id,item.phase??void 0)'));
  const rule=phaseBridgeRules.find(r=>r.file===module.file)!;
  assert.equal(module.transformed.replace(rule.replacement,rule.old),module.source);
});
test('upgraded Pi bundles adapt across new chunk filenames and native upstream textSignature support while rejecting incompatible rewrites',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pa-pi-upgrade-'));
  try{
    const responsesModule=verified.modules.find(m=>m.file==='chunk-WIUZI2CJ.js')!;
    const makePkg=(name:string,version:string,chunks:Record<string,string>)=>{
      const base=join(dir,name),bundle=join(base,'dist/bundle'),chunkDir=join(bundle,'chunks');
      mkdirSync(chunkDir,{recursive:true});
      writeFileSync(join(base,'package.json'),JSON.stringify({name:'@earendil-works/pi-coding-agent',version,type:'module'}));
      const cliFile=join(bundle,'cli.js');writeFileSync(cliFile,'export const cli=true;\n');
      for(const [k,v] of Object.entries(chunks))writeFileSync(join(chunkDir,k),v);
      return cliFile;
    };
    const rehashed=makePkg('rehashed','0.87.0',{'chunk-AAA111.js':responsesModule.source+'\n// new build comment\n','chunk-BBB222.js':serializer.source+'\n// new build comment\n'});
    const out1=verifyPiUiPhaseBridge(rehashed);
    assert.equal(out1.version,'0.87.0');assert.equal(out1.modules.length,2);
    assert.equal(readPiVersion({piCli:rehashed}),'0.87.0');

    const nativeFixed=makePkg('native','0.88.0',{'chunk-NATIVE1.js':responsesModule.transformed,'chunk-NATIVE2.js':serializer.transformed});
    const out2=verifyPiUiPhaseBridge(nativeFixed);
    assert.equal(out2.version,'0.88.0');assert.equal(out2.modules.length,0,'no runtime patch needed when upstream Pi already preserves textSignature');

    const incompatible=makePkg('broken','0.89.0',{'chunk-BAD1.js':'// responses anchor missing\n','chunk-BAD2.js':serializer.source});
    assert.throws(()=>verifyPiUiPhaseBridge(incompatible),/Responses anchor changed/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
