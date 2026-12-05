import {pathToFileURL} from 'node:url';
import {installPiUiPhaseBridge} from './pi-ui-phase-bridge.mjs';
const parent=process.ppid;
const cli=process.argv[2];
if(!cli)throw new Error('Pi CLI path missing');
installPiUiPhaseBridge(cli);
// Guard the native process against an unexpectedly lost host, without changing its agent loop.
setInterval(()=>{if(process.ppid!==parent){try{process.kill(-process.pid,'SIGTERM');}catch{process.exit(1);}}},500).unref();
process.argv=[process.execPath,cli,...process.argv.slice(3)];
await import(pathToFileURL(cli).href);
