import { Store } from './store.js';
import { loadConfig } from './config.js';
import { newPairCode } from './auth.js';
const config=loadConfig(),store=new Store(config.dataDir);
try{const result=newPairCode(store,config);console.log(result.url);}finally{store.close();}
