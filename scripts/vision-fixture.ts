import {deflateSync} from 'node:zlib';
/** A test-only image with no labels or metadata: red triangle at left, blue circle at right. */
export function visionFixture():Buffer {
 const w=320,h=200;const pixels=Buffer.alloc((w*3+1)*h,255);
 for(let y=0;y<h;y++){pixels[y*(w*3+1)]=0;for(let x=0;x<w;x++){
  const triangle=y>=40&&y<=160&&Math.abs(x-80)<=(y-40)*.5,circle=(x-238)**2+(y-105)**2<50**2;
  const i=y*(w*3+1)+1+x*3;if(triangle){pixels[i]=224;pixels[i+1]=25;pixels[i+2]=36;}else if(circle){pixels[i]=28;pixels[i+1]=79;pixels[i+2]=219;}
 }}
 const crc=(buf:Buffer)=>{let c=0xffffffff;for(const byte of buf){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
 const chunk=(type:string,data:Buffer)=>{const b=Buffer.concat([Buffer.from(type),data]),size=Buffer.alloc(4),sum=Buffer.alloc(4);size.writeUInt32BE(data.length);sum.writeUInt32BE(crc(b));return Buffer.concat([size,b,sum]);};
 const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
