"use strict";
const express=require("express");
const mongoose=require("mongoose");
const crypto=require("node:crypto");
const http=require("node:http");
const path=require("node:path");
const {fork}=require("node:child_process");
const FAM_ORIGIN="https://fampay-api-7msf.onrender.com";
const tokenPattern=/^\d{5,20}:[A-Za-z0-9_-]{20,}$/;
function fail(message,status=400){const e=new Error(message);e.status=status;throw e}
function paise(value){const s=String(value??"").trim();if(!/^\d+(?:\.\d{1,2})?$/.test(s))return null;const n=Math.round(Number(s)*100);return Number.isSafeInteger(n)&&n>0&&n<=10000000?n:null}
function verifyMaker(raw,token,now=Date.now()){
  const p=new URLSearchParams(raw||"");const h=p.get("hash");p.delete("hash");
  if(!/^[a-f0-9]{64}$/i.test(h||"")||new Set([...p.keys()]).size!==[...p.keys()].length)fail("Open this page from Maker again.",401);
  const key=crypto.createHmac("sha256","WebAppData").update(token).digest();
  const expected=crypto.createHmac("sha256",key).update([...p.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+"="+v).join("\n")).digest();
  const age=now/1000-Number(p.get("auth_date"));
  if(!crypto.timingSafeEqual(expected,Buffer.from(h,"hex"))||!Number.isFinite(age)||age<-60||age>3600)fail("Open this page from Maker again.",401);
  let user;try{user=JSON.parse(p.get("user"))}catch{fail("Invalid Telegram identity.",401)}
  if(!user||!Number.isSafeInteger(user.id)||user.id<=0)fail("Invalid Telegram identity.",401);
  return String(user.id);
}
function verifyWebsiteLogin(body,token,now=Date.now()){
  if(!body||typeof body!=="object"||Array.isArray(body))fail("Invalid login.",401);
  const allowed=new Set(["id","first_name","last_name","username","photo_url","auth_date","hash"]);
  const entries=Object.entries(body);
  if(entries.some(([k,v])=>!allowed.has(k)||!["string","number"].includes(typeof v)||String(v).length>2048))fail("Invalid login.",401);
  const h=String(body.hash||""),id=String(body.id||""),age=now/1000-Number(body.auth_date);
  if(!/^[a-f0-9]{64}$/i.test(h)||!/^\d{1,20}$/.test(id)||!Number.isFinite(age)||age< -30||age>300)fail("Telegram login expired or invalid.",401);
  const key=crypto.createHash("sha256").update(token).digest();
  const check=entries.filter(([k])=>k!=="hash").sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+"="+v).join("\n");
  const expected=crypto.createHmac("sha256",key).update(check).digest();
  if(!crypto.timingSafeEqual(expected,Buffer.from(h,"hex")))fail("Invalid login signature.",401);
  return id;
}
function newWebsiteSession(owner,key,now=Date.now()){
  const value=Buffer.from(JSON.stringify({owner,exp:now+3600000,nonce:crypto.randomBytes(18).toString("hex")})).toString("base64url");
  return value+"."+crypto.createHmac("sha256",key).update("maker-website-session:"+value).digest("hex");
}
function verifyWebsiteSession(cookie,key,now=Date.now()){
  const match=String(cookie||"").match(/(?:^|;\s*)maker_session=([A-Za-z0-9_-]+)\.([a-f0-9]{64})(?:;|$)/);
  if(!match)fail("Sign in with Telegram on the website.",401);
  const expected=crypto.createHmac("sha256",key).update("maker-website-session:"+match[1]).digest();
  if(!crypto.timingSafeEqual(expected,Buffer.from(match[2],"hex")))fail("Invalid session.",401);
  let p;try{p=JSON.parse(Buffer.from(match[1],"base64url").toString("utf8"))}catch{fail("Invalid session.",401)}
  if(!/^\d{1,20}$/.test(String(p?.owner))||!Number.isFinite(p.exp)||p.exp<=now)fail("Session expired. Sign in again.",401);
  return String(p.owner);
}
function encrypt(value,key){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv("aes-256-gcm",key,iv);const body=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]).toString("base64")}
function decrypt(value,key){const b=Buffer.from(value,"base64"),d=crypto.createDecipheriv("aes-256-gcm",key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString("utf8")}
async function requestJson(url,body,headers={}){
  let response,data;
  try{response=await fetch(url,{method:"POST",redirect:"error",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});data=await response.json()}catch{fail("External service temporarily unavailable.",502)}
  return {ok:response.ok,status:response.status,data};
}
async function telegram(token,method,body={}){
  const r=await requestJson("https://api.telegram.org/bot"+token+"/"+method,body);
  if(!r.ok||r.data?.ok!==true)fail("Telegram rejected this request. Check your BotFather token.",400);
  return r.data.result;
}
function mount(app,config){
  const makerToken=process.env.MAKER_BOT_TOKEN||"",famKey=process.env.MAKER_FAMPAY_KEY||"",keyText=process.env.MAKER_ENCRYPTION_KEY||"";
  const maxTenants=Number(process.env.MAKER_MAX_BOTS||"2");
  if(!tokenPattern.test(makerToken)||!famKey||!/^[a-f0-9]{64}$/i.test(keyText)||!Number.isInteger(maxTenants)||maxTenants<1||maxTenants>5)throw new Error("Maker factory configuration incomplete");
  const key=Buffer.from(keyText,"hex"),origin=new URL(config.APP_URL).origin;
  const db=mongoose.connection.useDb("earnpe_maker_registry",{useCache:true});
  const schema=fields=>new mongoose.Schema(fields,{timestamps:true});
  const Settings=db.model("MakerSettings",schema({_id:String,enabled:{type:Boolean,default:false},pricePaise:{type:Number,default:0}}));
  const Order=db.model("MakerOrder",schema({owner:{type:String,index:true},botId:{type:String,index:true},name:String,username:String,tokenEncrypted:String,pricePaise:Number,providerOrder:{type:String,unique:true,sparse:true},qrUrl:String,status:{type:String,index:true},providerReportedUtr:String,utr:{type:String,unique:true,sparse:true},approvedBy:String,reviewedAt:Date}));
  const Tenant=db.model("MakerTenant",schema({_id:String,owner:{type:String,index:true},name:String,username:String,tokenEncrypted:String,passwordEncrypted:String,webhookEncrypted:String,orderId:{type:String,unique:true},status:{type:String,enum:["provisioning","active"],default:"provisioning"}}));
  const workers=new Map();let serial=Promise.resolve();
  function exclusive(fn){const task=serial.then(fn,fn);serial=task.catch(()=>{});return task}
  let initialized;
  async function ready(){await config.connectDB();if(!initialized)initialized=Promise.all([Settings.init(),Order.init(),Tenant.init()]).catch(e=>{initialized=null;throw e});await initialized}
  async function settings(){return Settings.findOneAndUpdate({_id:"global"},{$setOnInsert:{enabled:false,pricePaise:0}},{upsert:true,new:true})}
  function publicOrder(o){return {id:String(o._id),name:o.name,username:o.username,amount:o.pricePaise/100,qrUrl:o.qrUrl,status:o.status,createdAt:o.createdAt,providerOrder:o.providerOrder,providerReportedUtr:o.providerReportedUtr,expiresAt:new Date(new Date(o.createdAt).getTime()+300000),...(o.status==="paid"?{botId:o.botId}:{})}}
  async function startWorker(tenant){
    const id=String(tenant._id);if(workers.has(id))return workers.get(id).promise;
    if(workers.size>=maxTenants)fail("Hosting capacity reached.",503);
    const entry={child:null,promise:null};workers.set(id,entry);
    entry.promise=new Promise((resolve,reject)=>{
      const env={PATH:process.env.PATH||"",NODE_ENV:"production",TENANT_WORKER:"true",TENANT_DB_NAME:"earnpe_tenant_"+id,BOT_TOKEN:decrypt(tenant.tokenEncrypted,key),BOT_USERNAME:tenant.username,BOT_DISPLAY_NAME:tenant.name,MONGO_URI:config.MONGO_URI,ADMIN_PASSWORD:decrypt(tenant.passwordEncrypted,key),ADMIN_TELEGRAM_IDS:tenant.owner,APP_URL:origin+"/bots/"+id,TELEGRAM_WEBHOOK_SECRET:decrypt(tenant.webhookEncrypted,key),SAFE_MODE:"true",AUTO_REGISTER_WEBHOOK:"false"};
      const child=fork(path.join(__dirname,"maker-worker.js"),[],{env,stdio:["ignore","ignore","ignore","ipc"]});entry.child=child;
      let settled=false;const timer=setTimeout(()=>{if(!settled){settled=true;child.kill();reject(new Error("Bot startup timed out"))}},40000);
      child.on("message",msg=>{if(!settled&&msg&&Number.isInteger(msg.port)&&msg.port>0&&msg.port<=65535){settled=true;clearTimeout(timer);resolve(msg.port)}});
      child.on("error",()=>{if(!settled){settled=true;clearTimeout(timer);reject(new Error("Bot startup failed"))}});
      child.on("exit",()=>{if(workers.get(id)===entry)workers.delete(id);if(!settled){settled=true;clearTimeout(timer);reject(new Error("Bot startup failed"))}});
    });try{return await entry.promise}catch(e){workers.delete(id);if(entry.child)entry.child.kill();throw e}
  }
  app.use("/bots/:id",async(req,res)=>{
    try{
      if(!/^\d{5,20}$/.test(req.params.id)||!req.url.startsWith("/")||req.url.startsWith("//"))return res.status(404).send("Bot not found");
      await ready();
      const tenant=await Tenant.findById(req.params.id);
      if(!tenant||tenant.status!=="active")return res.status(404).send("Bot not active");
      const port=await startWorker(tenant);
      const headers={...req.headers,host:"127.0.0.1:"+port};delete headers.connection;delete headers.upgrade;
      const proxy=http.request({host:"127.0.0.1",port,method:req.method,path:req.url,headers},up=>{res.writeHead(up.statusCode,up.headers);up.pipe(res)});
      proxy.setTimeout(90000,()=>proxy.destroy());proxy.on("error",()=>{if(!res.headersSent)res.status(502).json({error:"Bot temporarily unavailable"});else res.end()});req.on("aborted",()=>proxy.destroy());req.pipe(proxy);
    }catch(e){if(!res.headersSent)res.status(e.status||503).json({error:"Bot temporarily unavailable"});else res.end()}
  });
  const router=express.Router({caseSensitive:true,strict:true});
  router.use(express.json({limit:"32kb"}));
  router.use((req,res,next)=>{res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");if(req.method!=="GET"&&req.headers.origin!==origin)return res.status(403).json({error:"Website origin required"});next()});
  router.get("/website-config",(_req,res)=>res.json({username:"RolexAutopayMakerBot",websiteOnly:true}));
  router.post("/login",async(req,res)=>{
    try{
      const owner=verifyWebsiteLogin(req.body,makerToken);
      await ready();
      res.cookie("maker_session",newWebsiteSession(owner,key),{httpOnly:true,secure:true,sameSite:"strict",path:"/api/maker",maxAge:3600000});
      res.json({success:true});
    }catch(e){res.status(e.status||503).json({error:e.status?e.message:"Login temporarily unavailable"})}
  });
  router.post("/logout",(_req,res)=>{res.clearCookie("maker_session",{httpOnly:true,secure:true,sameSite:"strict",path:"/api/maker"});res.json({success:true})});
  router.use(async(req,res,next)=>{try{req.owner=verifyWebsiteSession(req.headers.cookie,key);req.isOwner=config.ADMIN_TELEGRAM_IDS.includes(req.owner);await ready();next()}catch(e){res.status(e.status||503).json({error:e.status?e.message:"Maker unavailable"})}});
  const wrap=fn=>async(req,res)=>{try{await fn(req,res)}catch(e){res.status(e.status||503).json({error:e.status?e.message:"Request could not complete; refresh before retrying"})}};
  const ownerOnly=req=>{if(!req.isOwner)fail("Owner access required.",403)};
  router.get("/settings",wrap(async(req,res)=>{const s=await settings();const count=await Tenant.countDocuments();res.json({enabled:s.enabled,price:s.pricePaise/100,isOwner:req.isOwner,capacity:maxTenants,used:count,reserved:await Order.countDocuments({status:{$in:["pending","review"]}}),automaticApproval:false})}));
  router.post("/settings",wrap(async(req,res)=>{ownerOnly(req);const price=paise(req.body.price);if(price===null||typeof req.body.enabled!=="boolean")fail("Set a positive price and enabled status");await Settings.updateOne({_id:"global"},{$set:{pricePaise:price,enabled:req.body.enabled}},{upsert:true});res.json({success:true})}));
  router.get("/orders",wrap(async(req,res)=>{const filter=req.isOwner&&req.query.admin==="true"?{}:{owner:req.owner};const rows=await Order.find(filter).sort({createdAt:-1}).limit(50).lean();res.json({items:rows.map(publicOrder)})}));
  router.get("/bots",wrap(async(req,res)=>{const rows=await Tenant.find({owner:req.owner,status:"active"}).lean();res.json({items:rows.map(t=>({id:t._id,name:t.name,username:t.username,appUrl:origin+"/bots/"+t._id+"/index.html",adminUrl:origin+"/bots/"+t._id+"/admin.html",adminPassword:decrypt(t.passwordEncrypted,key)}))})}));
  router.post("/orders",wrap(async(req,res)=>exclusive(async()=>{
    const s=await settings();if(!s.enabled||!s.pricePaise)fail("Paid bot creation is disabled.",503);
    const token=typeof req.body.token==="string"?req.body.token.trim():"";if(!tokenPattern.test(token)||token.split(":")[0]===makerToken.split(":")[0]||token.split(":")[0]===config.BOT_TOKEN.split(":")[0])fail("Provide a new customer BotFather token.");
    const me=await telegram(token,"getMe");const botId=String(me.id);
    if(!me.is_bot||!me.username||botId!==token.split(":")[0])fail("Invalid bot identity.");
    if(await Tenant.exists({_id:botId}))fail("This bot already has a hosting account.",409);
    const webhook=await telegram(token,"getWebhookInfo");if(webhook.url)fail("This bot already has a webhook. Remove it from its previous hosting service yourself before continuing.",409);
    const pending=await Order.findOne({botId,status:{$in:["pending","review"]}}).sort({createdAt:-1});
    if(pending){if(pending.owner!==req.owner)fail("A payment order already exists for this bot.",409);return res.json(publicOrder(pending))}
    const used=await Tenant.countDocuments();const reserved=await Order.countDocuments({status:{$in:["pending","review"]}});if(used+reserved>=maxTenants)fail("Hosting slots reserved or full. Do not pay.",409);
    const provider=await requestJson(FAM_ORIGIN+"/fam_create",{amount:s.pricePaise/100},{"X-API-Key":famKey});
    const p=provider.data?.data;if(!provider.ok||provider.data?.status!=="success"||!p?.order_id||paise(p.amount)!==s.pricePaise)fail("Payment provider could not create the correct order.",502);
    const qr=new URL(p.qr_url);if(qr.origin!==FAM_ORIGIN||!qr.pathname.startsWith("/qr_codes/"))fail("Unexpected QR URL.",502);
    const o=await Order.create({owner:req.owner,botId,name:String(me.first_name||me.username).slice(0,128),username:me.username,tokenEncrypted:encrypt(token,key),pricePaise:s.pricePaise,providerOrder:String(p.order_id),qrUrl:qr.href,status:"pending"});res.status(201).json(publicOrder(o))
  })));
  router.post("/orders/:id/verify",wrap(async(req,res)=>{
    const o=await Order.findOne({_id:req.params.id,owner:req.owner});if(!o)fail("Order not found.",404);
    if(o.status!=="pending")return res.json(publicOrder(o));
    const r=await requestJson(FAM_ORIGIN+"/fam_verify",{order_id:o.providerOrder},{"X-API-Key":famKey});
    const d=r.data?.data,utr=String(d?.utr||d?.transaction_id||"");
    if(r.ok&&r.data?.status==="success"&&d?.order_id===o.providerOrder&&paise(d.amount)===o.pricePaise&&/^\d{12}$/.test(utr)){
      // Provider is email-based and cannot by itself establish settlement.
      await Order.updateOne({_id:o._id,status:"pending"},{$set:{status:"review",providerReportedUtr:utr}});
    }
    res.json(publicOrder(await Order.findById(o._id)))
  }));
  router.post("/orders/:id/cancel",wrap(async(req,res)=>exclusive(async()=>{ownerOnly(req);if(req.body.noPaymentConfirmed!==true)fail("Check your bank records and confirm no payment was received.");const o=await Order.findOne({_id:req.params.id,status:"pending"});if(!o)fail("Order cannot be cancelled.",409);if(Date.now()-new Date(o.createdAt).getTime()<360000)fail("Wait until the payment QR has expired before cancelling.",409);await Order.updateOne({_id:o._id,status:"pending"},{$set:{status:"cancelled",reviewedAt:new Date(),approvedBy:req.owner},$unset:{tokenEncrypted:1}});res.json({success:true})})));
  router.post("/orders/:id/approve",wrap(async(req,res)=>exclusive(async()=>{
    ownerOnly(req);const utr=String(req.body.utr||"").trim();if(!/^\d{12}$/.test(utr)||req.body.bankReceiptConfirmed!==true)fail("Confirm a real bank receipt and enter its 12-digit UTR.");
    const o=await Order.findById(req.params.id);if(!o||!["pending","review","provisioning","paid"].includes(o.status))fail("Order unavailable.",404);
    if(o.utr&&o.utr!==utr)fail("A different bank receipt was already assigned.",409);
    let t=await Tenant.findById(o.botId);
    if(t&&t.orderId!==String(o._id))fail("Bot already belongs to a different order.",409);
    if(o.status==="paid"&&t?.status==="active")return res.json({success:true,botId:o.botId});
    if(!t&&await Tenant.countDocuments()>=maxTenants)fail("Hosting slots full. Reconcile the payment manually.",409);
    const token=decrypt(o.tokenEncrypted||t?.tokenEncrypted,key);
    const me=await telegram(token,"getMe");if(String(me.id)!==o.botId)fail("Bot token changed.",409);
    const hook=await telegram(token,"getWebhookInfo");
    if(hook.url&&hook.url!==origin+"/bots/"+o.botId+"/api/webhook")fail("Existing webhook detected. Do not overwrite another host.",409);
    await Order.updateOne({_id:o._id},{$set:{utr,status:"provisioning",approvedBy:req.owner,reviewedAt:new Date()}});
    if(!t)t=await Tenant.create({_id:o.botId,owner:o.owner,name:String(me.first_name||me.username).slice(0,128),username:me.username,tokenEncrypted:o.tokenEncrypted,passwordEncrypted:encrypt(crypto.randomBytes(18).toString("hex"),key),webhookEncrypted:encrypt(crypto.randomBytes(32).toString("hex"),key),orderId:String(o._id),status:"provisioning"});
    await startWorker(t);
    // Only the approved token's own webhook is registered. No dropping pending updates.
    const result=await telegram(token,"setWebhook",{url:origin+"/bots/"+o.botId+"/api/webhook",secret_token:decrypt(t.webhookEncrypted,key),allowed_updates:["message","callback_query","chat_join_request"]});
    if(result!==true)fail("Webhook registration failed. Retry this same approved order.",502);
    await Tenant.updateOne({_id:o.botId},{$set:{status:"active"}});await Order.updateOne({_id:o._id},{$set:{status:"paid"},$unset:{tokenEncrypted:1}});res.json({success:true,botId:o.botId})
  })));
  app.get("/api/maker/status",(_req,res)=>res.setHeader("Cache-Control","no-store").json({available:true}));
  app.use("/api/maker",router);
}
module.exports={mount,verifyMaker,verifyWebsiteLogin,newWebsiteSession,verifyWebsiteSession,paise,encrypt,decrypt};
