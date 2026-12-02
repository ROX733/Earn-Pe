"use strict";
const mongoose=require("mongoose");
const app=require("./index");
const {MONGO_URI}=require("./config");
async function run(){
  if(process.env.TENANT_WORKER!=="true"||!/^earnpe_tenant_\d{5,20}$/.test(process.env.TENANT_DB_NAME||""))throw new Error("Invalid tenant");
  await mongoose.connect(MONGO_URI,{dbName:process.env.TENANT_DB_NAME,maxPoolSize:5});
  await Promise.all(Object.values(mongoose.models).map(model=>model.init()));
  const server=app.listen(0,"127.0.0.1",()=>{if(process.send)process.send({port:server.address().port})});
  process.on("disconnect",()=>server.close(()=>process.exit(0)));
}
run().catch(()=>process.exit(1));
