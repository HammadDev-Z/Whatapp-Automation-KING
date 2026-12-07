'use strict';
const path=require('node:path');
const qrcode=require('qrcode-terminal');
const {Client,LocalAuth}=require('whatsapp-web.js');
const {createCalculationHandler}=require('../commands/calculation-handler');
function createWhatsAppBot({clientId,messageHandler,state,logger,reconnectDelayMs,calculateAdminGroupId,calculationRepository,isAdmin,currencyBroadcastGroupId,broadcastDelayMinSeconds,broadcastDelayMaxSeconds}){
 const client=new Client({authStrategy:new LocalAuth({clientId,dataPath:path.join(process.cwd(),'.wwebjs_auth')}),authTimeoutMs:120000,puppeteer:{headless:true,executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage']}});
 let reconnectTimer=null;let initializing=false;let stopping=false;
 async function initialize(){if(initializing||stopping)return;initializing=true;try{await client.initialize();}catch(error){logger.error('WhatsApp initialization failed',{error});scheduleReconnect();}finally{initializing=false;}}
 // A 'disconnected'/'auth_failure' event can be a transient blip during the
 // pairing handshake that self-heals to 'ready' before this timer fires -
 // re-initializing on the same Client in that case races a brand new
 // puppeteer/browser launch against the one already running, which always
 // loses with "browser already running for ... userDataDir" and keeps
 // retrying forever. Skip the reconnect entirely if we're ready again by now.
 function scheduleReconnect(){if(stopping||reconnectTimer)return;reconnectTimer=setTimeout(()=>{reconnectTimer=null;if(state.ready)return;initialize();},reconnectDelayMs);}
 // whatsapp-web.js can go silently stale (the Puppeteer/Chromium page hangs
 // or loses its connection to WhatsApp's servers) without ever emitting
 // 'disconnected', leaving state.ready stuck true with nothing to trigger a
 // reconnect. A cheap periodic round-trip catches that and restarts the
 // process - restart: unless-stopped then brings up a clean container,
 // same as the manual `docker restart` that was already the fix by hand.
 const HEALTH_CHECK_INTERVAL_MS=5*60*1000;const HEALTH_CHECK_TIMEOUT_MS=20*1000;
 const healthCheckTimer=setInterval(async()=>{
  if(!state.ready||stopping)return;
  try{
   const result=await Promise.race([client.getState(),new Promise((_resolve,reject)=>setTimeout(()=>reject(new Error('getState timed out')),HEALTH_CHECK_TIMEOUT_MS))]);
   if(result!=='CONNECTED')throw new Error(`Unexpected WhatsApp state: ${result}`);
  }catch(error){
   logger.error('WhatsApp health check failed - the session is stuck; restarting the process',{error});
   process.exit(1);
  }
 },HEALTH_CHECK_INTERVAL_MS);
 healthCheckTimer.unref();
 client.on('qr',qr=>{logger.info('WhatsApp QR code received');qrcode.generate(qr,{small:true});});
 client.on('authenticated',()=>{state.authenticated=true;logger.info('WhatsApp authenticated');});
 client.on('ready',()=>{state.ready=true;state.authenticated=true;logger.info('WhatsApp client ready');});
 client.on('auth_failure',message=>{state.ready=false;state.authenticated=false;logger.error('WhatsApp authentication failure',{reason:String(message).slice(0,300)});scheduleReconnect();});
 client.on('disconnected',reason=>{state.ready=false;state.authenticated=false;logger.warn('WhatsApp disconnected',{reason:String(reason).slice(0,300)});scheduleReconnect();});
 client.on('message',messageHandler);
 client.on('message',createCalculationHandler({logger,client,adminGroupId:calculateAdminGroupId,calculationRepository,isAdmin,currencyBroadcastGroupId,broadcastDelayMinSeconds,broadcastDelayMaxSeconds}));
 return {client,initialize,async stop(){stopping=true;if(reconnectTimer)clearTimeout(reconnectTimer);clearInterval(healthCheckTimer);try{await client.destroy();}catch(error){logger.warn('WhatsApp shutdown error',{error});}}};
}
module.exports={createWhatsAppBot};
