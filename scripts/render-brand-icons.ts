/** Rasterize our checked-in vector for browser/PWA and Tauri packaging. */
import {chromium} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const root=resolve(import.meta.dirname,'..'),svg=readFileSync(join(root,'public/icon.svg'),'utf8');
const browser=await chromium.launch({channel:process.platform==='darwin'?'chrome':undefined,headless:true});
try{
 const page=await browser.newPage({viewport:{width:512,height:512},deviceScaleFactor:1});
 await page.setContent('<html><head><style>html,body{margin:0;width:100%;height:100%;background:transparent}svg{display:block;width:100%;height:100%}</style></head><body>'+svg+'</body></html>');
 for(const size of [180,192,512]){await page.setViewportSize({width:size,height:size});await page.screenshot({path:join(root,`public/icon-${size}.png`),omitBackground:true});console.log(`Updated icon-${size}.png`);}
}finally{await browser.close();}
