// Optional, temporary localhost listener for one support session.
// No proxy, no storage and no client-provided strings in output.
import {createServer} from 'node:http';

const names=['browIn','browOut','smileIn','smileOut','jawIn','jawOut','speechPeak','speechMean','tracked','frames'];
let previous=0;
const server=createServer((req,res)=>{
  const reject=()=>{res.writeHead(400);res.end();};
  if(req.headers.host!=='127.0.0.1:8799'||req.headers.origin!=='http://127.0.0.1:5176'||req.url!=='/metrics')return reject();
  res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
  res.setHeader('Cache-Control','no-store');
  if(req.method==='OPTIONS'){
    res.setHeader('Access-Control-Allow-Headers','content-type');
    res.setHeader('Access-Control-Allow-Methods','POST');
    res.writeHead(204);res.end();return;
  }
  if(req.method!=='POST'||req.headers['content-type']!=='application/json'||!(Number(req.headers['content-length'])<=512))return reject();
  let data='';
  req.on('data',chunk=>{data+=chunk;});
  req.on('end',()=>{
    try{
      const stats=JSON.parse(data);
      if(Object.keys(stats).length!==names.length||!names.every(k=>Number.isInteger(stats[k])&&stats[k]>=0&&stats[k]<=100))return reject();
      if(Date.now()-previous>600){
        console.log(names.map(k=>stats[k]).join(' '));
        previous=Date.now();
      }
      res.writeHead(204);res.end();
    }catch{reject();}
  });
});
server.listen(8799,'127.0.0.1',()=>console.log('One-second peaks (0–100). '+names.join(' ')));
setTimeout(()=>server.close(),20*60*1000).unref();
