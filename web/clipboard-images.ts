export function clipboardImages(data:DataTransfer|null):File[]{
 if(!data)return [];
 const images=Array.from(data.items||[]).filter(i=>i.kind==='file'&&i.type.startsWith('image/')).map(i=>i.getAsFile()).filter((f):f is File=>!!f);
 // Some paste sources expose only files. Prefer items so a browser exposing
 // both representations never uploads the same clipboard image twice.
 return images.length?images:Array.from(data.files||[]).filter(f=>f.type.startsWith('image/'));
}
