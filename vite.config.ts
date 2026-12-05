import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
const swVersion=createHash('sha256').update(readFileSync(new URL('./public/sw.js',import.meta.url))).digest('hex').slice(0,16);
export default defineConfig({plugins:[react()],define:{'import.meta.env.VITE_SW_VERSION':JSON.stringify(swVersion)},build:{outDir:'dist/web',emptyOutDir:false,chunkSizeWarningLimit:650},server:{host:'127.0.0.1',proxy:{'/api':'http://127.0.0.1:4317'}}});
