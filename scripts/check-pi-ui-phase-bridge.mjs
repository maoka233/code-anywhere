import {fileURLToPath} from 'node:url';
import {verifyPiUiPhaseBridge} from './pi-ui-phase-bridge.mjs';
const cli=fileURLToPath(new URL('../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',import.meta.url));
const verified=verifyPiUiPhaseBridge(cli);
console.log(`Pi ${verified.version}: ${verified.modules.length} UI phase metadata bridge targets verified; dependency files unchanged.`);
