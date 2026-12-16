'use strict';
const http=require('node:http'), fs=require('node:fs'), path=require('node:path');
const nodemailer=require('nodemailer');
const RECIPIENT='wft2@wifinetech.co.kr';
function createApp({env=process.env, transport}={}) {
 const root=__dirname, origins=new Set((env.SITE_ORIGIN||'').split(',').map(x=>x.trim()).filter(Boolean));
 const ready=!!(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && origins.size);
 const mail=transport || (ready ? nodemailer.createTransport({host:env.SMTP_HOST,port:465,secure:true,auth:{user:env.SMTP_USER,pass:env.SMTP_PASS},tls:{minVersion:'TLSv1.2',rejectUnauthorized:true},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000,disableFileAccess:true,disableUrlAccess:true,logger:false,debug:false}) : null);
 const limits=new Map(); let busy=0;
 function allowed(key,max,ms){const now=Date.now();for(const [k,v] of limits)if(v.until<=now)limits.delete(k);const v=limits.get(key)||{count:0,until:now+ms};v.count++;limits.set(key,v);return v.count<=max;}
 function json(res,status,obj){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}
 return http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  let url;try{url=new URL(req.url,'http://localhost');}catch{return json(res,400,{ok:false});}
  if(url.pathname==='/api/inquiry-status' && req.method==='GET') return json(res,200,{ready});
  if(url.pathname==='/api/inquiry') {
   if(req.method!=='POST')return json(res,405,{ok:false});
   if(!ready)return json(res,503,{ok:false});
   if(!origins.has(req.headers.origin))return json(res,403,{ok:false});
   if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{ok:false});
   // Do not trust client-supplied forwarding headers. Shared proxy limits are conservative.
   if(!allowed('ip:'+req.socket.remoteAddress,30,600000)||!allowed('global',100,3600000)||busy>=3)return json(res,429,{ok:false});
   let chunks=[], bytes=0, data;
   try{for await(const chunk of req){bytes+=chunk.length;if(bytes>20000){json(res,413,{ok:false});return;}chunks.push(chunk);}data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return json(res,400,{ok:false});}
   if(!data||typeof data!=='object'||Array.isArray(data))return json(res,400,{ok:false});
   const fields={name:100,company:200,email:254,phone:80,category:100,subject:200,message:2000,branch:20,_gotcha:200};
   for(const [k,max] of Object.entries(fields))if(data[k]!==undefined&&(typeof data[k]!=='string'||data[k].length>max))return json(res,400,{ok:false});
   if(data._gotcha)return json(res,400,{ok:false});
   const val=k=>(data[k]||'').trim();
   if(!val('name')||!val('message')||!['CHEONGJU','YESAN'].includes(val('branch'))||! /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(val('email')))return json(res,400,{ok:false});
   if(['name','company','email','phone','subject','category'].some(k=>/[\r\n\x00]/.test(val(k))))return json(res,400,{ok:false});
   if(!allowed('email:'+val('email').toLowerCase(),5,600000))return json(res,429,{ok:false});
   busy++;
   try {
    const labels={name:'성함',company:'회사명',email:'이메일',phone:'연락처',category:'문의 분야',message:'문의 내용'};
    const result=await mail.sendMail({from:{name:'와이파인텍 홈페이지',address:RECIPIENT},to:RECIPIENT,replyTo:val('email'),subject:'[홈페이지 문의 / '+val('branch')+'] '+(val('subject')||val('category')||'기술문의'),text:Object.entries(labels).map(([k,label])=>label+': '+val(k)).join('\n\n'),disableFileAccess:true,disableUrlAccess:true});
    if(!result.accepted?.some(x=>String(x).toLowerCase()===RECIPIENT))throw new Error('not accepted');
    json(res,200,{ok:true});
   }catch(e){
    const groups = new Map([
     ['EAUTH','M01'],['ETIMEDOUT','M02'],['ECONNECTION','M03'],['EDNS','M04'],
     ['ESOCKET','M05'],['ETLS','M05'],['EENVELOPE','M06'],['EMESSAGE','M07']
    ]);
    const ref = groups.get(e?.code) || 'M99';
    // Log only allowlisted SMTP diagnostic fields, never raw responses, message data or credentials.
    const smtpCode = Number.isInteger(e?.responseCode) && e.responseCode >= 100 && e.responseCode <= 599 ? e.responseCode : null;
    const command = ['AUTH','AUTH LOGIN','AUTH PLAIN','AUTH CRAM-MD5','AUTH XOAUTH2','CONN','EHLO','HELO','STARTTLS','MAIL FROM','RCPT TO','DATA'].includes(e?.command) ? e.command : null;
    console.error('Inquiry delivery failed:',JSON.stringify({ref,smtpCode,command,at:new Date().toISOString()}));
    json(res,502,{ok:false,ref});
   }finally{busy--;}
   return;
  }
  if(!['GET','HEAD'].includes(req.method))return json(res,405,{ok:false});
  let name;try{name=decodeURIComponent(url.pathname);}catch{return json(res,400,{ok:false});}
  if(name==='/')name='/index.html';
  // Serve only existing website assets. Never expose server code, env files or packages.
  if(!(/^\/[a-zA-Z0-9_-]+\.html$/.test(name)||/^\/assets\/[a-zA-Z0-9_./ -]+$/.test(name))||name.split('/').some(x=>x.startsWith('.')))return json(res,404,{ok:false});
  const file=path.join(root,name), ext=path.extname(file).toLowerCase();
  const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.mp4':'video/mp4','.ico':'image/x-icon','.pdf':'application/pdf'};
  if(!types[ext])return json(res,404,{ok:false});
  let stat;try{stat=await fs.promises.stat(file);if(!stat.isFile())throw Error();}catch{return json(res,404,{ok:false});}
  res.setHeader('Content-Type',types[ext]);res.setHeader('Cache-Control',ext==='.html'?'no-cache':'public, max-age=3600');res.setHeader('Accept-Ranges','bytes');
  let start=0,end=stat.size-1;
  if(req.headers.range){const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);if(!m)return res.writeHead(416).end();start=Number(m[1]);end=m[2]?Number(m[2]):end;if(start>end||end>=stat.size){res.setHeader('Content-Range','bytes */'+stat.size);return res.writeHead(416).end();}res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${stat.size}`);}
  res.setHeader('Content-Length',end-start+1);if(req.method==='HEAD')return res.end();const stream=fs.createReadStream(file,{start,end});stream.on('error',()=>res.destroy());stream.pipe(res);
 });
}
module.exports={createApp};
if(require.main===module){const server=createApp();server.requestTimeout=30000;server.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>console.log('Wifinetech server started'));}
