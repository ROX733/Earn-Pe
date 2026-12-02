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
  const makerToken=process.env.MAKER_BOT_TOKEN||"",famKey=process.env.MAKER_FAMPAY_KEY||"",keyText=process.env.MAKER_ENCRYPTION_KEY||"",managementKey=process.env.MAKER_MANAGEMENT_KEY||"";
  const maxTenants=Number(process.env.MAKER_MAX_BOTS||"2");
  if(!/^[a-f0-9]{64}$/i.test(keyText)||!/^[a-f0-9]{64}$/i.test(managementKey)||!Number.isInteger(maxTenants)||maxTenants<1||maxTenants>5)throw new Error("Maker factory configuration incomplete");
  const key=Buffer.from(keyText,"hex"),origin=new URL(config.APP_URL).origin;
  const db=mongoose.connection.useDb("earnpe_maker_registry",{useCache:true});
  const schema=fields=>new mongoose.Schema(fields,{timestamps:true});
  const Settings=db.model("MakerSettings",schema({_id:String,enabled:{type:Boolean,default:false},pricePaise:{type:Number,default:0},merchantKeyEncrypted:String}));
  const Order=db.model("MakerOrder",schema({owner:{type:String,index:true},botId:{type:String,index:true},name:String,username:String,tokenEncrypted:String,pricePaise:Number,providerOrder:{type:String,unique:true,sparse:true},qrUrl:String,status:{type:String,index:true},providerReportedUtr:String,utr:{type:String,unique:true,sparse:true},approvedBy:String,reviewedAt:Date}));
  const Tenant=db.model("MakerTenant",schema({_id:String,owner:{type:String,index:true},name:String,username:String,tokenEncrypted:String,passwordEncrypted:String,webhookEncrypted:String,orderId:{type:String,unique:true},status:{type:String,enum:["provisioning","active","stopped","archived"],default:"provisioning"}}));
  const Broadcast=db.model("MakerBroadcast",schema({botId:{type:String,index:true},owner:String,requestId:String,text:String,buttons:mongoose.Schema.Types.Mixed,status:{type:String,default:"queued"},cursor:mongoose.Schema.Types.ObjectId,sent:{type:Number,default:0},failed:{type:Number,default:0},uncertain:{type:Number,default:0},total:Number,cutoff:Date,lockedAt:Date}));
  Broadcast.schema.index({botId:1,requestId:1},{unique:true});
  const LoginCode=db.model("MakerLoginCode",schema({_id:String,owner:{type:String,unique:true},expiresAt:Date}));
  LoginCode.schema.index({expiresAt:1},{expireAfterSeconds:0});
  const workers=new Map();let serial=Promise.resolve();
  function exclusive(fn){const task=serial.then(fn,fn);serial=task.catch(()=>{});return task}
  let initialized;
  async function ready(){await config.connectDB();if(!initialized)initialized=Promise.all([Settings.init(),Order.init(),Tenant.init(),Broadcast.init(),LoginCode.init()]).catch(e=>{initialized=null;throw e});await initialized}
  async function settings(){return Settings.findOneAndUpdate({_id:"global"},{$setOnInsert:{enabled:false,pricePaise:0}},{upsert:true,new:true})}
  async function providerKey(s){const row=s||await settings();const value=row.merchantKeyEncrypted?decrypt(row.merchantKeyEncrypted,key):famKey;if(!value)fail("FamPay merchant key is not configured.",503);return value}
  function checkoutReady(s){return process.env.MAKER_CREATION_ENABLED==="true"&&!!(s.merchantKeyEncrypted||famKey)}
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
  router.get("/website-config",(_req,res)=>res.json({username:"RolexAutopayMakerBot",websiteOnly:true,oneTimeCode:true}));
  router.post("/code-login",async(req,res)=>{
    try{
      const code=typeof req.body?.code==="string"?req.body.code.trim():"";
      if(!/^[a-f0-9]{64}$/.test(code))fail("Invalid or expired login code.",401);
      await ready();
      const digest=crypto.createHash("sha256").update(code).digest("hex");
      const item=await LoginCode.findOneAndDelete({_id:digest,expiresAt:{$gt:new Date()}});
      if(!item)fail("Invalid or expired login code.",401);
      res.cookie("maker_session",newWebsiteSession(item.owner,key),{httpOnly:true,secure:true,sameSite:"strict",path:"/api/maker",maxAge:3600000});
      res.json({success:true});
    }catch(e){res.status(e.status||503).json({error:e.status?e.message:"Login temporarily unavailable"})}
  });
  router.post("/login",async(req,res)=>{
    try{
      if(!tokenPattern.test(makerToken))fail("Website login is disabled.",503);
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
  router.get("/settings",wrap(async(req,res)=>{const s=await settings();const count=await Tenant.countDocuments({status:{$ne:"archived"}});res.json({enabled:s.enabled,price:s.pricePaise/100,isOwner:req.isOwner,capacity:maxTenants,used:count,reserved:await Order.countDocuments({status:{$in:["pending","review"]}}),automaticApproval:false,checkoutReady:checkoutReady(s)})}));
  router.post("/settings",wrap(async(req,res)=>{ownerOnly(req);const price=paise(req.body.price);if(price===null||typeof req.body.enabled!=="boolean")fail("Set a positive price and enabled status");if(req.body.enabled&&!checkoutReady(await settings()))fail("Configure and test payment before enabling.",409);await Settings.updateOne({_id:"global"},{$set:{pricePaise:price,enabled:req.body.enabled}},{upsert:true});res.json({success:true})}));
  router.get("/orders",wrap(async(req,res)=>{const filter=req.isOwner&&req.query.admin==="true"?{}:{owner:req.owner};const rows=await Order.find(filter).sort({createdAt:-1}).limit(50).lean();res.json({items:rows.map(publicOrder)})}));
  router.get("/bots",wrap(async(req,res)=>{const rows=await Tenant.find({owner:req.owner,status:"active"}).lean();res.json({items:rows.map(t=>({id:t._id,name:t.name,username:t.username,appUrl:origin+"/bots/"+t._id+"/index.html",adminUrl:origin+"/bots/"+t._id+"/admin.html",adminPassword:decrypt(t.passwordEncrypted,key)}))})}));
  // Owner-only, single tenant smoke test; never create a fake payment order.
  const provisionTestBot=wrap(async(req,res)=>exclusive(async()=>{
    ownerOnly(req);
    const s=await settings();
    if(s.enabled||process.env.MAKER_CREATION_ENABLED==="true")fail("Test provisioning is only available while paid creation is disabled.",409);
    if(req.body.confirm!==true)fail("Confirm that you own the new test bot.");
    const token=typeof req.body.token==="string"?req.body.token.trim():"";
    if(!tokenPattern.test(token)||token.split(":")[0]===config.BOT_TOKEN.split(":")[0]||token.split(":")[0]===makerToken.split(":")[0])fail("Use a new test bot token.");
    const me=await telegram(token,"getMe"),id=String(me.id);
    if(!me.is_bot||!me.username||id!==token.split(":")[0]||String(me.username).toLowerCase()==="rolexautopaymakerbot")fail("Use a new test bot token.");
    const testOrder="test:"+id,desired=origin+"/bots/"+id+"/api/webhook";
    let t=await Tenant.findById(id);
    if(t&&(t.owner!==req.owner||t.orderId!==testOrder||!["provisioning","active"].includes(t.status)))fail("This bot already has a hosting record.",409);
    if(t?.status==="active")return res.json({success:true,botId:id,username:t.username,test:true});
    if(t&&decrypt(t.tokenEncrypted,key)!==token)fail("Retry with the original test token.",409);
    const hook=await telegram(token,"getWebhookInfo");
    if(hook.url&&(!t||hook.url!==desired))fail("This bot already has a webhook. Use a new bot.",409);
    if(!t){
      if(await Tenant.exists({owner:req.owner,orderId:/^test:/,status:{$ne:"archived"}}))fail("Only one test bot may be hosted at a time.",409);
      if(await Order.exists({botId:id,status:{$in:["pending","review","provisioning"]}}))fail("An order already exists for this bot.",409);
      const used=await Tenant.countDocuments({status:{$ne:"archived"}}),reserved=await Order.countDocuments({status:{$in:["pending","review"]}});
      if(used+reserved>=maxTenants)fail("No hosting slots available.",409);
      t=await Tenant.create({_id:id,owner:req.owner,name:String(me.first_name||me.username).slice(0,128),username:me.username,tokenEncrypted:encrypt(token,key),passwordEncrypted:encrypt(crypto.randomBytes(18).toString("hex"),key),webhookEncrypted:encrypt(crypto.randomBytes(32).toString("hex"),key),orderId:testOrder,status:"provisioning"});
    }
    await startWorker(t);
    const result=await telegram(token,"setWebhook",{url:desired,secret_token:decrypt(t.webhookEncrypted,key),allowed_updates:["message","callback_query","chat_join_request"]});
    if(result!==true)fail("Webhook registration failed; retry the same test bot.",502);
    await Tenant.updateOne({_id:id,status:"provisioning"},{$set:{status:"active"}});
    res.json({success:true,botId:id,username:me.username,test:true});
  }));
  router.post("/test-bot",provisionTestBot);
  router.post("/orders",wrap(async(req,res)=>exclusive(async()=>{
    const s=await settings();if(!s.enabled||!s.pricePaise||!checkoutReady(s))fail("Paid bot creation is disabled or checkout is not configured.",503);
    const token=typeof req.body.token==="string"?req.body.token.trim():"";if(!tokenPattern.test(token)||token.split(":")[0]===makerToken.split(":")[0]||token.split(":")[0]===config.BOT_TOKEN.split(":")[0])fail("Provide a new customer BotFather token.");
    const me=await telegram(token,"getMe");const botId=String(me.id);
    if(!me.is_bot||!me.username||botId!==token.split(":")[0]||String(me.username).toLowerCase()==="rolexautopaymakerbot")fail("Invalid customer bot identity.");
    if(await Tenant.exists({_id:botId}))fail("This bot already has a hosting account.",409);
    const webhook=await telegram(token,"getWebhookInfo");if(webhook.url)fail("This bot already has a webhook. Remove it from its previous hosting service yourself before continuing.",409);
    const pending=await Order.findOne({botId,status:{$in:["pending","review"]}}).sort({createdAt:-1});
    if(pending){if(pending.owner!==req.owner)fail("A payment order already exists for this bot.",409);return res.json(publicOrder(pending))}
    const used=await Tenant.countDocuments({status:{$ne:"archived"}});const reserved=await Order.countDocuments({status:{$in:["pending","review"]}});if(used+reserved>=maxTenants)fail("Hosting slots reserved or full. Do not pay.",409);
    const provider=await requestJson(FAM_ORIGIN+"/fam_create",{amount:s.pricePaise/100},{"X-API-Key":await providerKey(s)});
    const p=provider.data?.data;if(!provider.ok||provider.data?.status!=="success"||!p?.order_id||paise(p.amount)!==s.pricePaise)fail("Payment provider could not create the correct order.",502);
    const qr=new URL(p.qr_url);if(qr.origin!==FAM_ORIGIN||!qr.pathname.startsWith("/qr_codes/"))fail("Unexpected QR URL.",502);
    const o=await Order.create({owner:req.owner,botId,name:String(me.first_name||me.username).slice(0,128),username:me.username,tokenEncrypted:encrypt(token,key),pricePaise:s.pricePaise,providerOrder:String(p.order_id),qrUrl:qr.href,status:"pending"});res.status(201).json(publicOrder(o))
  })));
  router.post("/orders/:id/verify",wrap(async(req,res)=>{
    const o=await Order.findOne({_id:req.params.id,owner:req.owner});if(!o)fail("Order not found.",404);
    if(o.status!=="pending")return res.json(publicOrder(o));
    const r=await requestJson(FAM_ORIGIN+"/fam_verify",{order_id:o.providerOrder},{"X-API-Key":await providerKey()});
    const d=r.data?.data,utr=String(d?.utr||d?.transaction_id||"");
    if(r.ok&&r.data?.status==="success"&&d?.order_id===o.providerOrder&&paise(d.amount)===o.pricePaise&&/^\d{12}$/.test(utr)){
      // Provider is email-based and cannot by itself establish settlement.
      await Order.updateOne({_id:o._id,status:"pending"},{$set:{status:"review",providerReportedUtr:utr}});
    }
    res.json(publicOrder(await Order.findById(o._id)))
  }));
  router.post("/orders/:id/cancel",wrap(async(req,res)=>exclusive(async()=>{ownerOnly(req);if(req.body.noPaymentConfirmed!==true)fail("Check your bank records and confirm no payment was received.");const o=await Order.findOne({_id:req.params.id,status:"pending"});if(!o)fail("Order cannot be cancelled.",409);if(Date.now()-new Date(o.createdAt).getTime()<360000)fail("Wait until the payment QR has expired before cancelling.",409);await Order.updateOne({_id:o._id,status:"pending"},{$set:{status:"cancelled",reviewedAt:new Date(),approvedBy:req.owner},$unset:{tokenEncrypted:1}});res.json({success:true})})));
  router.post("/orders/:id/approve",wrap(async(req,res)=>exclusive(async()=>{
    ownerOnly(req);if(process.env.MAKER_CREATION_ENABLED!=="true")fail("New bot provisioning is disabled during hosting tests.",503);const utr=String(req.body.utr||"").trim();if(!/^\d{12}$/.test(utr)||req.body.bankReceiptConfirmed!==true)fail("Confirm a real bank receipt and enter its 12-digit UTR.");
    const o=await Order.findById(req.params.id);if(!o||!["pending","review","provisioning","paid"].includes(o.status))fail("Order unavailable.",404);
    if(o.utr&&o.utr!==utr)fail("A different bank receipt was already assigned.",409);
    let t=await Tenant.findById(o.botId);
    if(t&&t.orderId!==String(o._id))fail("Bot already belongs to a different order.",409);
    if(o.status==="paid"&&t?.status==="active")return res.json({success:true,botId:o.botId});
    if(!t&&await Tenant.countDocuments({status:{$ne:"archived"}})>=maxTenants)fail("Hosting slots full. Reconcile the payment manually.",409);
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
  // TBC server-to-server management. User IDs are accepted ONLY from a trusted
  // Maker server using a separate secret; never accept this credential in a browser.
  const management=express.Router({caseSensitive:true,strict:true});
  management.use(express.json({limit:"32kb"}));
  management.use(async(req,res,next)=>{
    try{
      res.setHeader("Cache-Control","no-store");
      const supplied=String(req.headers["x-maker-management-key"]||"");
      if(!/^[a-f0-9]{64}$/i.test(managementKey)||supplied.length!==managementKey.length||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(managementKey)))fail("Unauthorized",401);
      const owner=String(req.headers["x-maker-user-id"]||"");
      if(!/^\d{1,20}$/.test(owner))fail("Invalid Maker identity",400);
      req.owner=owner;req.isOwner=config.ADMIN_TELEGRAM_IDS.includes(owner);await ready();next()
    }catch(e){res.status(e.status||503).json({error:e.status?e.message:"Management unavailable"})}
  });
  management.post("/test-bot",provisionTestBot);
  management.post("/login-code",wrap(async(req,res)=>exclusive(async()=>{
    const code=crypto.randomBytes(32).toString("hex"),digest=crypto.createHash("sha256").update(code).digest("hex");
    await LoginCode.deleteMany({owner:req.owner});
    await LoginCode.create({_id:digest,owner:req.owner,expiresAt:new Date(Date.now()+300000)});
    res.json({code,expiresIn:300});
  })));
  management.get("/catalog",wrap(async(req,res)=>{
    const s=await settings(),used=await Tenant.countDocuments({status:{$ne:"archived"}});
    const reserved=await Order.countDocuments({status:{$in:["pending","review"]}});
    res.json({price:s.pricePaise/100,creationAvailable:!!(s.enabled&&checkoutReady(s)&&s.pricePaise&&used+reserved<maxTenants),slotsAvailable:Math.max(0,maxTenants-used-reserved)});
  }));
  async function managed(req){
    const id=String(req.params.id||"");
    if(!/^\d{5,20}$/.test(id))fail("Invalid bot ID");
    const t=await Tenant.findOne({_id:id,...(req.isOwner?{}:{owner:req.owner})});
    if(!t||!["active","stopped"].includes(t.status))fail("Bot not found",404);
    return t;
  }
  const tenantUsers=id=>mongoose.connection.useDb("earnpe_tenant_"+id,{useCache:true}).collection("users");
  async function summary(t){
    const users=tenantUsers(t._id);
    const count=await users.countDocuments({});
    return {id:t._id,username:t.username,name:t.name,status:t.status,users:count,createdAt:t.createdAt,owner:t.owner,adminUrl:origin+"/bots/"+t._id+"/admin.html"};
  }
  management.get("/bots",wrap(async(req,res)=>{
    const list=await Tenant.find({status:{$in:["active","stopped"]},...(req.isOwner?{}:{owner:req.owner})}).sort({createdAt:-1}).limit(100);
    res.json({items:await Promise.all(list.map(summary))});
  }));
  management.get("/bots/:id",wrap(async(req,res)=>res.json(await summary(await managed(req)))));
  management.get("/bots/:id/admin-access",wrap(async(req,res)=>{
    const t=await managed(req);if(t.owner!==req.owner)fail("Only the bot owner can retrieve panel credentials.",403);
    res.json({adminUrl:origin+"/bots/"+t._id+"/admin.html",adminPassword:decrypt(t.passwordEncrypted,key)});
  }));
  management.post("/bots/:id/token",wrap(async(req,res)=>exclusive(async()=>{
    const t=await managed(req);if(t.owner!==req.owner)fail("Only the bot owner may change its token.",403);
    const token=String(req.body.token||"").trim();
    if(!tokenPattern.test(token)||token.split(":")[0]!==t._id)fail("Token must belong to the same Telegram bot.");
    const me=await telegram(token,"getMe");if(String(me.id)!==t._id||!me.is_bot)fail("Wrong Telegram bot.");
    const hook=await telegram(token,"getWebhookInfo"),desired=origin+"/bots/"+t._id+"/api/webhook";
    if(hook.url&&hook.url!==desired)fail("Bot is linked to another host.",409);
    if(t.status==="active"&&await telegram(token,"setWebhook",{url:desired,secret_token:decrypt(t.webhookEncrypted,key),allowed_updates:["message","callback_query","chat_join_request"]})!==true)fail("Webhook registration failed.",502);
    if(t.status==="stopped"&&hook.url&&await telegram(token,"deleteWebhook",{drop_pending_updates:false})!==true)fail("Stop not confirmed.",502);
    await Tenant.updateOne({_id:t._id},{$set:{tokenEncrypted:encrypt(token,key),name:String(me.first_name||me.username).slice(0,128),username:me.username}});
    const entry=workers.get(t._id);if(entry?.child)entry.child.kill();workers.delete(t._id);
    res.json(await summary(await Tenant.findById(t._id)));
  })));
  management.post("/bots/:id/archive",wrap(async(req,res)=>exclusive(async()=>{
    const t=await managed(req);if(t.owner!==req.owner)fail("Only the bot owner may remove hosting.",403);
    if(req.body.confirmUsername!==t.username||req.body.confirmRetainData!==true)fail("Confirm username and retain historical data.");
    const token=decrypt(t.tokenEncrypted,key),desired=origin+"/bots/"+t._id+"/api/webhook",hook=await telegram(token,"getWebhookInfo");
    if(hook.url&&hook.url!==desired)fail("Bot is linked to another host.",409);
    if(hook.url&&await telegram(token,"deleteWebhook",{drop_pending_updates:false})!==true)fail("Stop not confirmed.",502);
    await Tenant.updateOne({_id:t._id},{$set:{status:"archived"},$unset:{tokenEncrypted:1,passwordEncrypted:1,webhookEncrypted:1}});
    const entry=workers.get(t._id);if(entry?.child)entry.child.kill();workers.delete(t._id);
    res.json({success:true,retainedData:true});
  })));
  management.get("/settings",wrap(async(req,res)=>{ownerOnly(req);const s=await settings();res.json({price:s.pricePaise/100,enabled:s.enabled,merchantConfigured:!!(s.merchantKeyEncrypted||famKey),checkoutReady:checkoutReady(s),capacity:maxTenants,used:await Tenant.countDocuments({status:{$ne:"archived"}})})}));
  management.post("/settings",wrap(async(req,res)=>{
    ownerOnly(req);const price=paise(req.body.price);if(price===null||typeof req.body.enabled!=="boolean")fail("Set a positive price and enabled status");
    const current=await settings(),patch={pricePaise:price,enabled:req.body.enabled};
    if(req.body.merchantKey!==undefined){
      const value=typeof req.body.merchantKey==="string"?req.body.merchantKey.trim():"";
      if(value.length<8||value.length>256||/\s/.test(value))fail("Invalid FamPay key format.");
      // No test order or query-string exposure. The first real checkout validates the key.
      patch.merchantKeyEncrypted=encrypt(value,key);
    }
    if(patch.enabled&&!checkoutReady({...current.toObject(),...patch}))fail("Configure independent checkout login and merchant key before enabling.",409);
    await Settings.updateOne({_id:"global"},{$set:patch},{upsert:true});res.json({success:true});
  }));
  management.post("/bots/:id/control",wrap(async(req,res)=>exclusive(async()=>{
    const t=await managed(req);const action=req.body.action;
    if(!["start","stop","restart"].includes(action))fail("Unknown control action");
    const token=decrypt(t.tokenEncrypted,key);
    const desired=origin+"/bots/"+t._id+"/api/webhook";
    const hook=await telegram(token,"getWebhookInfo");
    if(hook.url&&hook.url!==desired)fail("Bot is linked to another host. No webhook changed.",409);
    if(action==="stop"){
      if(hook.url&&await telegram(token,"deleteWebhook",{drop_pending_updates:false})!==true)fail("Stop not confirmed",502);
      await Tenant.updateOne({_id:t._id},{$set:{status:"stopped"}});
      const entry=workers.get(t._id);if(entry?.child)entry.child.kill();workers.delete(t._id);
    }else{
      if(action==="restart"){const entry=workers.get(t._id);if(entry?.child)entry.child.kill();workers.delete(t._id)}
      await startWorker(t);
      if(await telegram(token,"setWebhook",{url:desired,secret_token:decrypt(t.webhookEncrypted,key),allowed_updates:["message","callback_query","chat_join_request"]})!==true)fail("Start not confirmed",502);
      await Tenant.updateOne({_id:t._id},{$set:{status:"active"}});
    }
    res.json(await summary(await Tenant.findById(t._id)));
  })));
  function validateBroadcast(body){
    const text=typeof body.text==="string"?body.text.trim():"";
    if(!text||text.length>4096)fail("Enter 1–4096 characters of text.");
    const buttons=body.buttons===undefined?[]:body.buttons;
    if(!Array.isArray(buttons)||buttons.length>20)fail("Up to 20 URL buttons allowed.");
    const markup=buttons.map(b=>{
      if(typeof b?.text!=="string"||!b.text.trim()||b.text.length>64||typeof b.url!=="string"||b.url.length>2048)fail("Invalid URL button.");
      let url;try{url=new URL(b.url)}catch{fail("Invalid URL button.")}
      if(!["https:","http:","tg:"].includes(url.protocol)||!url.hostname||url.username||url.password||/\s/.test(b.url))fail("Invalid URL button.");
      return [{text:b.text.trim(),url:b.url}];
    });
    return {text,markup};
  }
  function broadcastResult(job){return {id:String(job._id),botId:job.botId,status:job.status,total:job.total,sent:job.sent,failed:job.failed,uncertain:job.uncertain}}
  management.post("/bots/:id/broadcasts",wrap(async(req,res)=>{
    const t=await managed(req);if(t.status!=="active")fail("Start this bot before broadcasting.",409);
    const requestId=String(req.body.requestId||"");
    if(!/^[A-Za-z0-9_-]{16,100}$/.test(requestId)||req.body.confirmed!==true)fail("Confirm campaign with a unique request ID.");
    const {text,markup}=validateBroadcast(req.body);
    const existing=await Broadcast.findOne({botId:t._id,requestId});
    if(existing)return res.json(broadcastResult(existing));
    const cutoff=new Date(),total=await tenantUsers(t._id).countDocuments({banned:{$ne:true},createdAt:{$lte:cutoff}});
    try{const job=await Broadcast.create({botId:t._id,owner:req.owner,requestId,text,buttons:markup,total,cutoff});res.status(201).json(broadcastResult(job))}
    catch(e){if(e.code!==11000)throw e;res.json(broadcastResult(await Broadcast.findOne({botId:t._id,requestId})))}
  }));
  management.get("/bots/:id/broadcasts",wrap(async(req,res)=>{
    const t=await managed(req);const items=await Broadcast.find({botId:t._id}).sort({createdAt:-1}).limit(25);res.json({items:items.map(broadcastResult)});
  }));
  management.get("/bots/:id/broadcasts/:job",wrap(async(req,res)=>{
    const t=await managed(req);const job=await Broadcast.findOne({_id:req.params.job,botId:t._id});if(!job)fail("Campaign not found",404);res.json(broadcastResult(job));
  }));
  management.post("/bots/:id/broadcasts/:job/step",wrap(async(req,res)=>{
    const t=await managed(req);if(t.status!=="active")fail("Bot is stopped.",409);
    // Explicitly stepped jobs: no in-memory fire-and-forget worker. A crashed
    // send stays uncertain and is not resent automatically.
    const job=await Broadcast.findOneAndUpdate({_id:req.params.job,botId:t._id,status:{$in:["queued","running"]},$or:[{lockedAt:null},{lockedAt:{$lt:new Date(Date.now()-180000)}}]},{$set:{lockedAt:new Date(),status:"running"}},{new:true});
    if(!job){const current=await Broadcast.findOne({_id:req.params.job,botId:t._id});if(!current)fail("Campaign not found",404);return res.json(broadcastResult(current))}
    const token=decrypt(t.tokenEncrypted,key);
    try{
      const filter={banned:{$ne:true},createdAt:{$lte:job.cutoff},...(job.cursor?{_id:{$gt:job.cursor}}:{})};
      const rows=await tenantUsers(t._id).find(filter,{projection:{telegramId:1}}).sort({_id:1}).limit(5).toArray();
      for(const user of rows){
        // Reserve the recipient before the network request; a lost response is uncertain.
        await Broadcast.updateOne({_id:job._id},{$set:{cursor:user._id},$inc:{uncertain:1}});
        let outcome="uncertain";
        try{
          const r=await requestJson("https://api.telegram.org/bot"+token+"/sendMessage",{chat_id:user.telegramId,text:job.text,...(job.buttons?.length?{reply_markup:{inline_keyboard:job.buttons}}:{})});
          if(r.ok&&r.data?.ok===true)outcome="sent";
          else if([400,403,429].includes(r.status)&&r.data?.ok===false)outcome="failed";
        }catch{}
        if(outcome!=="uncertain")await Broadcast.updateOne({_id:job._id},{$inc:{uncertain:-1,[outcome]:1}});
      }
      await Broadcast.updateOne({_id:job._id},{$set:{lockedAt:null,...(rows.length<5?{status:"complete"}:{})}});
    }catch(e){await Broadcast.updateOne({_id:job._id},{$set:{lockedAt:null}});throw e}
    res.json(broadcastResult(await Broadcast.findById(job._id)));
  }));
  app.use("/api/maker/manage",management);
  app.get("/api/maker/status",async(_req,res)=>{res.setHeader("Cache-Control","no-store");try{await ready();res.json({available:true,creationEnabled:process.env.MAKER_CREATION_ENABLED==="true"})}catch{res.status(503).json({available:false})}});
  app.use("/api/maker",router);
}
module.exports={mount,verifyMaker,verifyWebsiteLogin,newWebsiteSession,verifyWebsiteSession,paise,encrypt,decrypt};
