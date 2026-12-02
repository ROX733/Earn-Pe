const express = require("express");
const cors = require("cors");
const path = require("path");
const mongoose = require("mongoose");
const TelegramBot = require("node-telegram-bot-api");

// ==================================================
// CONFIG — environment variables (see .env.example)
// ==================================================
const { BOT_TOKEN, BOT_USERNAME, MONGO_URI, ADMIN_PASSWORD, DEV_VERIFY_PASSWORD, ADMIN_TELEGRAM_IDS, APP_URL, TELEGRAM_WEBHOOK_SECRET } = require("./config");
const APP_NAME = process.env.BOT_DISPLAY_NAME || "Earn Pe";
const POWERED_BY_HANDLE = "@ROXXOP";
const POWERED_BY_LINK_TEXT = "ROX";
const POWERED_BY_LINK_URL = "https://t.me/ROXXOP";

const PORT = process.env.PORT || 3000;

// ==================================================
// MODELS
// ==================================================
const userSchema = new mongoose.Schema(
  {
    telegramId: { type: String, required: true, unique: true, index: true },
    username: { type: String, default: "" },
    firstName: { type: String, default: "" },

    balance: { type: Number, default: 0 },

    verified: { type: Boolean, default: false },
    banned: { type: Boolean, default: false },
    banReason: { type: String, default: "" },

    referredBy: { type: String, default: null },
    referCount: { type: Number, default: 0 },

    spinChances: { type: Number, default: 0 },
    pendingScratchCards: { type: Number, default: 0 },

    // Claim Bonus form — filled once, right after verification succeeds
    claimedBonus: { type: Boolean, default: false },
    welcomeBonusClaim: { type: new mongoose.Schema({type:{type:String,enum:["fixed","scratch","dice"]},amount:Number,diceFace:Number,claimedAt:Date},{_id:false}), default: undefined },
    realName: { type: String, default: "" },
    realNumber: { type: String, default: "" },
    upiId: { type: String, default: "" },
    email: { type: String, default: "" },

    withdrawalsToday: { type: Number, default: 0 },
    lastWithdrawDate: { type: String, default: "" },
    lastWalletWithdrawAt: { type: Date, default: null },
    lastUpiWithdrawAt: { type: Date, default: null },
    lastGiftCardWithdrawAt: { type: Date, default: null },

    walletNumber: { type: String, default: "" },
    joinedChannels: { type: Boolean, default: false },
    channelJoinRequests: { type: [String], default: [] },
    deviceFingerprint: { type: String, default: "", index: true },
    canvasFingerprint: { type: String, default: "", index: true },
    webglFingerprint: { type: String, default: "", index: true },
    lastIp: { type: String, default: "", index: true },
    ipHistory: { type: [String], default: [] },

    deviceVerificationChallenge: { type: Boolean, default: false },
    deviceVerificationHoldReferral: { type: Boolean, default: false },
    captchaAnswer: { type: Number, default: null },
    captchaExpiresAt: { type: Date, default: null },
    verifiedViaFallbackChannel: { type: Boolean, default: false },

    lastCheckinDate: { type: String, default: "" },
    checkinStreak: { type: Number, default: 0 },
  },
  { timestamps: true }
);
userSchema.set("optimisticConcurrency", true);
const User = mongoose.models.User || mongoose.model("User", userSchema);

const channelJoinLogSchema = new mongoose.Schema(
  {
    chatId: { type: String, required: true, index: true },
    telegramId: { type: String, required: true },
  },
  { timestamps: true }
);
channelJoinLogSchema.index({ chatId: 1, telegramId: 1 }, { unique: true });
const ChannelJoinLog = mongoose.models.ChannelJoinLog || mongoose.model("ChannelJoinLog", channelJoinLogSchema);

// Cumulative join counter — once a user is logged as joined for a channel,
// they stay counted even if they leave later (upsert is a no-op on repeat).
async function recordChannelJoin(chatId, telegramId) {
  try {
    await ChannelJoinLog.updateOne(
      { chatId: String(chatId), telegramId: String(telegramId) },
      { $setOnInsert: { chatId: String(chatId), telegramId: String(telegramId) } },
      { upsert: true }
    );
  } catch (err) {
    // duplicate key races are fine to ignore — it just means it was already logged
  }
}

const channelSchema = new mongoose.Schema({
  name: { type: String, required: true },
  url: { type: String, required: true },
  chatId: { type: String, required: true },
  forced: { type: Boolean, default: true },
  adminIssueNotified: { type: Boolean, default: false },
});

const gatewaySchema = new mongoose.Schema({
  name: { type: String, required: true },
  apiUrl: { type: String, required: true }, // template with {wallet} {amount}
});

const settingsSchema = new mongoose.Schema({
  key: { type: String, default: "main", unique: true },
  channels: { type: [channelSchema], default: [] },

  botEnabled: { type: Boolean, default: true },

  payoutChannel: {
    chatId: { type: String, default: "" },
    name: { type: String, default: "" },
  },

  // Refer
  referMode: { type: String, enum: ["amount", "chance"], default: "amount" },
  referAmount: { type: Number, default: 5 },

  // Spin Wheel (referral "chance" reward)
  spinWheelSegments: { type: [Number], default: [5, 10, 20, 30, 50, 100, 150, 200] },

  // Leaderboard — admin picks how many users are visible, and how many of
  // those (from the top) get a manual cash reward. leaderboardRewards[0] is
  // Top-1's reward, [1] is Top-2's, etc — length should match rewardCount.
  leaderboardDisplayCount: { type: Number, default: 20 },
  leaderboardRewardCount: { type: Number, default: 5 },
  leaderboardRewards: { type: [Number], default: [20, 15, 10, 5, 2] },
  leaderboardPrizeBy: { type: String, default: "" }, // admin username who manually distributes the prize
  leaderboardSponsor: { type: String, default: "" },

  // Withdrawal — Wallet
  withdrawWalletEnabled: { type: Boolean, default: true },
  gateways: { type: [gatewaySchema], default: [] },
  walletMin: { type: Number, default: 10 },
  walletMax: { type: Number, default: 500 },
  walletWithdrawTaxPercent: { type: Number, default: 0 },
  walletWithdrawCooldownMinutes: { type: Number, default: 0 },

  // Withdrawal — UPI
  withdrawUpiEnabled: { type: Boolean, default: false },
  upiMin: { type: Number, default: 10 },
  upiMax: { type: Number, default: 500 },
  upiWithdrawTaxPercent: { type: Number, default: 0 },
  upiWithdrawCooldownMinutes: { type: Number, default: 0 },

  // Withdrawal — Google Play Gift Card (manual, admin-approved)
  withdrawGiftCardEnabled: { type: Boolean, default: false },
  giftCardCooldownMinutes: { type: Number, default: 0 },

  withdrawalsPerDay: { type: Number, default: 2 },

  // Withdrawal eligibility gate
  minReferralsForWithdrawal: { type: Number, default: 0 }, // 0 = no restriction
  maxWithdrawalAmount: { type: Number, default: 500 }, // overall cap, separate from per-gateway walletMax

  // Scratch Card (only relevant when referMode === "amount")
  scratchCardReferThreshold: { type: Number, default: 0 }, // 0 = disabled — e.g. 3 = every 3rd referral
  scratchCardMinReward: { type: Number, default: 0.5 },
  scratchCardMaxReward: { type: Number, default: 2 },

  // Verification: "enabled" (device-fingerprint verify.html), "disabled" (skip), "captcha" (math captcha)
  verificationMode: { type: String, enum: ["enabled", "disabled", "captcha"], default: "enabled" },
  captchaTimeSeconds: { type: Number, default: 15 },
  captchaForceChannel: {
    chatId: { type: String, default: "" },
    name: { type: String, default: "" },
    url: { type: String, default: "" },
  },

  // Optional one-time welcome bonus, disabled until explicitly configured by admin.
  welcomeBonusEnabled: { type: Boolean, default: false },
  welcomeBonusType: { type: String, enum: ["fixed","scratch","dice"], default: "fixed" },
  welcomeBonusFixed: { type: Number, default: 1 },
  welcomeBonusScratchMin: { type: Number, default: 1 },
  welcomeBonusScratchMax: { type: Number, default: 5 },
  welcomeBonusDiceMin: { type: Number, default: 1 },
  welcomeBonusDiceMax: { type: Number, default: 6 },

  // Daily check-in bonus
  dailyCheckinEnabled: { type: Boolean, default: true },
  dailyCheckinAmount: { type: Number, default: 2 },

  // Device Verification Panel — artificial random-fail injection on top of
  // real device checks, managed via a separate panel/password.
  deviceVerificationFailPercent: { type: Number, default: 0 }, // 0-100
  deviceVerificationFailAction: { type: String, enum: ["ban", "no_refer_bonus"], default: "no_refer_bonus" },
});
settingsSchema.statics.getSettings = async function () {
  let s = await this.findOne({ key: "main" });
  if (!s) s = await this.create({ key: "main" });
  return s;
};
const Settings = mongoose.models.Settings || mongoose.model("Settings", settingsSchema);

const giftCodeSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    maxClaims: { type: Number, required: true },
    amountPerUser: { type: Number, required: true },
    claimedBy: { type: [String], default: [] },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
giftCodeSchema.set("optimisticConcurrency", true);
const GiftCode = mongoose.models.GiftCode || mongoose.model("GiftCode", giftCodeSchema);

function generateGiftCode() {
  const alpha = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const num = Math.floor(1000 + Math.random() * 9000);
  let letters = "";
  for (let i = 0; i < 4; i++) letters += alpha[Math.floor(Math.random() * alpha.length)];
  return `GIFT-${num}${letters}`;
}

const withdrawalRequestSchema = new mongoose.Schema(
  {
    telegramId: { type: String, required: true },
    method: { type: String, enum: ["upi", "giftcard", "wallet"], default: "upi" },
    upiId: { type: String, default: "" },
    walletNumber: { type: String, default: "" },
    gatewayName: { type: String, default: "" },
    requestKey: { type: String, default: undefined },
    amount: { type: Number, required: true },
    taxPercent: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    payoutAmount: { type: Number, required: true },
    status: { type: String, enum: ["pending", "processing", "approved", "rejected"], default: "pending" },
    adminMessages: { type: [{ chatId: String, messageId: Number }], default: [] },
    channelMsgChatId: { type: String, default: "" },
    channelMsgId: { type: Number, default: null },
  },
  { timestamps: true }
);
withdrawalRequestSchema.index({telegramId:1,requestKey:1},{unique:true,partialFilterExpression:{requestKey:{$type:"string"}}});
const WithdrawalRequest = mongoose.models.WithdrawalRequest || mongoose.model("WithdrawalRequest", withdrawalRequestSchema);
async function inTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => { result = await work(session); });
    return result;
  } finally { await session.endSession(); }
}


const withdrawalLogSchema = new mongoose.Schema(
  {
    telegramId: { type: String, required: true },
    method: { type: String, enum: ["wallet", "upi", "giftcard"], required: true },
    amount: { type: Number, required: true },
    gatewayName: { type: String, default: "UPI" },
  },
  { timestamps: true }
);
const WithdrawalLog = mongoose.models.WithdrawalLog || mongoose.model("WithdrawalLog", withdrawalLogSchema);

const giftCardCodeSchema = new mongoose.Schema(
  {
    denomination: { type: Number, required: true },
    code: { type: String, required: true },
    claimed: { type: Boolean, default: false },
    claimedBy: { type: String, default: "" },
    claimedAt: { type: Date, default: null },
    requestKey: { type: String, default: undefined },
  },
  { timestamps: true }
);
giftCardCodeSchema.index({claimedBy:1,requestKey:1},{unique:true,partialFilterExpression:{requestKey:{$type:"string"}}});
const GiftCardCode = mongoose.models.GiftCardCode || mongoose.model("GiftCardCode", giftCardCodeSchema);

const adminActionSchema=new mongoose.Schema({
  action:{type:String,required:true},actor:{type:String,required:true},outcome:{type:String,enum:["success","failed","partial"],required:true},
  httpStatus:Number,details:{type:mongoose.Schema.Types.Mixed,default:{}}
},{timestamps:true});
adminActionSchema.index({createdAt:-1,_id:-1});
const AdminAction=mongoose.models.AdminAction||mongoose.model("AdminAction",adminActionSchema);
const userActivitySchema=new mongoose.Schema({
  telegramId:{type:String,required:true},type:{type:String,required:true},title:{type:String,required:true},
  amount:Number,balance:Number,detail:String,reference:String,status:String
},{timestamps:true});
userActivitySchema.index({telegramId:1,createdAt:-1,_id:-1});
userActivitySchema.index({telegramId:1,type:1,reference:1});
const UserActivity=mongoose.models.UserActivity||mongoose.model("UserActivity",userActivitySchema);
async function updateActivityUser(session,user,fields){
  const version=user.__v;
  const filter={_id:user._id,...(version===undefined?{__v:{$exists:false}}:{__v:version})};
  const result=await User.updateOne(filter,{$set:fields,$inc:{__v:1}},{session,runValidators:true});
  if(!result.matchedCount){const err=new Error("Account changed; refresh and retry");err.name="VersionError";throw err}
}
async function writeUserActivity(session,telegramId,type,title,fields={}){
  await UserActivity.create([{telegramId:String(telegramId),type,title,...fields}],{session});
}
async function writeAdminAction(action,actor,outcome,httpStatus,details){
  try{await AdminAction.create({action,actor,outcome,httpStatus,details})}catch(e){console.error("Admin audit write failed:",e.name)}
}
function adminActionDetails(path,body,result){
  const out={};
  const allowed=["telegramId","identifier","channelId","chatId","name","gatewayId","requestId","id","action","target","enabled","forced","mode","type","amount","maxClaims","amountPerUser","denomination","referAmount","referMode","min","max","taxPercent","cooldownMinutes","withdrawalsPerDay","captchaTimeSeconds","minReferralsForWithdrawal","maxWithdrawalAmount","fixed","scratchMin","scratchMax","diceMin","diceMax","referThreshold","minReward","maxReward","displayCount","rewardCount","failPercent","failAction"];
  for(const key of allowed){const val=body?.[key];if(typeof val==="boolean"||(typeof val==="number"&&Number.isFinite(val)))out[key]=val;else if(typeof val==="string")out[key]=val.slice(0,120)}
  if(path==="broadcast"){out.buttonCount=Array.isArray(body?.buttons)?body.buttons.length:0;for(const key of ["sent","failed","total"])if(Number.isFinite(result?.[key]))out[key]=result[key]}
  if(result&&typeof result==="object"&&!Array.isArray(result)){for(const key of ["telegramId","balance","modifiedCount","status","verificationMode","botEnabled","actualAmount"])if(typeof result[key]==="boolean"||typeof result[key]==="string"||Number.isFinite(result[key]))out[key]=result[key];if(result.removed?.name)out.channelName=String(result.removed.name).slice(0,120)}
  return out;
}
function attachAdminAudit(req,res,actor){
  if(req.method!=="POST"||req.adminAuditAttached)return;
  req.adminAuditAttached=true;
  const action=req.path.replace(/^\/api\/(?:admin\/|devverify\/)/,"");
  const original=res.json.bind(res);let recorded=false;
  res.json=function(data){
    if(recorded)return original(data);
    recorded=true;
    const status=res.statusCode,outcome=status>=400||data?.success===false?"failed":Number(data?.failed)>0?"partial":"success";
    // Do not persist raw request/response bodies, links, passwords, gift card codes or tokens.
    writeAdminAction(action,actor,outcome,status,adminActionDetails(action,req.body,data)).then(()=>original(data),()=>original(data));
    return res;
  };
}

// ==================================================
// DB CONNECTION (cached across serverless invocations)
// ==================================================
let dbReady = null;
async function connectDB() {
  if (mongoose.connection.readyState === 1) return;
  if (!dbReady) {
    dbReady = mongoose.connect(MONGO_URI,process.env.TENANT_DB_NAME?{dbName:process.env.TENANT_DB_NAME}:{}).then(
      () => console.log("✅ MongoDB connected"),
      (err) => {
        dbReady = null; // allow retry on next request instead of caching the failure forever
        throw err;
      }
    );
  }
  await dbReady;
}

// ==================================================
// BOT — webhook mode
// ==================================================
const bot = new TelegramBot(BOT_TOKEN, { polling: false });

let BOT_ID = null;
async function getBotId() {
  if (!BOT_ID) {
    const me = await bot.getMe();
    BOT_ID = me.id;
  }
  return BOT_ID;
}

async function verifyBotIsAdmin(chatId) {
  try {
    const botId = await getBotId();
    const member = await bot.getChatMember(chatId, botId);
    return ["administrator", "creator"].includes(member.status);
  } catch (err) {
    return false;
  }
}

async function getUserPhotoUrl(telegramId) {
  // Never send a Telegram file URL containing the bot token to a browser.
  return null;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (fwd) return fwd.split(",")[0].trim();
  return req.socket?.remoteAddress || "";
}

function userDeepLink(user) {
  return user.username ? `https://t.me/${user.username}` : `tg://user?id=${user.telegramId}`;
}

function maskNumber(num) {
  const s = String(num || "");
  if (s.length <= 4) return s;
  return s.slice(0, 2) + "•".repeat(Math.max(0, s.length - 4)) + s.slice(-2);
}

function escapeMd(text) {
  return String(text || "").replace(/([_*[\]()~`>#+=|{}.!-])/g, "\\$1");
}

function parseGatewayResult(responseText) {
  try {
    const body=JSON.parse(responseText);
    const status=typeof body?.status==="string"?body.status.trim().toLowerCase():"";
    if(status==="success")return "success";
    if(["failed","failure"].includes(status))return "failed";
    return "pending";
  } catch { return "pending"; }
}

async function getForcedPendingChannels(userId, channels) {
  const forcedChannels = (channels || []).filter((ch) => ch.forced !== false);
  if (forcedChannels.length === 0) return [];

  const user = await User.findOne({ telegramId: String(userId) }).select("channelJoinRequests");
  const sentRequests = user?.channelJoinRequests || [];

  const pending = [];
  for (const ch of forcedChannels) {
    // A pending join request on a private channel counts as "joined" for
    // our purposes — we can't see full membership until an admin approves it,
    // but the request itself proves intent, so we don't block on it.
    if (sentRequests.includes(String(ch.chatId))) continue;

    try {
      const member = await bot.getChatMember(ch.chatId, userId);
      if (["left", "kicked"].includes(member.status)) {
        pending.push({ name: ch.name, url: ch.url });
      } else {
        recordChannelJoin(ch.chatId, userId); // fire-and-forget — cumulative stat, never decrements
      }
    } catch (err) {
      pending.push({ name: ch.name, url: ch.url });
    }
  }
  return pending;
}

async function checkChannelsJoined(userId, channels) {
  const pending = await getForcedPendingChannels(userId, channels);
  return pending.length === 0;
}

// 1 row = 2 buttons
function joinChannelsKeyboard(channels) {
  const rows = [];
  for (let i = 0; i < channels.length; i += 2) {
    const pair = channels.slice(i, i + 2).map((ch) => ({
      text: `📢 ${ch.name}${ch.forced === false ? " (optional)" : ""}`,
      url: ch.url,
    }));
    rows.push(pair);
  }
  rows.push([{ text: "✅ I've Joined", callback_data: "check_joined" }]);
  return { inline_keyboard: rows };
}

async function sendAccessRestricted(chatId, channels) {
  await bot.sendMessage(
    chatId,
    `🚫 *ACCESS RESTRICTED*\n\n${APP_NAME} use karne ke liye pehle ye channels join karo:`,
    { parse_mode: "Markdown", reply_markup: joinChannelsKeyboard(channels) }
  );
}

async function sendVerificationPrompt(chatId, telegramId) {
  const sent = await bot.sendMessage(
    chatId,
    `🎗️ *WELCOME TO ${APP_NAME.replace("🎗️ ", "").toUpperCase()} BOT*\n\n🚫 ACCESS RESTRICTED\nPlease verify your account to continue.`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔐 Open Verification", web_app: { url: `${APP_URL}/verify.html?v=20261202&uid=${telegramId}&cid=${chatId}&mid=` } }],
        ],
      },
    }
  );
  await bot.editMessageReplyMarkup(
    {
      inline_keyboard: [
        [
          {
            text: "🔐 Open Verification",
            web_app: { url: `${APP_URL}/verify.html?v=20261202&uid=${telegramId}&cid=${chatId}&mid=${sent.message_id}` },
          },
        ],
      ],
    },
    { chat_id: chatId, message_id: sent.message_id }
  );
}

async function sendCaptchaPrompt(chatId, telegramId) {
  const sent = await bot.sendMessage(
    chatId,
    `🎗️ *WELCOME TO ${APP_NAME.replace("🎗️ ", "").toUpperCase()} BOT*\n\n🧮 ACCESS RESTRICTED\nSolve a quick captcha to continue.`,
    {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "🧮 Solve Captcha", web_app: { url: `${APP_URL}/captcha.html?uid=${telegramId}&cid=${chatId}&mid=` } }],
        ],
      },
    }
  );
  await bot.editMessageReplyMarkup(
    {
      inline_keyboard: [
        [
          {
            text: "🧮 Solve Captcha",
            web_app: { url: `${APP_URL}/captcha.html?uid=${telegramId}&cid=${chatId}&mid=${sent.message_id}` },
          },
        ],
      ],
    },
    { chat_id: chatId, message_id: sent.message_id }
  );
}

async function sendMiniAppWelcome(chatId, telegramId) {
  await bot.sendMessage(chatId, `💰 *WELCOME TO ${APP_NAME}*\n\nRefer & earn! 🧵`, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[{ text: "🚀 Open Mini App", web_app: { url: `${APP_URL}/index.html?uid=${telegramId}` } }]],
    },
  });
}

async function sendClaimBonusPrompt(chatId, telegramId) {
  await bot.sendMessage(chatId, `🎉 *VERIFIED!*\n\nAapki verification complete ho gayi hai.\nApna welcome bonus claim karne ke liye niche button dabao 👇`, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[{ text: "🎁 Claim Bonus", web_app: { url: `${APP_URL}/claim.html?uid=${telegramId}` } }]],
    },
  });
}

// After verification, a user who hasn't filled the Claim Bonus form yet
// always goes to claim.html first — the main mini app only opens after that.
async function sendPostVerifyEntry(chatId, telegramId, user) {
  await sendMiniAppWelcome(chatId, telegramId);
}

async function handleEntry(chatId, telegramId) {
  const settings = await Settings.getSettings();

  if (!settings.botEnabled) {
    await bot.sendMessage(chatId, "🚫 *Bot is currently OFF*\n\nPlease check back later.", { parse_mode: "Markdown" });
    return;
  }

  const user = await User.findOne({ telegramId });
  const allForcedChannels = settings.channels.filter((c) => c.forced !== false);

  if (user && user.banned) {
    await sendAccessRestricted(chatId, allForcedChannels);
    return;
  }

  const pendingChannels = await getForcedPendingChannels(telegramId, settings.channels);
  if (pendingChannels.length > 0) {
    if (user) {
      user.joinedChannels = false;
      await user.save();
    }
    // On /start, show the FULL channel list — recheck (check_joined) narrows it down to only what's still pending.
    await sendAccessRestricted(chatId, allForcedChannels);
    return;
  }

  if (user) {
    user.joinedChannels = true;
    await user.save();
  }

  if (settings.verificationMode !== "disabled" && (!user || !user.verified)) {
    if (settings.verificationMode === "captcha") {
      await sendCaptchaPrompt(chatId, telegramId);
    } else {
      await sendVerificationPrompt(chatId, telegramId);
    }
  } else {
    await sendPostVerifyEntry(chatId, telegramId, user);
  }
}

async function notifyAdminNewUser(user) {
  const referrer = user.referredBy ? await User.findOne({ telegramId: user.referredBy }) : null;
  const userName = user.firstName || user.username || "Unknown";
  const referrerLine = referrer
    ? `REFERRER ~ ${referrer.firstName || referrer.username || "Unknown"} (\`${referrer.telegramId}\`)`
    : `REFERRER ~ None`;

  const buttons = [[{ text: "👤 View User", url: userDeepLink(user) }]];
  if (referrer) buttons.push([{ text: "👥 View Referrer", url: userDeepLink(referrer) }]);

  const text = `🆕 *NEW USER JOINED IN BOT*\n\nUSER ~ ${userName} (\`${user.telegramId}\`)\n${referrerLine}\n\nPowered by [${POWERED_BY_LINK_TEXT}](${POWERED_BY_LINK_URL})`;

  for (const adminId of ADMIN_TELEGRAM_IDS) {
    await bot
      .sendMessage(adminId, text, { parse_mode: "Markdown", reply_markup: { inline_keyboard: buttons } })
      .catch((err) => console.error("new user notify failed:", err.message));
  }
}

async function handleStart(msg) {
  const chatId = msg.chat.id;
  const telegramId = String(msg.from.id);
  const match = /\/start(?:\s+(.+))?/.exec(msg.text || "");
  const refCode = match && match[1] ? match[1].trim() : null;

  let user = await User.findOne({ telegramId });

  if (!user) {
    user = await User.create({
      telegramId,
      username: msg.from.username || "",
      firstName: msg.from.first_name || "",
      referredBy: refCode && refCode !== telegramId ? refCode : null,
    });
    await notifyAdminNewUser(user);
  }

  await handleEntry(chatId, telegramId);
}

async function resolveUpiRequest(requestId, approve) {
  if (SAFE_MODE) return null;
  const reqDoc = await inTransaction(async session => {
    const doc = await WithdrawalRequest.findOneAndUpdate({_id:requestId,status:"pending",method:{$ne:"wallet"}},{$set:{status:approve?"approved":"rejected"}},{new:true,session});
    if(!doc) return null;
    if(!approve) { const result=await User.updateOne({telegramId:doc.telegramId},{$inc:{balance:doc.amount,__v:1}},{session}); if(!result.matchedCount) throw Error("Refund account missing"); }
    else await WithdrawalLog.create([{telegramId:doc.telegramId,method:"upi",amount:doc.amount,gatewayName:"UPI"}],{session});
    return doc;
  });
  if (!reqDoc) return null;
  const user = await User.findOne({ telegramId: reqDoc.telegramId });

  if (!approve) {
    await sendAlert(
      reqDoc.telegramId,
      `❌ *Withdrawal Rejected*\n\nAapka ₹${reqDoc.amount} ka UPI withdrawal reject hua. Amount refund kar diya gaya hai.\n💰 Balance: ₹${user ? user.balance : "-"}`
    );
  } else {
    await sendAlert(
      reqDoc.telegramId,
      `✅ *Withdrawal Approved*\n\n₹${reqDoc.payoutAmount} aapke UPI (\`${reqDoc.upiId}\`) pe bheja ja raha hai.`
    );
  }

  const statusText = approve ? "✅ APPROVED" : "❌ REJECTED";
  const editedText = `${statusText}\n\n👤 User ID: \`${reqDoc.telegramId}\`\n💰 Amount: ₹${reqDoc.amount}\n🧾 Tax: ₹${reqDoc.taxAmount}\n💵 Pay: ₹${reqDoc.payoutAmount}\n🏦 UPI ID: \`${reqDoc.upiId}\``;

  for (const am of reqDoc.adminMessages || []) {
    await bot.editMessageText(editedText, { chat_id: am.chatId, message_id: am.messageId, parse_mode: "Markdown" }).catch(() => {});
  }
  if (reqDoc.channelMsgChatId && reqDoc.channelMsgId) {
    await bot.editMessageText(editedText, { chat_id: reqDoc.channelMsgChatId, message_id: reqDoc.channelMsgId, parse_mode: "Markdown" }).catch(() => {});
  }

  return reqDoc;
}

async function handleCallbackQuery(query) {
  const chatId = query.message.chat.id;
  const telegramId = String(query.from.id);

  if (query.data.startsWith("upi_approve_") || query.data.startsWith("upi_reject_")) {
    if (!ADMIN_TELEGRAM_IDS.includes(telegramId)) {
      await bot.answerCallbackQuery(query.id, { text: "❌ Not authorized", show_alert: true });
      return;
    }
    const approve = query.data.startsWith("upi_approve_");
    const requestId = query.data.replace(approve ? "upi_approve_" : "upi_reject_", "");
    const result = await resolveUpiRequest(requestId, approve);
    await writeAdminAction(approve?"upi/approve":"upi/reject","Telegram admin "+telegramId,result?"success":"failed",result?200:409,{requestId,telegramId:result?.telegramId,amount:result?.amount});
    await bot.answerCallbackQuery(query.id, { text: result ? (approve ? "✅ Approved" : "❌ Rejected") : "Already processed" });
    return;
  }

  if (query.data === "check_joined") {
    const settings = await Settings.getSettings();

    if (!settings.botEnabled) {
      await bot.answerCallbackQuery(query.id, { text: "🚫 Bot is currently OFF", show_alert: true });
      return;
    }

    const user = await User.findOne({ telegramId });
    if (user && user.banned) {
      await bot.answerCallbackQuery(query.id, { text: "❌ Aapne abhi tak sabhi channels join nahi kiye!", show_alert: true });
      return;
    }

    const pendingNow = await getForcedPendingChannels(telegramId, settings.channels);

    if (pendingNow.length > 0) {
      await bot.answerCallbackQuery(query.id, {
        text: `❌ Ye ${pendingNow.length} channel(s) abhi bhi join nahi hui:\n${pendingNow.map((c) => "• " + c.name).join("\n")}`,
        show_alert: true,
      });
      // Refresh the message so it only shows the channels still pending —
      // if the user already joined some, those disappear from the list.
      await bot
        .editMessageReplyMarkup(joinChannelsKeyboard(pendingNow), { chat_id: chatId, message_id: query.message.message_id })
        .catch(() => {});
      return;
    }

    await bot.answerCallbackQuery(query.id, { text: "✅ Verified! Continuing..." });

    if (user) {
      user.joinedChannels = true;
      await user.save();
    }

    if (settings.verificationMode !== "disabled" && (!user || !user.verified)) {
      if (settings.verificationMode === "captcha") {
        await sendCaptchaPrompt(chatId, telegramId);
      } else {
        await sendVerificationPrompt(chatId, telegramId);
      }
    } else {
      await sendPostVerifyEntry(chatId, telegramId, user);
    }
  }
}

async function sendAlert(telegramId, text) {
  try {
    await bot.sendMessage(telegramId, text, { parse_mode: "Markdown" });
  } catch (err) {
    console.error("sendAlert failed:", err.message);
  }
}

async function banUser(telegramId, reason) {
  const user = await User.findOne({ telegramId });
  if (user) {
    user.banned = true;
    user.banReason = reason || "Verification failed";
    await user.save();
  }
  await sendAlert(telegramId, `⛔ *INSTANT BAN*\n\nAapko bot aur mini app se ban kar diya gaya hai.\nReason: ${reason || "Verification failed"}`);
}

async function editToMiniAppButton(chatId, messageId, telegramId) {
  try {
    await bot.editMessageText(`💰 *WELCOME TO ${APP_NAME}*`, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "🚀 Open Mini App", web_app: { url: `${APP_URL}/index.html?uid=${telegramId}` } }]] },
    });
  } catch (err) {
    console.error("editToMiniAppButton failed:", err.message);
  }
}

async function editToClaimBonusButton(chatId, messageId, telegramId) {
  try {
    await bot.editMessageText(`🎉 *VERIFIED!*\n\nApna welcome bonus claim karo 👇`, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: [[{ text: "🎁 Claim Bonus", web_app: { url: `${APP_URL}/claim.html?uid=${telegramId}` } }]] },
    });
  } catch (err) {
    console.error("editToClaimBonusButton failed:", err.message);
  }
}

// Picks claim-bonus vs mini-app button depending on whether the user has
// already filled the Claim Bonus form.
async function editToPostVerifyButton(chatId, messageId, telegramId, user) {
  await editToMiniAppButton(chatId, messageId, telegramId);
}

// ==================================================
// EXPRESS APP
// ==================================================
const app = express();
app.enable("case sensitive routing");
app.enable("strict routing");
// Express 4 does not forward rejected async route promises automatically.
for(const method of ["get","post"]){
  const original=app[method].bind(app);
  app[method]=(route,...handlers)=>handlers.length?original(route,...handlers.map(fn=>typeof fn==="function"&&fn.length<4?function(req,res,next){try{Promise.resolve(fn(req,res,next)).catch(next)}catch(e){next(e)}}:fn)):original(route);
}
app.use(cors());
if(process.env.MAKER_FACTORY_ENABLED==="true"&&process.env.TENANT_WORKER!=="true"){
  try{require("./maker-factory").mount(app,{connectDB,APP_URL,BOT_TOKEN,ADMIN_TELEGRAM_IDS,MONGO_URI});}
  catch(e){console.error("Maker management startup failed; primary bot remains available:",e.name);}
}
app.use(express.json());
app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));
if(process.env.TENANT_WORKER==="true"){
  const fs=require("node:fs");
  const safeName=APP_NAME.replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));
  app.get(["/","/index.html","/admin.html","/verify.html","/captcha.html"],(req,res)=>{
    const file=req.path==="/"?"index.html":req.path.slice(1);
    const prefix=new URL(APP_URL).pathname;
    let html=fs.readFileSync(path.join(__dirname,"../public",file),"utf8");
    html=html.replace(/Earn Pe/g,()=>safeName);
    // Scope every fetch inside the tenant's own URL. Never route to the primary bot.
    html=html.replace(/fetch\((path|["']\/api\/[^"']+["'])\s*,/g,(_m,arg)=>"fetch("+JSON.stringify(prefix)+"+"+arg+",");
    res.setHeader("Cache-Control","no-store");
    res.type("html").send(html);
  });
}
app.use(express.static(path.join(__dirname, "../public"), {setHeaders(res,file){if(/(?:verify|captcha)\.html$/i.test(file))res.setHeader("Cache-Control","no-store, max-age=0");}}));
// Temporary safe-mode guard: no reward credits, payouts or balance-changing
// actions until Telegram initData authentication and atomic accounting land.
// Keep this guard before the database middleware and all API routes.
const SAFE_MODE = process.env.SAFE_MODE !== "false";
const safeModeBlockedRoutes = new Set([
  "/api/checkin", "/api/claim-bonus", "/api/spin/wheel",
  "/api/giftcode/claim", "/api/scratchcard/claim",
  "/api/withdraw", "/api/withdraw/upi", "/api/giftcard/redeem",
  "/api/admin/balance/add", "/api/admin/balance/deduct",
  "/api/admin/reset-all-balance", "/api/admin/upi/approve",
  "/api/admin/upi/reject"
]);
app.use((req, res, next) => {
  if (SAFE_MODE && req.method === "POST" && safeModeBlockedRoutes.has(req.path)) {
    return res.status(503).json({ error: "Rewards and payouts are temporarily disabled for safety", safeMode: true });
  }
  next();
});
const verificationPaths = new Set(["/api/verify","/api/captcha/generate","/api/captcha/submit","/api/captcha/fallback-check"]);
app.use((req,res,next)=>{
  const protectedPost = new Set([...verificationPaths,"/api/recheck-channels","/api/checkin","/api/claim-bonus","/api/spin/wheel","/api/giftcode/claim","/api/scratchcard/claim","/api/withdraw","/api/withdraw/upi","/api/giftcard/redeem"]);
  const match = req.method==="GET" && req.path.match(/^\/api\/(?:user|refer-history|withdrawals|activity)\/([^/]+)$/);
  if(!match && !(req.method==="POST" && protectedPost.has(req.path))) return next();
  try {
    const crypto = require("node:crypto");
    const p = new URLSearchParams(req.headers["x-telegram-init-data"] || req.body?.initData || "");
    const hash = p.get("hash"); p.delete("hash");
    const check = [...p.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+"="+v).join("\n");
    const key = crypto.createHmac("sha256","WebAppData").update(BOT_TOKEN).digest();
    const expected = crypto.createHmac("sha256",key).update(check).digest();
    const age = Date.now()/1000-Number(p.get("auth_date"));
    if(!hash || !/^[a-f0-9]{64}$/i.test(hash) || !crypto.timingSafeEqual(expected,Buffer.from(hash,"hex")) || !Number.isFinite(age) || age< -60 || age>3600) throw Error("invalid");
    const user = JSON.parse(p.get("user"));
    if(!user.id || String(user.id)!==String(match ? decodeURIComponent(match[1]) : req.body?.telegramId)) throw Error("invalid");
    if(req.body?.chatId && String(req.body.chatId)!==String(user.id)) throw Error("invalid");
    next();
  } catch { res.status(401).json({error:"Open verification from Telegram again"}); }
});
app.get("/api/safe-mode", (_req, res) => res.json({ safeMode: SAFE_MODE, rewardsEnabled: !SAFE_MODE, payoutsEnabled: !SAFE_MODE }));


app.use(async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    console.error("DB connection error:", err.message);
    res.status(503).json({ error: "Database temporarily unavailable" });
  }
});

const financialActions=new Set(["/api/claim-bonus","/api/checkin","/api/spin/wheel","/api/giftcode/claim","/api/scratchcard/claim","/api/withdraw","/api/withdraw/upi","/api/giftcard/redeem"]);
app.use(async(req,res,next)=>{
  if(req.method!=="POST"||!financialActions.has(req.path))return next();
  try{
    const user=await User.findOne({telegramId:req.body.telegramId});
    const settings=await Settings.getSettings();
    if(!user||user.banned||!settings.botEnabled||(!user.verified&&settings.verificationMode!=="disabled"))return res.status(403).json({error:"Account verification required or access restricted"});
    if((await getForcedPendingChannels(user.telegramId,settings.channels)).length)return res.status(403).json({error:"Join required channels before claiming rewards or withdrawing"});
    next();
  }catch(e){next(e)}
});
function checkAdmin(req, res, next) {
  const pass = req.headers["x-admin-password"];
  if (pass !== ADMIN_PASSWORD) return res.status(401).json({ error: "Unauthorized" });
  attachAdminAudit(req,res,"Admin panel (shared password)");
  next();
}

function checkDevVerifyAdmin(req, res, next) {
  const pass = req.headers["x-admin-password"] || req.body.adminPassword || req.query.adminPassword;
  if (pass !== DEV_VERIFY_PASSWORD && pass !== ADMIN_PASSWORD) return res.status(401).json({ error: "Unauthorized" });
  attachAdminAudit(req,res,"Device verification panel");
  next();
}

app.get("/api/devverify/settings", checkDevVerifyAdmin, async (req, res) => {
  const settings = await Settings.getSettings();
  res.json({
    deviceVerificationFailPercent: settings.deviceVerificationFailPercent,
    deviceVerificationFailAction: settings.deviceVerificationFailAction,
  });
});

app.post("/api/devverify/settings", checkDevVerifyAdmin, async (req, res) => {
  const { failPercent, failAction } = req.body;
  const settings = await Settings.getSettings();
  if (failPercent !== undefined) settings.deviceVerificationFailPercent = Math.max(0, Math.min(100, Number(failPercent)));
  if (failAction && ["ban", "no_refer_bonus"].includes(failAction)) settings.deviceVerificationFailAction = failAction;
  await settings.save();
  res.json({
    deviceVerificationFailPercent: settings.deviceVerificationFailPercent,
    deviceVerificationFailAction: settings.deviceVerificationFailAction,
  });
});

// ---------- TELEGRAM WEBHOOK ----------
async function handleChatJoinRequest(joinReq) {
  try {
    const chatId = String(joinReq.chat.id);
    const telegramId = String(joinReq.from.id);

    const settings = await Settings.getSettings();
    const isOurChannel = settings.channels.some((ch) => String(ch.chatId) === chatId || ch.chatId === `@${joinReq.chat.username}`);
    if (!isOurChannel) return;

    const user = await User.findOne({ telegramId });
    if (!user) return;

    if (!user.channelJoinRequests) user.channelJoinRequests = [];
    if (!user.channelJoinRequests.includes(chatId)) {
      user.channelJoinRequests.push(chatId);
      await user.save();
    }
    recordChannelJoin(chatId, telegramId); // fire-and-forget — counts toward the channel's join stat
  } catch (err) {
    console.error("chat_join_request record failed:", err.message);
  }
}

app.post("/api/webhook", (req, res, next) => {
  if (req.headers["x-telegram-bot-api-secret-token"] !== TELEGRAM_WEBHOOK_SECRET) {
    return res.sendStatus(403);
  }
  next();
}, async (req, res) => {
  try {
    const update = req.body;
    const telegramId = update.message?.from?.id ? String(update.message.from.id) : null;

    if (update.message && update.message.text && /^\/start/.test(update.message.text)) {
      await handleStart(update.message);
    } else if (update.message && /^\/admin(?:@\w+)?(?:\s|$)/i.test(update.message.text || "")) {
      const msg = update.message;
      if (msg.chat.type === "private" && ADMIN_TELEGRAM_IDS.includes(telegramId)) {
        await bot.sendMessage(msg.chat.id, "🔐 Admin Panel", { reply_markup: { inline_keyboard: [[{ text: "🛠️ Open Admin Panel", web_app: { url: `${APP_URL}/admin.html` } }]] } });
      } else if (msg.chat.type === "private") {
        await bot.sendMessage(msg.chat.id, "❌ Not authorized.");
      }
    } else if (update.callback_query) {
      await handleCallbackQuery(update.callback_query);
    } else if (update.chat_join_request) {
      await handleChatJoinRequest(update.chat_join_request);
    }
    res.sendStatus(200);
  } catch (err) {
    console.error("Webhook error:", err);
    res.sendStatus(200);
  }
});

app.post("/api/admin/set-webhook", checkAdmin, async (req, res) => {
  try {
    const result = await bot.setWebHook(`${APP_URL}/api/webhook`, {
      allowed_updates: ["message", "callback_query", "chat_join_request"],
      secret_token: TELEGRAM_WEBHOOK_SECRET,
    });
    res.json({ success: result, webhook: `${APP_URL}/api/webhook` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/admin/webhook-info", checkAdmin, async (req, res) => {
  try {
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getWebhookInfo`);
    const data = await response.json();
    res.json({ ok: data.ok, result: data.result ? { url: data.result.url, pending_update_count: data.result.pending_update_count, last_error_message: data.result.last_error_message } : undefined });
  } catch (err) {
    res.status(500).json({ error: "Could not fetch webhook status" });
  }
});

// ---------- USER-FACING API ----------

app.get("/api/user/:telegramId", async (req, res) => {
  const { telegramId } = req.params;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });

  const settings = await Settings.getSettings();
  const t = today();
  const withdrawalsLeft =
    user.lastWithdrawDate === t ? Math.max(0, settings.withdrawalsPerDay - user.withdrawalsToday) : settings.withdrawalsPerDay;

  const pendingChannels = await getForcedPendingChannels(telegramId, settings.channels);
  const channelsJoined = pendingChannels.length === 0;

  const walletCooldownMs = (settings.walletWithdrawCooldownMinutes || 0) * 60000;
  const walletCooldownRemaining = user.lastWalletWithdrawAt
    ? Math.max(0, Math.ceil((walletCooldownMs - (Date.now() - new Date(user.lastWalletWithdrawAt).getTime())) / 1000))
    : 0;
  const upiCooldownMs = (settings.upiWithdrawCooldownMinutes || 0) * 60000;
  const upiCooldownRemaining = user.lastUpiWithdrawAt
    ? Math.max(0, Math.ceil((upiCooldownMs - (Date.now() - new Date(user.lastUpiWithdrawAt).getTime())) / 1000))
    : 0;
  const giftCardCooldownMs = (settings.giftCardCooldownMinutes || 0) * 60000;
  const giftCardCooldownRemaining = user.lastGiftCardWithdrawAt
    ? Math.max(0, Math.ceil((giftCardCooldownMs - (Date.now() - new Date(user.lastGiftCardWithdrawAt).getTime())) / 1000))
    : 0;

  res.json({
    telegramId: user.telegramId,
    balance: user.balance,
    verified: user.verified,
    banned: user.banned,
    referCount: user.referCount,

    channelsJoined,
    pendingChannels,

    claimedBonus: user.claimedBonus,
    welcomeBonus: { enabled: settings.welcomeBonusEnabled === true, type: settings.welcomeBonusType, fixed: settings.welcomeBonusFixed, scratchMin: settings.welcomeBonusScratchMin, scratchMax: settings.welcomeBonusScratchMax, diceMin: settings.welcomeBonusDiceMin, diceMax: settings.welcomeBonusDiceMax, claim: user.welcomeBonusClaim || null },
    realName: user.realName,
    username: user.username,
    firstName: user.firstName,
    profilePhotoUrl: await getUserPhotoUrl(telegramId),

    referMode: settings.referMode,
    referAmount: settings.referAmount,

    spinChances: user.spinChances || 0,
    spinWheelSegments: settings.spinWheelSegments,
    pendingScratchCards: user.pendingScratchCards || 0,

    minReferralsForWithdrawal: settings.minReferralsForWithdrawal,
    maxWithdrawalAmount: settings.maxWithdrawalAmount,
    withdrawalEligible: user.referCount >= (settings.minReferralsForWithdrawal || 0),

    withdrawMin: settings.walletMin,
    withdrawMax: settings.walletMax,
    withdrawalsLeft,
    withdrawWalletEnabled: settings.withdrawWalletEnabled,
    withdrawUpiEnabled: settings.withdrawUpiEnabled,
    walletMin: settings.walletMin,
    walletMax: settings.walletMax,
    walletWithdrawTaxPercent: settings.walletWithdrawTaxPercent,
    walletCooldownRemaining,
    upiMin: settings.upiMin,
    upiMax: settings.upiMax,
    upiWithdrawTaxPercent: settings.upiWithdrawTaxPercent,
    upiCooldownRemaining,
    withdrawGiftCardEnabled: settings.withdrawGiftCardEnabled,
    giftCardCooldownRemaining,
    gateways: settings.gateways.map((g) => ({ id: g._id, name: g.name })),

    botUsername: BOT_USERNAME,
    botEnabled: settings.botEnabled,

    verificationMode: settings.verificationMode,
    dailyCheckinEnabled: settings.dailyCheckinEnabled,
    dailyCheckinAmount: settings.dailyCheckinAmount,
    canCheckinToday: user.lastCheckinDate !== today(),
    checkinStreak: user.checkinStreak || 0,
  });
});

app.post("/api/recheck-channels", async (req, res) => {
  const { telegramId } = req.body;
  const settings = await Settings.getSettings();
  const pendingChannels = await getForcedPendingChannels(telegramId, settings.channels);
  const channelsJoined = pendingChannels.length === 0;
  const user = await User.findOne({ telegramId });
  if (user) {
    user.joinedChannels = channelsJoined;
    await user.save();
  }
  res.json({ channelsJoined, pendingChannels });
});

app.get("/api/refer-history/:telegramId", async (req, res) => {
  const { telegramId } = req.params;
  const referred = await User.find({ referredBy: telegramId })
    .sort({ createdAt: -1 })
    .limit(200)
    .select("telegramId username firstName verified banned createdAt");

  const list = referred.map((u) => ({
    telegramId: u.telegramId,
    name: u.firstName || u.username || "User",
    status: u.banned ? "banned" : u.verified ? "verified" : "pending",
    joinedAt: u.createdAt,
  }));

  res.json({
    total: list.length,
    verified: list.filter((u) => u.status === "verified").length,
    banned: list.filter((u) => u.status === "banned").length,
    pending: list.filter((u) => u.status === "pending").length,
    list,
  });
});

app.get("/api/leaderboard", async (req, res) => {
  const settings = await Settings.getSettings();
  const displayCount = Math.max(1, settings.leaderboardDisplayCount || 20);
  const rewardCount = Math.max(0, settings.leaderboardRewardCount || 0);

  const topUsers = await User.find({ banned: false, referCount: { $gt: 0 } })
    .sort({ referCount: -1 })
    .limit(displayCount)
    .select("telegramId username firstName referCount");

  const top3 = topUsers.slice(0, 3);
  const rest = topUsers.slice(3, displayCount);

  const top3WithPhotos = await Promise.all(
    top3.map(async (u, i) => ({
      telegramId: u.telegramId,
      name: u.firstName || u.username || "User",
      referCount: u.referCount,
      photoUrl: await getUserPhotoUrl(u.telegramId),
      reward: i < rewardCount ? settings.leaderboardRewards[i] || 0 : 0,
    }))
  );

  res.json({
    top3: top3WithPhotos,
    rest: rest.map((u, i) => ({
      rank: i + 4,
      telegramId: u.telegramId,
      name: u.firstName || u.username || "User",
      referCount: u.referCount,
      reward: i + 3 < rewardCount ? settings.leaderboardRewards[i + 3] || 0 : 0,
    })),
    displayCount,
    rewardCount,
    rewards: settings.leaderboardRewards,
    prizeBy: settings.leaderboardPrizeBy,
    sponsor: settings.leaderboardSponsor,
    poweredBy: POWERED_BY_HANDLE,
  });
});

// Device signals are advisory: shared IPs, GPU strings and canvas alone are not account identity.
function deviceSignal(value){return typeof value==="string"&&value.length<=256?value.trim():""}
async function evaluateDeviceRisk(telegramId,signals){
  const {fingerprint,canvasFingerprint,webglFingerprint}=signals;
  if(!fingerprint||!canvasFingerprint)return false;
  // Require two matching signals on another verified account. Do not count banned or failed attempts as proof.
  const filter={telegramId:{$ne:telegramId},verified:true,banned:false,deviceFingerprint:fingerprint,canvasFingerprint};
  if(webglFingerprint)filter.webglFingerprint=webglFingerprint;
  return !!await User.exists(filter);
}
app.post("/api/verify",async(req,res)=>{
  const {telegramId,passed,chatId,messageId}=req.body;
  try{
    const user=await User.findOne({telegramId});
    if(!user)return res.status(404).json({error:"User not found. Open /start again."});
    if(user.banned)return res.status(403).json({banned:true,reason:user.banReason||"Account banned by admin"});
    const settings=await Settings.getSettings();
    if(!settings.botEnabled)return res.status(403).json({error:"Bot is temporarily disabled"});
    if(user.verified){if(chatId&&messageId)await editToPostVerifyButton(chatId,messageId,telegramId,user);return res.json({verified:true})}
    if(settings.verificationMode==="captcha")return res.json({challengeRequired:true,reason:"Complete the security check."});
    if(settings.verificationMode==="disabled"&&!user.deviceVerificationChallenge){await finishVerification(user,settings,true);if(chatId&&messageId)await editToPostVerifyButton(chatId,messageId,telegramId,user);return res.json({verified:true})}
    const fingerprint=deviceSignal(req.body.fingerprint),canvasFingerprint=deviceSignal(req.body.canvasFingerprint),webglFingerprint=deviceSignal(req.body.webglFingerprint);
    const duplicate=await evaluateDeviceRisk(telegramId,{fingerprint,canvasFingerprint,webglFingerprint});
    // A client-side check is not a reliable proof of fraud; use a server-issued challenge rather than a ban.
    // Never randomly penalize genuine users. Device risk only triggers a challenge.
    const configuredRoll=false;
    const holdReferral=!!user.deviceVerificationHoldReferral||duplicate||(configuredRoll&&settings.deviceVerificationFailAction==="no_refer_bonus");
    const challenge=!!user.deviceVerificationChallenge||passed!==true||!fingerprint||!canvasFingerprint||duplicate||(configuredRoll&&settings.deviceVerificationFailAction==="ban");
    const patch={deviceVerificationChallenge:challenge,deviceVerificationHoldReferral:holdReferral};
    if(fingerprint)patch.deviceFingerprint=fingerprint;
    if(canvasFingerprint)patch.canvasFingerprint=canvasFingerprint;
    if(webglFingerprint)patch.webglFingerprint=webglFingerprint;
    // Persist before completion so a retry cannot clear an existing challenge or referral hold.
    const update={$inc:{__v:1},$set:{}};
    for(const [k,v] of Object.entries(patch)){if(k==="deviceVerificationChallenge"||k==="deviceVerificationHoldReferral"){if(v)update.$set[k]=true}else update.$set[k]=v}
    if(!Object.keys(update.$set).length)delete update.$set;
    const saved=await User.findOneAndUpdate({_id:user._id,verified:false,banned:false},update,{new:true});
    if(!saved){const current=await User.findById(user._id);if(current?.banned)return res.status(403).json({banned:true,reason:current.banReason||"Account banned"});if(current?.verified)return res.json({verified:true});return res.status(409).json({error:"Please retry verification."})}
    if(saved.deviceVerificationChallenge)return res.json({challengeRequired:true,reason:"An extra security check is needed. Your account is not banned."});
    await finishVerification(saved,settings,!saved.deviceVerificationHoldReferral);
    if(chatId&&messageId)await editToPostVerifyButton(chatId,messageId,telegramId,saved);
    res.json({verified:true,referralHeld:!!saved.deviceVerificationHoldReferral});
  }catch(err){console.error("Device verification error:",err.name||"Error");res.status(503).json({error:"Verification temporarily unavailable. Please try again."})}
});

// Mark verified and credit the referrer in the same database transaction.
async function finishVerification(user, settings, credit, captcha=false){
  const result=await inTransaction(async session=>{
    const filter={_id:user._id,verified:false,banned:false};
    if(!captcha)filter.deviceVerificationChallenge={$ne:true};
    if(captcha){filter.captchaAnswer=user.captchaAnswer;filter.captchaExpiresAt={$gt:new Date()};}
    const verified=await User.findOneAndUpdate(filter,{$set:{verified:true,captchaAnswer:null,captchaExpiresAt:null},$inc:{__v:1}},{new:true,session});
    if(!verified){const current=await User.findById(user._id).session(session);if(current?.verified&&!current.banned)return null;throw Error("Verification changed; reopen and retry");}
    await writeUserActivity(session,verified.telegramId,"verification","Account verified",{status:"completed"});
    if(SAFE_MODE||!credit||verified.deviceVerificationHoldReferral||!verified.referredBy||verified.referredBy===verified.telegramId)return null;
    const ref=await User.findOne({telegramId:verified.referredBy,banned:false}).session(session);
    if(!ref)return null;
    const inc={referCount:1,__v:1};
    if(settings.referMode==="chance")inc.spinChances=1;
    else{
      if(!Number.isFinite(settings.referAmount)||settings.referAmount<0)throw Error("Invalid referral reward");
      inc.balance=settings.referAmount;
      if(settings.scratchCardReferThreshold>0&&(ref.referCount+1)%settings.scratchCardReferThreshold===0)inc.pendingScratchCards=1;
    }
    await User.updateOne({_id:ref._id},{$inc:inc},{session});
    await writeUserActivity(session,ref.telegramId,"referral_reward",inc.spinChances?"Referral spin chance":"Referral reward",{...(inc.balance!==undefined?{amount:inc.balance}:{}),detail:inc.spinChances?"1 spin chance earned":inc.pendingScratchCards?"Scratch card also earned":"Eligible referral",reference:String(verified.telegramId),status:"credited"});
    return {id:ref.telegramId,amount:inc.balance,spin:!!inc.spinChances,scratch:!!inc.pendingScratchCards};
  });
  if(result){
    await sendAlert(result.id,result.spin?"🎉 1 Spin credited":"🎉 ₹"+result.amount+" referral reward credited").catch(()=>{});
    if(result.scratch)await bot.sendMessage(result.id,"🎊 Scratch card earned! Open your Mini App.").catch(()=>{});
  }
}

// ---------- CAPTCHA VERIFICATION ----------

function generateCaptcha() {
  const termCount = 5;
  const numbers = [];
  const ops = [];
  for (let i = 0; i < termCount; i++) numbers.push(Math.floor(Math.random() * 90) + 10); // 10-99
  for (let i = 0; i < termCount - 1; i++) ops.push(Math.random() < 0.5 ? "+" : "-");

  let expression = String(numbers[0]);
  let answer = numbers[0];
  for (let i = 0; i < ops.length; i++) {
    expression += `${ops[i]}${numbers[i + 1]}`;
    answer = ops[i] === "+" ? answer + numbers[i + 1] : answer - numbers[i + 1];
  }

  const optionsSet = new Set([answer]);
  while (optionsSet.size < 10) {
    const offset = Math.floor(Math.random() * 41) - 20; // +/- 20
    const candidate = answer + offset;
    if (offset !== 0) optionsSet.add(candidate);
  }
  const options = Array.from(optionsSet).sort(() => Math.random() - 0.5);

  return { expression, answer, options };
}

app.post("/api/captcha/generate", async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ banned: true, reason: user.banReason || "Account banned by admin", error: "Account banned. Please contact admin." });
  if (user.verified) return res.json({ alreadyVerified: true });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({error:"Bot is temporarily disabled"});
  if (settings.verificationMode !== "captcha" && !user.deviceVerificationChallenge) return res.status(403).json({error:"Open device verification from the bot first."});
  const { expression, answer, options } = generateCaptcha();

  user.captchaAnswer = answer;
  user.captchaExpiresAt = new Date(Date.now() + settings.captchaTimeSeconds * 1000);
  await user.save();

  res.json({ expression, options, timeSeconds: settings.captchaTimeSeconds });
});

app.post("/api/captcha/submit", async (req, res) => {
  const { telegramId, selectedAnswer, chatId, messageId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ banned: true, reason: user.banReason || "Account banned by admin", error: "Account banned. Please contact admin." });
  if (user.verified) return res.json({ passed: true, alreadyVerified: true });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({error:"Bot is temporarily disabled"});
  if (settings.verificationMode !== "captcha" && !user.deviceVerificationChallenge) return res.status(403).json({error:"Open device verification from the bot first."});
  const expired = !user.captchaExpiresAt || Date.now() > new Date(user.captchaExpiresAt).getTime();
  const correct = !expired && Number(selectedAnswer) === user.captchaAnswer;

  if (correct) {
    await finishVerification(user, settings, !user.deviceVerificationHoldReferral, true);
    if (chatId && messageId) await editToPostVerifyButton(chatId, messageId, telegramId, user);

    return res.json({ passed: true, referralHeld: !!user.deviceVerificationHoldReferral });
  }

  // Consume the challenge on a failed answer; a fresh question is needed for retry.
  await User.updateOne({_id:user._id,captchaAnswer:user.captchaAnswer,captchaExpiresAt:user.captchaExpiresAt,verified:false},{$set:{captchaAnswer:null,captchaExpiresAt:null},$inc:{__v:1}});
  res.json({
    passed: false,
    reason: expired ? "timeout" : "wrong",
    fallbackChannel: settings.verificationMode==="captcha" && !user.deviceVerificationChallenge && settings.captchaForceChannel?.chatId ? settings.captchaForceChannel : null,
  });
});

app.post("/api/captcha/fallback-check", async (req, res) => {
  const { telegramId, chatId, messageId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ banned: true, reason: user.banReason || "Account banned by admin", error: "Account banned. Please contact admin." });
  if (user.verified) return res.json({ joined: true, verified: true });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled || settings.verificationMode !== "captcha" || user.deviceVerificationChallenge) return res.status(403).json({error:"Complete the security check instead."});
  const ch = settings.captchaForceChannel;
  if (!ch?.chatId) return res.status(400).json({ error: "Captcha fallback channel not configured" });

  let joined = false;
  if (user.channelJoinRequests?.includes(String(ch.chatId))) {
    joined = true;
  } else {
    try {
      const member = await bot.getChatMember(ch.chatId, telegramId);
      joined = !["left", "kicked"].includes(member.status);
    } catch (e) {
      joined = false;
    }
  }

  if (!joined) return res.json({ joined: false, channel: ch });

  // Passed via the fallback channel, not a clean captcha pass — mark it,
  // finish verification, but deliberately DO NOT credit the referrer.
  user.verified = true;
  user.verifiedViaFallbackChannel = true;
  user.captchaAnswer = null;
  user.captchaExpiresAt = null;
  await user.save();

  if (chatId && messageId) await editToPostVerifyButton(chatId, messageId, telegramId, user);

  res.json({ joined: true, verified: true });
});

// ---------- DAILY CHECK-IN ----------

app.post("/api/checkin", async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Bot is currently off" });
  if (!settings.dailyCheckinEnabled) return res.status(403).json({ error: "Daily check-in is currently off" });

  const t = today();
  if (user.lastCheckinDate === t) return res.status(400).json({ error: "Aap aaj already check-in kar chuke ho" });

  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  user.checkinStreak = user.lastCheckinDate === yesterday ? user.checkinStreak + 1 : 1;
  user.lastCheckinDate = t;
  user.balance += settings.dailyCheckinAmount;
  await inTransaction(async session=>{await updateActivityUser(session,user,{balance:user.balance,lastCheckinDate:user.lastCheckinDate,checkinStreak:user.checkinStreak});await writeUserActivity(session,telegramId,"daily_checkin","Daily check-in",{amount:settings.dailyCheckinAmount,balance:user.balance,status:"credited"});});

  await sendAlert(telegramId, `🎯 *Daily Check-in!*\n\n+₹${settings.dailyCheckinAmount}\n🔥 Streak: ${user.checkinStreak} din\n💰 Balance: ₹${user.balance}`);

  res.json({ success: true, amount: settings.dailyCheckinAmount, balance: user.balance, streak: user.checkinStreak });
});

// ---------- CLAIM BONUS (one-time, right after verification) ----------

function bonusCents(value){
  if(typeof value!=="number"&&typeof value!=="string")return null;
  const str=String(value).trim();
  if(!/^\d+(?:\.\d{1,2})?$/.test(str))return null;
  const cents=Math.round(Number(str)*100);
  return Number.isSafeInteger(cents)&&cents>=1&&cents<=10000000?cents:null;
}
function bonusWholeRupees(value){
  if(typeof value!=="number"&&typeof value!=="string")return null;
  const raw=String(value).trim();
  if(!/^\d+$/.test(raw))return null;
  const amount=Number(raw);
  return Number.isSafeInteger(amount)&&amount>=1&&amount<=100000?amount:null;
}
function welcomeBonusConfig(settings){
  const type=settings.welcomeBonusType;
  const fixed=bonusCents(settings.welcomeBonusFixed),min=bonusWholeRupees(settings.welcomeBonusScratchMin),max=bonusWholeRupees(settings.welcomeBonusScratchMax);
  const diceMin=bonusWholeRupees(settings.welcomeBonusDiceMin),diceMax=bonusWholeRupees(settings.welcomeBonusDiceMax);
  if(type==="fixed"&&fixed!==null)return {type,fixed};
  if(type==="scratch"&&min!==null&&max!==null&&min<=max)return {type,min,max};
  if(type==="dice"&&diceMin!==null&&diceMax!==null&&diceMin<diceMax)return {type,min:diceMin,max:diceMax};
  return null;
}
function drawWelcomeBonus(config,randomInt=require("node:crypto").randomInt){
  if(config.type==="fixed")return {type:"fixed",amount:config.fixed/100};
  if(config.type==="scratch")return {type:"scratch",amount:randomInt(config.min,config.max+1)};
  const face=randomInt(1,7);
  return {type:"dice",amount:randomInt(config.min,config.max+1),diceFace:face};
}
app.post("/api/claim-bonus",async(req,res)=>{
  const {telegramId}=req.body;
  const settings=await Settings.getSettings();
  const user=await User.findOne({telegramId});
  if(!user||user.banned||!settings.botEnabled||(!user.verified&&settings.verificationMode!=="disabled"))return res.status(403).json({error:"Verification required or access restricted."});
  if(user.claimedBonus){
    if(user.welcomeBonusClaim)return res.json({success:true,alreadyClaimed:true,...user.welcomeBonusClaim.toObject(),balance:user.balance});
    return res.status(409).json({error:"Welcome bonus already claimed."});
  }
  if(!settings.welcomeBonusEnabled)return res.status(403).json({error:"Welcome bonus is disabled."});
  const config=welcomeBonusConfig(settings);
  if(!config)return res.status(503).json({error:"Welcome bonus configuration unavailable. Admin must save valid reward amounts."});
  if(req.body.type!==config.type)return res.status(409).json({error:"Bonus type changed. Refresh and try again."});
  const reward={...drawWelcomeBonus(config),claimedAt:new Date()};
  const filter={_id:user._id,banned:false,claimedBonus:{$ne:true}};
  if(settings.verificationMode!=="disabled")filter.verified=true;
  const updated=await User.findOneAndUpdate(filter,{$set:{claimedBonus:true,welcomeBonusClaim:reward},$inc:{balance:reward.amount,__v:1}},{new:true,runValidators:true});
  if(!updated){
    const current=await User.findById(user._id);
    if(current&&!current.banned&&current.claimedBonus&&current.welcomeBonusClaim)return res.json({success:true,alreadyClaimed:true,...current.welcomeBonusClaim.toObject(),balance:current.balance});
    return res.status(409).json({error:"Claim could not complete. Refresh and retry."});
  }
  res.json({success:true,...reward,balance:updated.balance});
});

// ---------- SPIN WHEEL (referral chance reward) ----------

app.post("/api/spin/wheel", async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Bot is currently off" });
  if (!user.spinChances || user.spinChances <= 0) return res.status(400).json({ error: "No spin chances left" });

  const segments = settings.spinWheelSegments && settings.spinWheelSegments.length ? settings.spinWheelSegments : [10];
  const segmentIndex = Math.floor(Math.random() * segments.length);
  const reward = segments[segmentIndex];

  user.spinChances -= 1;
  user.balance += reward;
  await inTransaction(async session=>{await updateActivityUser(session,user,{balance:user.balance,spinChances:user.spinChances});await writeUserActivity(session,telegramId,"spin","Spin wheel reward",{amount:reward,balance:user.balance,status:"credited"});});

  await sendAlert(telegramId, `🎡 *Spin Wheel Win!*\n\n+₹${reward}\n💰 Balance: ₹${user.balance}`);

  res.json({ segmentIndex, segments, reward, balance: user.balance, spinChancesLeft: user.spinChances });
});

// ---------- GIFT CODE ----------

app.post("/api/giftcode/claim", async (req, res) => {
  const { telegramId, code } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Bot is currently off" });

  const gift = await GiftCode.findOne({ code: (code || "").trim().toUpperCase() });
  if (!gift || !gift.active) return res.status(404).json({ error: "Invalid or expired gift code" });
  if (gift.claimedBy.includes(telegramId)) return res.status(400).json({ error: "Aap ye code pehle hi claim kar chuke ho" });
  if (gift.claimedBy.length >= gift.maxClaims) {
    gift.active = false;
    await gift.save();
    return res.status(400).json({ error: "Gift code claim limit khatam ho gaya" });
  }

  gift.claimedBy.push(telegramId);
  if (gift.claimedBy.length >= gift.maxClaims) gift.active = false;
  user.balance += gift.amountPerUser;
  await inTransaction(async session => {
    const claimed = await GiftCode.updateOne({_id:gift._id,active:true,claimedBy:{$ne:telegramId},$expr:{$lt:[{$size:"$claimedBy"},"$maxClaims"]}},{$addToSet:{claimedBy:telegramId},$inc:{__v:1}},{session});
    if(!claimed.modifiedCount) throw Error("Gift code already claimed or exhausted");
    const credited=await User.updateOne({_id:user._id,banned:false},{$inc:{balance:gift.amountPerUser,__v:1}},{session});
    if(!credited.modifiedCount) throw Error("Account unavailable");
    await writeUserActivity(session,telegramId,"gift_code","Gift code reward",{amount:gift.amountPerUser,reference:String(gift._id),status:"credited"});
  });

  await sendAlert(telegramId, `🎁 *Gift Code Claimed!*\n\n+₹${gift.amountPerUser} aapke balance me add ho gaya.\n💰 Balance: ₹${user.balance}`);

  res.json({ success: true, amount: gift.amountPerUser, balance: user.balance });
});

// ---------- SCRATCH CARD ----------

app.post("/api/scratchcard/claim", async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });
  if (!user.pendingScratchCards || user.pendingScratchCards <= 0) return res.status(400).json({ error: "No scratch card available" });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Bot is currently off" });

  const min = settings.scratchCardMinReward;
  const max = settings.scratchCardMaxReward;
  const reward = Math.round((Math.random() * (max - min) + min) * 100) / 100;

  user.pendingScratchCards -= 1;
  user.balance += reward;
  await inTransaction(async session=>{await updateActivityUser(session,user,{balance:user.balance,pendingScratchCards:user.pendingScratchCards});await writeUserActivity(session,telegramId,"scratch","Referral scratch reward",{amount:reward,balance:user.balance,status:"credited"});});

  await sendAlert(telegramId, `🎟️ *Scratch Card Opened!*\n\n+₹${reward} credited\n💰 Balance: ₹${user.balance}`);

  res.json({ success: true, reward, balance: user.balance, cardsLeft: user.pendingScratchCards });
});

// ---------- WITHDRAW — WALLET (instant) ----------

app.post("/api/withdraw", async (req, res) => {
  const { telegramId, walletNumber, gatewayId, amount } = req.body;
  const requestKey=String(req.body.requestKey||"");
  if(!/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey))return res.status(400).json({error:"Invalid request key; reopen Mini App"});
  const existing=await WithdrawalRequest.findOne({telegramId,requestKey});
  if(existing)return res.json({success:true,status:existing.status,requestId:existing.id,payoutAmount:existing.payoutAmount});
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Bot is currently off" });
  if (!settings.withdrawWalletEnabled) return res.status(403).json({ error: "Wallet withdrawal is currently off" });

  const cooldownMs = (settings.walletWithdrawCooldownMinutes || 0) * 60000;
  if (user.lastWalletWithdrawAt && Date.now() - new Date(user.lastWalletWithdrawAt).getTime() < cooldownMs) {
    const remainingMin = Math.ceil((cooldownMs - (Date.now() - new Date(user.lastWalletWithdrawAt).getTime())) / 60000);
    return res.status(400).json({ error: `Cooldown active — ${remainingMin} minute(s) baad try karo` });
  }

  const t = today();
  if (user.lastWithdrawDate !== t) {
    user.withdrawalsToday = 0;
    user.lastWithdrawDate = t;
  }
  if (user.withdrawalsToday >= settings.withdrawalsPerDay) return res.status(400).json({ error: "Daily withdrawal limit reached" });
  if (!/^\d{10}$/.test(walletNumber)) return res.status(400).json({ error: "Wallet number must be exactly 10 digits" });

  if ((settings.minReferralsForWithdrawal || 0) > 0 && user.referCount < settings.minReferralsForWithdrawal) {
    return res.status(400).json({
      error: `You need at least ${settings.minReferralsForWithdrawal} referrals to withdraw (you have ${user.referCount})`,
    });
  }

  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0 || Math.abs(amt * 100 - Math.round(amt * 100)) > 1e-7) return res.status(400).json({ error: "Invalid amount" });
  if (amt < settings.walletMin || amt > settings.walletMax) {
    return res.status(400).json({ error: `Amount must be between ₹${settings.walletMin} and ₹${settings.walletMax}` });
  }
  if (settings.maxWithdrawalAmount > 0 && amt > settings.maxWithdrawalAmount) {
    return res.status(400).json({ error: `Max withdrawal amount is ₹${settings.maxWithdrawalAmount}` });
  }
  if (amt > user.balance) return res.status(400).json({ error: "Insufficient balance" });

  const gateway = settings.gateways.id(gatewayId);
  if (!gateway) return res.status(400).json({ error: "Invalid gateway selected" });

  const taxPercent = settings.walletWithdrawTaxPercent || 0;
  const taxAmount = Math.round(((amt * taxPercent) / 100) * 100) / 100;
  const payoutAmount = Math.round((amt - taxAmount) * 100) / 100;

  if (!user.verified && settings.verificationMode !== "disabled") return res.status(403).json({error:"Verification required"});
  const payoutUrl = gateway.apiUrl.replace("{wallet}",encodeURIComponent(walletNumber)).replace("{amount}",String(payoutAmount));
  if (!Number.isFinite(payoutAmount)||payoutAmount<=0) return res.status(400).json({error:"Invalid payout amount"});
  try {if(new URL(payoutUrl).protocol!=="https:") throw Error();} catch {return res.status(400).json({error:"Gateway requires a valid HTTPS URL"});}
  // Reserve funds and persist the request before the single external call.
  const request = await inTransaction(async session => {
    const changed=await User.updateOne({_id:user._id,__v:user.__v,banned:false,balance:{$gte:amt}},{$inc:{balance:-amt,__v:1},$set:{withdrawalsToday:user.withdrawalsToday+1,lastWithdrawDate:t,lastWalletWithdrawAt:new Date(),walletNumber}},{session});
    if(!changed.modifiedCount) throw Error("Balance changed; reload before retrying");
    const [doc]=await WithdrawalRequest.create([{telegramId,requestKey,method:"wallet",walletNumber,gatewayName:gateway.name,amount:amt,taxPercent,taxAmount,payoutAmount,status:"processing"}],{session});
    return doc;
  });
  let result="pending";
  try {
    const response=await fetch(payoutUrl,{signal:AbortSignal.timeout(20000),redirect:"error"});
    if(response.ok)result=parseGatewayResult(await response.text());
  } catch { /* Unknown result: never retry or refund automatically. */ }
  const finalStatus=result==="success"?"approved":result==="failed"?"rejected":"pending";
  await inTransaction(async session=>{
    const doc=await WithdrawalRequest.findOneAndUpdate({_id:request._id,status:"processing"},{$set:{status:finalStatus}},{new:true,session});
    if(!doc)throw Error("Payout state changed");
    if(result==="success")await WithdrawalLog.create([{telegramId,method:"wallet",amount:amt,gatewayName:gateway.name}],{session});
    if(result==="failed"){const refunded=await User.updateOne({_id:user._id},{$inc:{balance:amt,__v:1}},{session});if(!refunded.matchedCount)throw Error("Refund account missing");}
  });
  if(result==="pending")for(const id of ADMIN_TELEGRAM_IDS)await bot.sendMessage(id,"Wallet payout outcome unknown. Verify provider before marking paid or refunding: "+request.id).catch(()=>{});
  await sendAlert(telegramId,result==="success"?"✅ Wallet payout successful: ₹"+payoutAmount:result==="failed"?"❌ Wallet payout failed. ₹"+amt+" refunded.":"Wallet payout pending confirmation. Do not retry.").catch(()=>{});
  res.json({success:result!=="failed",status:finalStatus,requestId:request.id,balance:user.balance-(result==="failed"?0:amt),payoutAmount});

});

// ---------- WITHDRAW — UPI (manual, admin-approved) ----------

app.post("/api/withdraw/upi", async (req, res) => {
  const { telegramId, upiId, amount } = req.body;
  const requestKey=String(req.body.requestKey||"");
  if(!/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey))return res.status(400).json({error:"Invalid request key; reopen Mini App"});
  const existing=await WithdrawalRequest.findOne({telegramId,requestKey});
  if(existing)return res.json({success:true,status:existing.status,requestId:existing.id,payoutAmount:existing.payoutAmount});
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Bot is currently off" });
  if (!settings.withdrawUpiEnabled) return res.status(403).json({ error: "UPI withdrawal is currently off" });

  const cooldownMs = (settings.upiWithdrawCooldownMinutes || 0) * 60000;
  if (user.lastUpiWithdrawAt && Date.now() - new Date(user.lastUpiWithdrawAt).getTime() < cooldownMs) {
    const remainingMin = Math.ceil((cooldownMs - (Date.now() - new Date(user.lastUpiWithdrawAt).getTime())) / 60000);
    return res.status(400).json({ error: `Cooldown active — ${remainingMin} minute(s) baad try karo` });
  }

  const t = today();
  if (user.lastWithdrawDate !== t) {
    user.withdrawalsToday = 0;
    user.lastWithdrawDate = t;
  }
  if (user.withdrawalsToday >= settings.withdrawalsPerDay) return res.status(400).json({ error: "Daily withdrawal limit reached" });

  const cleanUpi = (upiId || "").trim();
  if (!/^[\w.\-]{2,256}@[a-zA-Z]{2,64}$/.test(cleanUpi)) return res.status(400).json({ error: "Valid UPI ID enter karo (e.g. name@bank)" });

  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0 || Math.abs(amt * 100 - Math.round(amt * 100)) > 1e-7) return res.status(400).json({ error: "Invalid amount" });
  if (amt < settings.upiMin || amt > settings.upiMax) {
    return res.status(400).json({ error: `Amount must be between ₹${settings.upiMin} and ₹${settings.upiMax}` });
  }
  if (amt > user.balance) return res.status(400).json({ error: "Insufficient balance" });

  const taxPercent = settings.upiWithdrawTaxPercent || 0;
  const taxAmount = Math.round(((amt * taxPercent) / 100) * 100) / 100;
  const payoutAmount = Math.round((amt - taxAmount) * 100) / 100;

  if (!user.verified && settings.verificationMode !== "disabled") return res.status(403).json({error:"Verification required"});
  if (user.referCount < (settings.minReferralsForWithdrawal||0) || (settings.maxWithdrawalAmount>0 && amt>settings.maxWithdrawalAmount)) return res.status(400).json({error:"Withdrawal eligibility not met"});
  const reqDoc = await inTransaction(async session => {
    const changed=await User.updateOne({_id:user._id,__v:user.__v,banned:false,balance:{$gte:amt}},{$inc:{balance:-amt,__v:1},$set:{withdrawalsToday:user.withdrawalsToday+1,lastWithdrawDate:t,lastUpiWithdrawAt:new Date()}},{session});
    if(!changed.modifiedCount) throw Error("Balance changed; reload before retrying");
    const [doc]=await WithdrawalRequest.create([{telegramId,requestKey,upiId:cleanUpi,amount:amt,taxPercent,taxAmount,payoutAmount,status:"pending"}],{session});
    return doc;
  });
  user.balance -= amt;

  const text = `🟡 *New UPI Withdrawal Request*\n\n👤 User ID: \`${telegramId}\`\n💰 Amount: ₹${amt}\n🧾 Tax (${taxPercent}%): ₹${taxAmount}\n💵 Pay: ₹${payoutAmount}\n🏦 UPI ID: \`${cleanUpi}\``;
  const buttons = {
    inline_keyboard: [[{ text: "✅ Approve", callback_data: `upi_approve_${reqDoc._id}` }, { text: "❌ Reject", callback_data: `upi_reject_${reqDoc._id}` }]],
  };

  reqDoc.adminMessages = [];
  for (const adminId of ADMIN_TELEGRAM_IDS) {
    try {
      const adminMsg = await bot.sendMessage(adminId, text, { parse_mode: "Markdown", reply_markup: buttons });
      reqDoc.adminMessages.push({ chatId: String(adminMsg.chat.id), messageId: adminMsg.message_id });
    } catch (e) {
      console.error("admin notify failed", e.message);
    }
  }

  if (settings.payoutChannel?.chatId) {
    try {
      const chMsg = await bot.sendMessage(settings.payoutChannel.chatId, text, { parse_mode: "Markdown", reply_markup: buttons });
      reqDoc.channelMsgChatId = String(chMsg.chat.id);
      reqDoc.channelMsgId = chMsg.message_id;
    } catch (e) {
      console.error("channel notify failed", e.message);
    }
  }
  await reqDoc.save();

  res.json({ success: true, requestId: reqDoc._id, taxAmount, payoutAmount, balance: user.balance });
});

// ---------- WITHDRAW — GOOGLE PLAY GIFT CARD (manual, admin-approved) ----------

// GET available denominations (only ones with unclaimed codes in stock)
app.get("/api/giftcard/denominations", async (req, res) => {
  const settings = await Settings.getSettings();
  if (!settings.withdrawGiftCardEnabled) return res.json({ enabled: false, denominations: [] });

  const agg = await GiftCardCode.aggregate([
    { $match: { claimed: false } },
    { $group: { _id: "$denomination", available: { $sum: 1 } } },
    { $sort: { _id: 1 } },
  ]);

  res.json({ enabled: true, denominations: agg.map((d) => ({ denomination: d._id, available: d.available })) });
});

// Instant redeem: user picks a denomination box, gets a code immediately, balance deducted
app.post("/api/giftcard/redeem", async (req, res) => {
  const { telegramId, denomination } = req.body;
  const requestKey=String(req.body.requestKey||"");
  if(!/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey))return res.status(400).json({error:"Invalid request key; reopen Mini App"});
  const existing=await GiftCardCode.findOne({claimedBy:telegramId,requestKey,claimed:true});
  if(existing)return res.json({success:true,code:existing.code,denomination:existing.denomination});
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Bot is currently off" });
  if (!settings.withdrawGiftCardEnabled) return res.status(403).json({ error: "Gift Card withdrawal is currently off" });

  const cooldownMs = (settings.giftCardCooldownMinutes || 0) * 60000;
  if (user.lastGiftCardWithdrawAt && Date.now() - new Date(user.lastGiftCardWithdrawAt).getTime() < cooldownMs) {
    const remainingMin = Math.ceil((cooldownMs - (Date.now() - new Date(user.lastGiftCardWithdrawAt).getTime())) / 60000);
    return res.status(400).json({ error: `Cooldown active — ${remainingMin} minute(s) baad try karo` });
  }

  const t = today();
  if (user.lastWithdrawDate !== t) {
    user.withdrawalsToday = 0;
    user.lastWithdrawDate = t;
  }
  if (user.withdrawalsToday >= settings.withdrawalsPerDay) return res.status(400).json({ error: "Daily withdrawal limit reached" });

  const denom = Number(denomination);
  if (!Number.isFinite(denom)||denom<=0) return res.status(400).json({error:"Invalid denomination"});
  if (!user.verified && settings.verificationMode !== "disabled") return res.status(403).json({error:"Verification required"});
  if (user.referCount < (settings.minReferralsForWithdrawal||0) || (settings.maxWithdrawalAmount>0 && denom>settings.maxWithdrawalAmount)) return res.status(400).json({error:"Withdrawal eligibility not met"});
  if (denom > user.balance) return res.status(400).json({ error: "Insufficient balance" });

  const claimedCode = await inTransaction(async session => {
    const code=await GiftCardCode.findOneAndUpdate({denomination:denom,claimed:false},{$set:{claimed:true,claimedBy:telegramId,claimedAt:new Date(),requestKey}},{new:true,session});
    if(!code) throw Error("Gift card stock unavailable");
    const changed=await User.updateOne({_id:user._id,__v:user.__v,banned:false,balance:{$gte:denom}},{$inc:{balance:-denom,__v:1},$set:{withdrawalsToday:user.withdrawalsToday+1,lastWithdrawDate:t,lastGiftCardWithdrawAt:new Date()}},{session});
    if(!changed.modifiedCount) throw Error("Balance changed; reload before retrying");
    await WithdrawalLog.create([{telegramId,method:"giftcard",amount:denom,gatewayName:"Google Play"}],{session});
    return code;
  });
  user.balance -= denom;
  await sendAlert(
    telegramId,
    `🎮 *Google Play Code Redeemed!*\n\n💰 Value: ₹${denom}\n🔑 Code: \`${claimedCode.code}\`\n💳 New Balance: ₹${user.balance}`
  );

  if (settings.payoutChannel?.chatId) {
    bot
      .sendMessage(
        settings.payoutChannel.chatId,
        `🎮 *Google Play Redeem*\n\n👤 [${escapeMd(user.firstName || user.username || "User")}](${userDeepLink(user)}) (\`${telegramId}\`)\n💰 Value: ₹${denom}\n🔑 Code: \`${maskNumber(claimedCode.code)}\``,
        { parse_mode: "Markdown", disable_web_page_preview: true }
      )
      .catch((err) => console.error("Payout channel notify failed:", err.message));
  }

  res.json({ success: true, code: claimedCode.code, denomination: denom, balance: user.balance });
});

// ---------- WITHDRAWAL HISTORY (for user dashboard) ----------

app.get("/api/withdrawals/:telegramId", async (req, res) => {
  const { telegramId } = req.params;
  const completed = await WithdrawalLog.find({ telegramId }).sort({ createdAt: -1 }).limit(50);
  const pendingUpi = await WithdrawalRequest.find({ telegramId, status: { $in: ["pending", "processing", "rejected"] } })
    .sort({ createdAt: -1 })
    .limit(50);

  const history = [
    ...completed.map((w) => ({
      id: w._id,
      amount: w.amount,
      method: w.method,
      gateway: w.gatewayName,
      status: "success",
      date: w.createdAt,
    })),
    ...pendingUpi.map((w) => ({
      id: w._id,
      amount: w.amount,
      method: w.method || "upi",
      gateway: w.gatewayName || "UPI",
      status: w.status,
      date: w.createdAt,
    })),
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  res.json({ history });
});

// ---------- ADMIN API ----------

app.get("/api/admin/settings", checkAdmin, async (req, res) => {
  const settings = await Settings.getSettings();
  res.json(settings);
});

app.get("/api/admin/stats", checkAdmin, async (req, res) => {
  const totalUsers = await User.countDocuments();
  const totalVerified = await User.countDocuments({ verified: true });
  const totalBanned = await User.countDocuments({ banned: true });
  const totalNotJoined = await User.countDocuments({ joinedChannels: false });
  const totalWithdrawals = await WithdrawalLog.countDocuments();
  const amountAgg = await WithdrawalLog.aggregate([{ $group: { _id: null, sum: { $sum: "$amount" } } }]);
  const totalWithdrawnAmount = amountAgg[0]?.sum || 0;

  const gatewayAgg = await WithdrawalLog.aggregate([
    { $group: { _id: "$gatewayName", count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 1 },
  ]);
  const mostUsedGateway = gatewayAgg[0] ? { name: gatewayAgg[0]._id || "UPI", count: gatewayAgg[0].count } : null;

  res.json({ totalUsers, totalVerified, totalBanned, totalNotJoined, totalWithdrawals, totalWithdrawnAmount, mostUsedGateway });
});

// Cumulative join count per channel — counts joins/join-requests we've ever
// observed for that chat. Never decreases when someone leaves later.
app.get("/api/admin/channel-stats", checkAdmin, async (req, res) => {
  const settings = await Settings.getSettings();
  const channels = [];
  let totalMembersJoin = 0;

  for (const ch of settings.channels) {
    const totalJoin = await ChannelJoinLog.countDocuments({ chatId: String(ch.chatId) });
    totalMembersJoin += totalJoin;
    channels.push({ channelUsername: ch.name, chatId: ch.chatId, link: ch.url, totalJoin });
  }

  res.json({ channels, totalMembersJoin });
});

// Scans every added channel/group/private chat and checks whether the bot
// is still an admin there. Reports anything that's broken and pings the
// bot admin(s) in chat too.
app.post("/api/admin/check-bot-admin", checkAdmin, async (req, res) => {
  const settings = await Settings.getSettings();
  const missingAdmin = [];

  for (const ch of settings.channels) {
    const isAdmin = await verifyBotIsAdmin(ch.chatId);
    if (!isAdmin) missingAdmin.push({ name: ch.name, chatId: ch.chatId });
  }

  if (missingAdmin.length > 0) {
    const list = missingAdmin.map((c) => `• ${c.name} (\`${c.chatId}\`)`).join("\n");
    const text = `⚠️ *Bot Admin Check*\n\nBot is NO LONGER admin in:\n${list}\n\nForce-join / broadcast will not work correctly for these until the bot is re-added as admin.`;
    for (const adminId of ADMIN_TELEGRAM_IDS) {
      await bot.sendMessage(adminId, text, { parse_mode: "Markdown" }).catch((err) => console.error("admin-check notify failed:", err.message));
    }
  }

  res.json({ checked: settings.channels.length, missingAdmin, allGood: missingAdmin.length === 0 });
});

function findAdminChannel(settings,identifier){
  if(typeof identifier!=="string"||!identifier.trim())return {status:400,error:"Choose a channel or enter its Telegram chat ID."};
  const id=identifier.trim(), exact=settings.channels.find(ch=>String(ch._id)===id);
  if(exact)return {channel:exact};
  const matches=settings.channels.filter(ch=>String(ch.chatId).toLowerCase()===id.toLowerCase());
  if(matches.length>1)return {status:409,error:"Multiple channel records match. Choose the exact channel from the list."};
  return matches.length?{channel:matches[0]}:{status:404,error:"Channel not found. Nothing was changed."};
}
app.post("/api/admin/channels/add",checkAdmin,async(req,res)=>{
  try{
    const {name,url,chatId,forced}=req.body;
    if(typeof name!=="string"||!name.trim()||typeof url!=="string"||!url.trim()||typeof chatId!=="string"||!chatId.trim())return res.status(400).json({error:"Channel name, invite link and Telegram chat ID are required."});
    const id=chatId.trim(),link=url.trim();
    if(!/^(?:-\d{1,24}|@\w{5,32})$/.test(id))return res.status(400).json({error:"Enter a Telegram channel chat ID (for example -100…) or @username."});
    try{const u=new URL(link);if(u.protocol!=="https:"||!["t.me","telegram.me"].includes(u.hostname.toLowerCase()))throw Error()}catch{return res.status(400).json({error:"Enter a valid https://t.me/ channel link."})}
    if(forced!==undefined&&typeof forced!=="boolean")return res.status(400).json({error:"Force join must be ON or OFF."});
    const isForced=forced!==false;
    const settings=await Settings.getSettings();
    if(settings.channels.some(ch=>String(ch.chatId).toLowerCase()===id.toLowerCase()))return res.status(409).json({error:"Channel is already configured."});
    if(isForced&&!await verifyBotIsAdmin(id))return res.status(400).json({error:"Bot must be an admin in this channel before enabling force join."});
    const doc=await Settings.findOneAndUpdate({_id:settings._id,"channels.chatId":{$ne:id}},{$push:{channels:{name:name.trim(),url:link,chatId:id,forced:isForced,adminIssueNotified:false}}},{new:true,runValidators:true});
    if(!doc)return res.status(409).json({error:"Channel already added or settings changed. Refresh and retry."});
    res.json(doc.channels);
  }catch{return res.status(500).json({error:"Unable to add channel. Refresh the list before retrying."})}
});

app.post("/api/admin/channels/remove",checkAdmin,async(req,res)=>{
  try{
    const settings=await Settings.getSettings(),result=findAdminChannel(settings,req.body.channelId);
    if(!result.channel)return res.status(result.status).json({error:result.error});
    const id=result.channel._id;
    const doc=await Settings.findOneAndUpdate({_id:settings._id,"channels._id":id},{$pull:{channels:{_id:id}}},{new:true});
    if(!doc)return res.status(404).json({error:"Channel no longer exists. Nothing was changed."});
    res.json({success:true,removed:{name:result.channel.name,chatId:result.channel.chatId},channels:doc.channels});
  }catch{return res.status(500).json({error:"Unable to remove channel. Refresh the list before retrying."})}
});

app.post("/api/admin/channels/toggle-force",checkAdmin,async(req,res)=>{
  try{
    const {channelId,forced}=req.body;
    if(typeof forced!=="boolean")return res.status(400).json({error:"Choose ON or OFF."});
    const settings=await Settings.getSettings(),result=findAdminChannel(settings,channelId);
    if(!result.channel)return res.status(result.status).json({error:result.error});
    if(forced&&!await verifyBotIsAdmin(result.channel.chatId))return res.status(400).json({error:"Bot must be a channel admin before enabling force join."});
    const doc=await Settings.findOneAndUpdate({_id:settings._id,"channels._id":result.channel._id},{$set:{"channels.$.forced":forced}},{new:true,runValidators:true});
    if(!doc)return res.status(404).json({error:"Channel not found. Nothing was changed."});
    res.json({success:true,channel:{name:result.channel.name,chatId:result.channel.chatId,forced},channels:doc.channels});
  }catch{return res.status(500).json({error:"Unable to update force join. Refresh and retry."})}
});

app.post("/api/admin/channels/recheck", checkAdmin, async (req, res) => {
  const settings = await Settings.getSettings();
  const results = [];
  for (const ch of settings.channels) {
    const isAdmin = await verifyBotIsAdmin(ch.chatId);
    if (!isAdmin && !ch.adminIssueNotified) {
      ch.adminIssueNotified = true;
      for (const adminId of ADMIN_TELEGRAM_IDS) {
        await sendAlert(adminId, `⚠️ *Admin Access Removed*\n\nBot ab "${ch.name}" channel me admin nahi hai. Force-join verification is channel ke liye fail ho sakti hai.`);
      }
    } else if (isAdmin && ch.adminIssueNotified) {
      ch.adminIssueNotified = false;
    }
    results.push({ name: ch.name, chatId: ch.chatId, isAdmin });
  }
  await settings.save();
  res.json(results);
});

app.post("/api/admin/refer", checkAdmin, async (req, res) => {
  const { referAmount, referMode } = req.body;
  const settings = await Settings.getSettings();
  if (referAmount !== undefined) settings.referAmount = Number(referAmount);
  if (referMode && ["amount", "chance"].includes(referMode)) settings.referMode = referMode;
  await settings.save();
  res.json({ referAmount: settings.referAmount, referMode: settings.referMode });
});

app.post("/api/admin/spinwheel", checkAdmin, async (req, res) => {
  const { segments } = req.body; // comma-separated string like "5,10,20,30,50,100,150,200"
  const parsed = String(segments || "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => !isNaN(n) && n > 0);
  if (parsed.length < 2) return res.status(400).json({ error: "Kam se kam 2 valid amounts do (comma se separate)" });
  const settings = await Settings.getSettings();
  settings.spinWheelSegments = parsed;
  await settings.save();
  res.json({ spinWheelSegments: settings.spinWheelSegments });
});

// leaderboardDisplayCount = kitne users leaderboard mein dikhenge (top se)
// leaderboardRewardCount = unme se kitne ko reward milega (top se)
// rewards = comma-separated amounts, length === leaderboardRewardCount, e.g. "20,15,10,5,2"
app.post("/api/admin/leaderboard", checkAdmin, async (req, res) => {
  const { displayCount, rewardCount, rewards, prizeBy, sponsor } = req.body;
  const settings = await Settings.getSettings();

  if (displayCount !== undefined) settings.leaderboardDisplayCount = Math.max(1, Number(displayCount) || 20);

  if (rewardCount !== undefined) {
    const rc = Math.max(0, Number(rewardCount) || 0);
    settings.leaderboardRewardCount = rc;
    const parsedRewards = String(rewards || "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => !isNaN(n) && n >= 0);
    if (parsedRewards.length !== rc) {
      return res.status(400).json({ error: `Rewards me exactly ${rc} amounts do (comma se separate) — Top-1 se Top-${rc} tak` });
    }
    settings.leaderboardRewards = parsedRewards;
  }

  if (prizeBy !== undefined) settings.leaderboardPrizeBy = String(prizeBy).replace(/^@/, "").trim();
  if (sponsor !== undefined) settings.leaderboardSponsor = sponsor;

  await settings.save();
  res.json({
    leaderboardDisplayCount: settings.leaderboardDisplayCount,
    leaderboardRewardCount: settings.leaderboardRewardCount,
    leaderboardRewards: settings.leaderboardRewards,
    leaderboardPrizeBy: settings.leaderboardPrizeBy,
    leaderboardSponsor: settings.leaderboardSponsor,
  });
});

app.post("/api/admin/withdraw-eligibility", checkAdmin, async (req, res) => {
  const { minReferralsForWithdrawal, maxWithdrawalAmount } = req.body;
  const settings = await Settings.getSettings();
  if (minReferralsForWithdrawal !== undefined) settings.minReferralsForWithdrawal = Math.max(0, Number(minReferralsForWithdrawal) || 0);
  if (maxWithdrawalAmount !== undefined) settings.maxWithdrawalAmount = Math.max(0, Number(maxWithdrawalAmount) || 0);
  await settings.save();
  res.json({ minReferralsForWithdrawal: settings.minReferralsForWithdrawal, maxWithdrawalAmount: settings.maxWithdrawalAmount });
});

// threshold = kitne refer par 1 scratch card (0 = disabled). Only applies when referMode === "amount".
app.post("/api/admin/scratchcard", checkAdmin, async (req, res) => {
  const { referThreshold, minReward, maxReward } = req.body;
  const settings = await Settings.getSettings();
  if (referThreshold !== undefined) settings.scratchCardReferThreshold = Math.max(0, Number(referThreshold) || 0);
  if (minReward !== undefined) settings.scratchCardMinReward = Number(minReward) || 0;
  if (maxReward !== undefined) settings.scratchCardMaxReward = Number(maxReward) || 0;
  if (settings.scratchCardMaxReward < settings.scratchCardMinReward) {
    return res.status(400).json({ error: "Max reward must be greater than or equal to min reward" });
  }
  await settings.save();
  res.json({
    scratchCardReferThreshold: settings.scratchCardReferThreshold,
    scratchCardMinReward: settings.scratchCardMinReward,
    scratchCardMaxReward: settings.scratchCardMaxReward,
  });
});

// ⚠️ Sets EVERY user's balance to 0. Cannot be undone.
app.post("/api/admin/reset-all-balance", checkAdmin, async (req, res) => {
  const modifiedCount=await inTransaction(async session=>{
    const cursor=User.find({balance:{$ne:0}}).select("telegramId balance").session(session).cursor();
    let count=0,batch=[];
    async function flush(){if(!batch.length)return;const items=batch;batch=[];await UserActivity.insertMany(items.map(u=>({telegramId:u.telegramId,type:"admin_debit",title:"Admin balance reset",amount:-u.balance,balance:0,status:"completed"})),{session});const result=await User.updateMany({_id:{$in:items.map(u=>u._id)}},{$set:{balance:0},$inc:{__v:1}},{session});count+=result.modifiedCount;}
    try{for await(const user of cursor){batch.push(user);if(batch.length>=200)await flush()}await flush()}finally{await cursor.close()}
    return count;
  });
  res.json({success:true,modifiedCount});
});

app.post("/api/admin/gateways/add", checkAdmin, async (req, res) => {
  const { name, apiUrl } = req.body;
  const settings = await Settings.getSettings();
  settings.gateways.push({ name, apiUrl });
  await settings.save();
  res.json(settings.gateways);
});

app.post("/api/admin/gateways/remove", checkAdmin, async (req, res) => {
  const { gatewayId } = req.body;
  const settings = await Settings.getSettings();
  settings.gateways = settings.gateways.filter((g) => String(g._id) !== gatewayId);
  await settings.save();
  res.json(settings.gateways);
});

app.post("/api/admin/wallet-settings", checkAdmin, async (req, res) => {
  const { enabled, min, max, taxPercent, cooldownMinutes } = req.body;
  const settings = await Settings.getSettings();
  if (enabled !== undefined) settings.withdrawWalletEnabled = !!enabled;
  if (min !== undefined) settings.walletMin = Number(min);
  if (max !== undefined) settings.walletMax = Number(max);
  if (taxPercent !== undefined) settings.walletWithdrawTaxPercent = Math.max(0, Math.min(100, Number(taxPercent)));
  if (cooldownMinutes !== undefined) settings.walletWithdrawCooldownMinutes = Number(cooldownMinutes);
  await settings.save();
  res.json({ success: true });
});

app.post("/api/admin/upi-settings", checkAdmin, async (req, res) => {
  const { enabled, min, max, taxPercent, cooldownMinutes } = req.body;
  const settings = await Settings.getSettings();
  if (enabled !== undefined) settings.withdrawUpiEnabled = !!enabled;
  if (min !== undefined) settings.upiMin = Number(min);
  if (max !== undefined) settings.upiMax = Number(max);
  if (taxPercent !== undefined) settings.upiWithdrawTaxPercent = Math.max(0, Math.min(100, Number(taxPercent)));
  if (cooldownMinutes !== undefined) settings.upiWithdrawCooldownMinutes = Number(cooldownMinutes);
  await settings.save();
  res.json({ success: true });
});

app.post("/api/admin/giftcard-settings", checkAdmin, async (req, res) => {
  const { enabled, cooldownMinutes } = req.body;
  const settings = await Settings.getSettings();
  if (enabled !== undefined) settings.withdrawGiftCardEnabled = !!enabled;
  if (cooldownMinutes !== undefined) settings.giftCardCooldownMinutes = Number(cooldownMinutes);
  await settings.save();
  res.json({ success: true });
});

app.post("/api/admin/giftcard/add-code", checkAdmin, async (req, res) => {
  const { denomination, code } = req.body;
  if (!denomination || !code || !String(code).trim()) return res.status(400).json({ error: "Denomination and code required" });
  const doc = await GiftCardCode.create({ denomination: Number(denomination), code: String(code).trim() });
  res.json(doc);
});

app.get("/api/admin/giftcard/codes", checkAdmin, async (req, res) => {
  const codes = await GiftCardCode.find().sort({ denomination: 1, createdAt: -1 }).limit(300);
  const summary = await GiftCardCode.aggregate([
    { $group: { _id: { denomination: "$denomination", claimed: "$claimed" }, count: { $sum: 1 } } },
  ]);
  res.json({ codes, summary });
});

app.post("/api/admin/giftcard/delete-code", checkAdmin, async (req, res) => {
  const { id } = req.body;
  const doc = await GiftCardCode.findById(id);
  if (!doc) return res.status(404).json({ error: "Code not found" });
  if (doc.claimed) return res.status(400).json({ error: "Claimed code delete nahi ho sakta" });
  await GiftCardCode.deleteOne({ _id: id });
  res.json({ success: true });
});

app.post("/api/admin/withdrawals-per-day", checkAdmin, async (req, res) => {
  const { withdrawalsPerDay } = req.body;
  const settings = await Settings.getSettings();
  settings.withdrawalsPerDay = Number(withdrawalsPerDay);
  await settings.save();
  res.json({ withdrawalsPerDay: settings.withdrawalsPerDay });
});

app.post("/api/admin/verification-mode", checkAdmin, async (req, res) => {
  const { mode } = req.body;
  if (!["enabled", "disabled", "captcha"].includes(mode)) return res.status(400).json({ error: "Invalid mode" });
  const settings = await Settings.getSettings();
  settings.verificationMode = mode;
  await settings.save();
  res.json({ verificationMode: settings.verificationMode });
});

app.post("/api/admin/captcha-settings", checkAdmin, async (req, res) => {
  const { captchaTimeSeconds } = req.body;
  const settings = await Settings.getSettings();
  if (captchaTimeSeconds !== undefined) settings.captchaTimeSeconds = Math.max(5, Number(captchaTimeSeconds) || 15);
  await settings.save();
  res.json({ captchaTimeSeconds: settings.captchaTimeSeconds });
});

app.post("/api/admin/captcha-channel", checkAdmin, async (req, res) => {
  const { chatId, name, url } = req.body;
  const isAdmin = await verifyBotIsAdmin(chatId);
  if (!isAdmin) return res.status(400).json({ error: "Bot is not admin in this channel. Pehle bot ko admin banao." });
  const settings = await Settings.getSettings();
  settings.captchaForceChannel = { chatId: chatId || "", name: name || chatId || "", url: url || "" };
  await settings.save();
  res.json(settings.captchaForceChannel);
});

app.post("/api/admin/welcome-bonus",checkAdmin,async(req,res)=>{
  const {enabled,type,fixed,scratchMin,scratchMax,diceMin,diceMax}=req.body;
  if(typeof enabled!=="boolean"||!["fixed","scratch","dice"].includes(type))return res.status(400).json({error:"Choose a bonus type and ON/OFF status."});
  const settings=await Settings.getSettings();
  const patch={welcomeBonusEnabled:enabled,welcomeBonusType:type};
  if(type==="fixed"){
    const n=bonusCents(fixed);if(n===null)return res.status(400).json({error:"Enter a fixed bonus from ₹0.01 to ₹1,00,000."});patch.welcomeBonusFixed=n/100;
  }else if(type==="scratch"){
    const min=bonusWholeRupees(scratchMin),max=bonusWholeRupees(scratchMax);
    if(min===null||max===null||min>max)return res.status(400).json({error:"Enter whole rupee scratch rewards, from ₹1 to ₹1,00,000 (max ≥ min)."});patch.welcomeBonusScratchMin=min;patch.welcomeBonusScratchMax=max;
  }else{
    const min=bonusWholeRupees(diceMin),max=bonusWholeRupees(diceMax);
    if(min===null||max===null||min>=max)return res.status(400).json({error:"Enter whole rupee dice rewards, from ₹1 to ₹1,00,000 (max > min)."});
    patch.welcomeBonusDiceMin=min;patch.welcomeBonusDiceMax=max;
  }
  const updated=await Settings.findByIdAndUpdate(settings._id,{$set:patch},{new:true,runValidators:true});
  if(!updated)return res.status(409).json({error:"Settings changed. Refresh and retry."});
  res.json({success:true,enabled:updated.welcomeBonusEnabled,type:updated.welcomeBonusType,fixed:updated.welcomeBonusFixed,scratchMin:updated.welcomeBonusScratchMin,scratchMax:updated.welcomeBonusScratchMax,diceMin:updated.welcomeBonusDiceMin,diceMax:updated.welcomeBonusDiceMax});
});
app.post("/api/admin/daily-checkin", checkAdmin, async (req, res) => {
  const { enabled, amount } = req.body;
  const settings = await Settings.getSettings();
  if (enabled !== undefined) settings.dailyCheckinEnabled = !!enabled;
  if (amount !== undefined) settings.dailyCheckinAmount = Number(amount);
  await settings.save();
  res.json({ dailyCheckinEnabled: settings.dailyCheckinEnabled, dailyCheckinAmount: settings.dailyCheckinAmount });
});

app.post("/api/admin/bot-toggle", checkAdmin, async (req, res) => {
  const { enabled } = req.body;
  const settings = await Settings.getSettings();
  settings.botEnabled = !!enabled;
  await settings.save();
  res.json({ botEnabled: settings.botEnabled });
});

app.post("/api/admin/payout-channel", checkAdmin, async (req, res) => {
  const { chatId, name } = req.body;
  const isAdmin = await verifyBotIsAdmin(chatId);
  if (!isAdmin) return res.status(400).json({ error: "Bot is not admin in this channel." });
  const settings = await Settings.getSettings();
  settings.payoutChannel = { chatId: chatId || "", name: name || chatId || "" };
  await settings.save();
  res.json(settings.payoutChannel);
});

function parseBroadcastButtons(value){
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>20)throw Error("Add up to 20 inline URL buttons.");
  const rows=[];
  let lastRow=-1;
  for(const item of value){
    if(!item||typeof item!=="object"||typeof item.text!=="string"||typeof item.url!=="string")throw Error("Each button needs a label and URL.");
    const text=item.text.trim(),url=item.url.trim(),row=item.row;
    if(!text||Array.from(text).length>64||!url||url.length>2048)throw Error("Button label must be 1–64 characters and URL must be valid.");
    if(!Number.isInteger(row)||row<0||row>19||row<lastRow||row>lastRow+1)throw Error("Invalid button row order.");
    let parsed;
    try{parsed=new URL(url)}catch{throw Error("Enter a valid http, https or tg:// link.")}
    if(!["http:","https:","tg:"].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password||/\s/.test(url))throw Error("Use a valid http, https or tg:// link.");
    if(row!==lastRow){rows.push([]);lastRow=row}
    if(rows[row].length>=4)throw Error("Use at most 4 buttons per row.");
    rows[row].push({text,url});
  }
  return rows;
}
app.post("/api/admin/broadcast", checkAdmin, async (req, res) => {
  const { message, target, channelId, buttons } = req.body;
  if (typeof message !== "string" || !message.trim()) return res.status(400).json({ error: "Message required" });
  if (!["bot","channel","all_channels"].includes(target)) return res.status(400).json({ error: "Select a valid broadcast target." });
  let keyboard;
  try{keyboard=parseBroadcastButtons(buttons)}catch(err){return res.status(400).json({error:err.message})}
  const markup=keyboard.length?{reply_markup:{inline_keyboard:keyboard}}:{};

  const settings = await Settings.getSettings();

  // HTML formatting: <b>bold</b>, <i>italic</i>, <code>mono</code>, <u>underline</u>,
  // <a href="...">link</a>, and premium/custom emoji via <tg-emoji emoji-id="ID">😀</tg-emoji>.
  // Falls back to plain text if the HTML the admin typed doesn't parse.
  async function sendFormatted(chatId) {
    try {
      return await bot.sendMessage(chatId, message, { parse_mode: "HTML", ...markup });
    } catch (err) {
      // Retry plain text only on Telegram\'s explicit HTML entity parsing error.
      // A network failure may mean delivery already succeeded.
      const detail=err.response?.body;
      if(Number(detail?.error_code??err.response?.statusCode)===400&&/parse entities|unsupported start tag|can\'t find end tag/i.test(String(detail?.description||err.message||"")))return await bot.sendMessage(chatId,message,markup);
      throw err;
    }
  }

  if (target === "channel") {
    const channel = settings.channels.id(channelId);
    if (!channel) return res.status(400).json({ error: "Channel not found" });
    try {
      await sendFormatted(channel.chatId);
      return res.json({ success: true, sentTo: "channel", channel: channel.name });
    } catch (err) {
      return res.status(502).json({ error: "Telegram did not confirm delivery. Check the channel before retrying." });
    }
  }

  if (target === "all_channels") {
    let sent = 0,
      failed = 0;
    for (const ch of settings.channels) {
      try {
        await sendFormatted(ch.chatId);
        sent++;
      } catch (err) {
        failed++;
      }
    }
    return res.json({ success: true, sentTo: "all_channels", sent, failed, total: settings.channels.length });
  }

  const users = await User.find({}, "telegramId");
  let sent = 0,
    failed = 0;
  for (const u of users) {
    try {
      await sendFormatted(u.telegramId);
      sent++;
    } catch (err) {
      failed++;
    }
  }
  res.json({ success: true, sentTo: "bot", sent, failed, total: users.length });
});

function validAdminAmount(value){
  if(typeof value!=="number"&&typeof value!=="string")return false;
  const s=String(value).trim();
  return /^\d+(?:\.\d{1,2})?$/.test(s)&&Number.isFinite(Number(s))&&Number(s)>0&&Number(s)<=Number.MAX_SAFE_INTEGER/100;
}
app.post("/api/admin/balance/add", checkAdmin, async (req, res) => {
  const { telegramId, amount } = req.body;
  if (!validAdminAmount(amount)) return res.status(400).json({ error: "Enter a positive amount with up to 2 decimal places." });
  if (typeof telegramId !== "string" || !/^\d{1,24}$/.test(telegramId.trim())) return res.status(400).json({ error: "Valid Telegram user ID required." });
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  const previousBalance=user.balance;
  user.balance += Number(amount);
  const actualAmount=user.balance-previousBalance;
  await inTransaction(async session=>{await updateActivityUser(session,user,{balance:user.balance});await writeUserActivity(session,telegramId,"admin_credit","Admin balance added",{amount:actualAmount,balance:user.balance,status:"completed"});});
  await sendAlert(telegramId, `💰 *Balance Added*\n\n+₹${amount} admin ne add kiya.\nNew Balance: ₹${user.balance}`);
  res.json({ success: true, balance: user.balance, actualAmount });
});

app.post("/api/admin/balance/deduct", checkAdmin, async (req, res) => {
  const { telegramId, amount } = req.body;
  if (!validAdminAmount(amount)) return res.status(400).json({ error: "Enter a positive amount with up to 2 decimal places." });
  if (typeof telegramId !== "string" || !/^\d{1,24}$/.test(telegramId.trim())) return res.status(400).json({ error: "Valid Telegram user ID required." });
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  const previousBalance=user.balance;
  user.balance = Math.max(0, user.balance - Number(amount));
  const actualAmount=user.balance-previousBalance;
  await inTransaction(async session=>{await updateActivityUser(session,user,{balance:user.balance});await writeUserActivity(session,telegramId,"admin_debit","Admin balance deducted",{amount:actualAmount,balance:user.balance,status:"completed"});});
  await sendAlert(telegramId, `💸 *Balance Deducted*\n\n-₹${amount} admin ne deduct kiya.\nNew Balance: ₹${user.balance}`);
  res.json({ success: true, balance: user.balance, actualAmount });
});

app.post("/api/admin/ban", checkAdmin, async (req, res) => {
  const { identifier } = req.body;
  if (!identifier) return res.status(400).json({ error: "User ID or username required" });
  const clean = identifier.replace(/^@/, "").trim();
  const user = await User.findOne({ $or: [{ telegramId: clean }, { username: clean }] });
  if (!user) return res.status(404).json({ error: "User not found" });
  user.banned = true;
  user.banReason = "Banned by admin";
  await inTransaction(async session=>{await updateActivityUser(session,user,{banned:user.banned,banReason:user.banReason});await writeUserActivity(session,user.telegramId,"ban","Account restricted by admin",{status:"completed"});});
  res.json({ success: true, telegramId: user.telegramId });
});

app.get("/api/admin/users", checkAdmin, async (req, res) => {
  const users = await User.find().sort({ createdAt: -1 }).limit(200);
  res.json(users);
});


const adminUserFields = "telegramId username firstName balance verified banned banReason referredBy referCount spinChances pendingScratchCards joinedChannels channelJoinRequests claimedBonus checkinStreak lastCheckinDate withdrawalsToday lastWithdrawDate createdAt updatedAt";
function adminPage(req) {
  const page=Math.max(1,Math.min(1000000,Math.floor(Number(req.query.page)||1)));
  const limit=Math.max(1,Math.min(100,Math.floor(Number(req.query.limit)||25)));
  return {page,limit,skip:(page-1)*limit};
}
async function adminPaged(model,filter,fields,p) {
  const [items,total]=await Promise.all([model.find(filter).select(fields).sort({createdAt:-1,_id:-1}).skip(p.skip).limit(p.limit).lean(),model.countDocuments(filter)]);
  return {items,total,page:p.page,limit:p.limit,pages:Math.max(1,Math.ceil(total/p.limit))};
}
function adminReadError(res){return res.status(500).json({error:"Unable to load admin records. Please retry."})}
app.get("/api/admin/directory",checkAdmin,async(req,res)=>{
  try{
    const filter={};
    const q=typeof req.query.q==="string"?req.query.q.trim().replace(/^@/,"").slice(0,80):"";
    if(q){
      const pattern=Array.from(q).map(ch=>".*+?^$()[]{}|\\".includes(ch)?"\\"+ch:ch).join("");
      const rx=new RegExp(pattern,"i");
      filter.$or=[{telegramId:rx},{username:rx},{firstName:rx}];
    }
    const status=req.query.status;
    if(status==="verified"){filter.verified=true;filter.banned=false}
    else if(status==="banned")filter.banned=true;
    else if(status==="pending"){filter.verified=false;filter.banned=false}
    else if(status==="not_joined")filter.joinedChannels=false;
    else if(status==="joined")filter.joinedChannels=true;
    res.json(await adminPaged(User,filter,adminUserFields,adminPage(req)));
  }catch{adminReadError(res)}
});
app.get("/api/admin/directory/:telegramId",checkAdmin,async(req,res)=>{
  try{
    const telegramId=String(req.params.telegramId);
    if(!/^\d{1,24}$/.test(telegramId))return res.status(400).json({error:"Invalid Telegram user ID"});
    const user=await User.findOne({telegramId}).select(adminUserFields).lean();
    if(!user)return res.status(404).json({error:"User not found"});
    const [settings,joins,giftClaims,giftCards,requests,paid,referrals]=await Promise.all([
      Settings.getSettings(),ChannelJoinLog.find({telegramId}).select("chatId createdAt").sort({createdAt:-1}).lean(),
      GiftCode.countDocuments({claimedBy:telegramId}),GiftCardCode.countDocuments({claimedBy:telegramId,claimed:true}),
      WithdrawalRequest.countDocuments({telegramId}),WithdrawalLog.countDocuments({telegramId}),User.countDocuments({referredBy:telegramId})
    ]);
    const joined=new Map(joins.map(x=>[String(x.chatId),x]));
    const requested=new Set((user.channelJoinRequests||[]).map(String));
    const channels=settings.channels.map(ch=>({chatId:String(ch.chatId),name:ch.name,forced:ch.forced!==false,recordedJoin:!!joined.get(String(ch.chatId)),recordedAt:joined.get(String(ch.chatId))?.createdAt||null,requestRecorded:requested.has(String(ch.chatId))}));
    const configured=new Set(channels.map(ch=>ch.chatId));
    res.json({user,channels,historicalJoins:joins.filter(x=>!configured.has(String(x.chatId))),counts:{giftClaims,giftCards,requests,paid,referrals}});
  }catch{adminReadError(res)}
});
app.get("/api/admin/directory/:telegramId/history",checkAdmin,async(req,res)=>{
  try{
    const telegramId=String(req.params.telegramId);
    if(!/^\d{1,24}$/.test(telegramId))return res.status(400).json({error:"Invalid Telegram user ID"});
    const configs={
      giftClaims:[GiftCode,{claimedBy:telegramId},"code amountPerUser active createdAt"],
      giftCards:[GiftCardCode,{claimedBy:telegramId,claimed:true},"denomination claimedAt createdAt"],
      requests:[WithdrawalRequest,{telegramId},"method amount payoutAmount taxAmount status gatewayName createdAt updatedAt"],
      paid:[WithdrawalLog,{telegramId},"method amount gatewayName createdAt"],
      referrals:[User,{referredBy:telegramId},adminUserFields]
    };
    const type=typeof req.query.type==="string"?req.query.type:"requests";
    if(!Object.prototype.hasOwnProperty.call(configs,type))return res.status(400).json({error:"Unknown history type"});
    const [model,filter,fields]=configs[type];
    res.json(await adminPaged(model,filter,fields,adminPage(req)));
  }catch{adminReadError(res)}
});
app.get("/api/admin/directory/:telegramId/membership",checkAdmin,async(req,res)=>{
  try{
    const telegramId=String(req.params.telegramId);
    if(!/^\d{1,24}$/.test(telegramId))return res.status(400).json({error:"Invalid Telegram user ID"});
    const chatId=typeof req.query.chatId==="string"?req.query.chatId:"";
    const settings=await Settings.getSettings();
    const ch=settings.channels.find(x=>String(x.chatId)===chatId);
    if(!ch)return res.status(404).json({error:"Channel not configured"});
    if(!await User.exists({telegramId}))return res.status(404).json({error:"User not found"});
    let timer;
    try{
      const member=await Promise.race([bot.getChatMember(chatId,telegramId),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("Telegram timeout")),8000)})]);
      const status=member.status;
      const joined=["member","administrator","creator"].includes(status)||(status==="restricted"&&member.is_member===true);
      res.json({chatId,status:joined?"joined":["left","kicked","restricted"].includes(status)?"not_joined":"unknown",checkedAt:new Date()});
    }catch{res.json({chatId,status:"unknown",checkedAt:new Date()})}finally{clearTimeout(timer)}
  }catch{adminReadError(res)}
});
app.get("/api/admin/channel-members",checkAdmin,async(req,res)=>{
  try{
    const chatId=typeof req.query.chatId==="string"?req.query.chatId:"";
    if(!chatId||chatId.length>100)return res.status(400).json({error:"Channel ID required"});
    const settings=await Settings.getSettings();
    if(!settings.channels.some(x=>String(x.chatId)===chatId))return res.status(404).json({error:"Channel not configured"});
    const p=await adminPaged(ChannelJoinLog,{chatId},"telegramId createdAt",adminPage(req));
    const users=await User.find({telegramId:{$in:p.items.map(x=>x.telegramId)}}).select("telegramId username firstName verified banned").lean();
    const byId=new Map(users.map(u=>[u.telegramId,u]));
    p.items=p.items.map(x=>({...x,user:byId.get(x.telegramId)||null}));
    res.json(p);
  }catch{adminReadError(res)}
});
app.get("/api/admin/giftcode-claimants",checkAdmin,async(req,res)=>{
  try{
    const id=typeof req.query.id==="string"?req.query.id:"";
    if(!mongoose.isValidObjectId(id))return res.status(400).json({error:"Invalid gift code ID"});
    const {page,limit,skip}=adminPage(req);
    const [gift]=await GiftCode.aggregate([{$match:{_id:new mongoose.Types.ObjectId(id)}},{$project:{code:1,amountPerUser:1,total:{$size:{$ifNull:["$claimedBy",[]]}},claimants:{$slice:[{$ifNull:["$claimedBy",[]]},skip,limit]}}}]);
    if(!gift)return res.status(404).json({error:"Gift code not found"});
    const users=await User.find({telegramId:{$in:gift.claimants}}).select("telegramId username firstName verified banned").lean();
    const byId=new Map(users.map(u=>[u.telegramId,u]));
    res.json({items:gift.claimants.map(telegramId=>({telegramId,user:byId.get(telegramId)||null,amount:gift.amountPerUser})),total:gift.total,page,limit,pages:Math.max(1,Math.ceil(gift.total/limit))});
  }catch{adminReadError(res)}
});

app.post("/api/admin/users/unban", checkAdmin, async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "Not found" });
  user.banned = false;
  user.banReason = "";
  await inTransaction(async session=>{await updateActivityUser(session,user,{banned:user.banned,banReason:user.banReason});await writeUserActivity(session,user.telegramId,"unban","Account restriction removed",{status:"completed"});});
  res.json({ success: true });
});

app.post("/api/admin/giftcode/create", checkAdmin, async (req, res) => {
  const { maxClaims, amountPerUser } = req.body;
  if (!Number.isSafeInteger(Number(maxClaims)) || Number(maxClaims) <= 0 || !validAdminAmount(amountPerUser)) return res.status(400).json({ error: "Enter a positive whole claim limit and positive reward amount (up to 2 decimals)." });

  let code;
  let attempts = 0;
  do {
    code = generateGiftCode();
    attempts++;
  } while ((await GiftCode.findOne({ code })) && attempts < 10);

  const gift = await GiftCode.create({ code, maxClaims: Number(maxClaims), amountPerUser: Number(amountPerUser) });
  res.json(gift);
});

app.get("/api/admin/giftcode/list", checkAdmin, async (req, res) => {
  const gifts = await GiftCode.find().sort({ createdAt: -1 }).limit(100);
  res.json(gifts);
});

app.post("/api/admin/giftcode/delete", checkAdmin, async (req, res) => {
  const { id } = req.body;
  await GiftCode.deleteOne({ _id: id });
  res.json({ success: true });
});

app.get("/api/admin/upi/list", checkAdmin, async (req, res) => {
  const list = await WithdrawalRequest.find({method:{$ne:"wallet"}}).sort({ createdAt: -1 }).limit(100);
  res.json(list);
});

app.post("/api/admin/upi/approve", checkAdmin, async (req, res) => {
  const { requestId } = req.body;
  const result = await resolveUpiRequest(requestId, true);
  if (!result) return res.status(400).json({ error: "Already processed or not found" });
  res.json({ success: true });
});

app.post("/api/admin/upi/reject", checkAdmin, async (req, res) => {
  const { requestId } = req.body;
  const result = await resolveUpiRequest(requestId, false);
  if (!result) return res.status(400).json({ error: "Already processed or not found" });
  res.json({ success: true });
});

app.get("/api/admin/wallet/list",checkAdmin,async(req,res)=>res.json(await WithdrawalRequest.find({method:"wallet"}).sort({createdAt:-1}).limit(100)));
app.post("/api/admin/wallet/resolve",checkAdmin,async(req,res)=>{
  if(SAFE_MODE) return res.status(503).json({error:"Safe mode"});
  const {requestId,action}=req.body;
  if(!["paid","refund"].includes(action)) return res.status(400).json({error:"Choose paid or refund"});
  const doc=await inTransaction(async session=>{
    const w=await WithdrawalRequest.findOneAndUpdate({_id:requestId,method:"wallet",$or:[{status:"pending"},{status:"processing",updatedAt:{$lt:new Date(Date.now()-300000)}}]},{$set:{status:action==="paid"?"approved":"rejected"}},{new:true,session});
    if(!w)return null;
    if(action==="refund"){const result=await User.updateOne({telegramId:w.telegramId},{$inc:{balance:w.amount,__v:1}},{session});if(!result.matchedCount)throw Error("Refund account missing");}
    else await WithdrawalLog.create([{telegramId:w.telegramId,method:"wallet",amount:w.amount,gatewayName:w.gatewayName}],{session});
    return w;
  });
  if(!doc)return res.status(409).json({error:"Already resolved or not found"});
  res.json({success:true,status:doc.status});
});

app.get("/api/admin/actions",checkAdmin,async(req,res)=>{
  const {page,limit}=adminPage(req);
  const [total,items]=await Promise.all([AdminAction.countDocuments(),AdminAction.find().sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).lean()]);
  res.json({page,limit,total,items,hasMore:page*limit<total});
});
app.get("/api/activity/:telegramId",async(req,res)=>{
  const telegramId=req.params.telegramId;
  const user=await User.findOne({telegramId}).select("_id telegramId").lean();
  if(!user)return res.status(404).json({error:"User not found"});
  const {page,limit}=adminPage(req);
  const category=String(req.query.category||"all");
  const filters={all:null,rewards:["daily_checkin","spin","scratch","gift_code","welcome_bonus","referral_reward"],payments:["withdrawal","payout","giftcard"],account:["registration","verification","channel_join","referral_join","admin_credit","admin_debit","ban","unban"]};
  if(!Object.prototype.hasOwnProperty.call(filters,category))return res.status(400).json({error:"Invalid activity category"});
  const lit=v=>({$literal:v});
  const event=(type,title,other={})=>({_id:1,type:lit(type),title:lit(title),createdAt:1,...other});
  const union=(model,pipeline)=>({$unionWith:{coll:model.collection.name,pipeline}});
  const pipeline=[
    {$match:{telegramId}},{$project:{_id:1,type:1,title:1,createdAt:1,amount:1,balance:1,detail:1,status:1}},
    union(User,[{$match:{telegramId}},{$project:event("registration","Account created",{status:lit("completed")})}]),
    union(User,[{$match:{telegramId,"welcomeBonusClaim.claimedAt":{$type:"date"}}},{$project:event("welcome_bonus","Welcome bonus",{createdAt:"$welcomeBonusClaim.claimedAt",amount:"$welcomeBonusClaim.amount",detail:"$welcomeBonusClaim.type",status:lit("credited")})}]),
    union(WithdrawalRequest,[{$match:{telegramId}},{$project:event("withdrawal","Withdrawal request",{amount:{$multiply:["$amount",-1]},detail:"$method",status:1,updatedAt:1})}]),
    union(WithdrawalLog,[{$match:{telegramId}},{$project:event("payout","Payout recorded",{amount:1,detail:"$method",status:lit("recorded")})}]),
    union(GiftCardCode,[{$match:{claimedBy:telegramId,claimed:true}},{$project:event("giftcard","Gift card redeemed",{createdAt:"$claimedAt",amount:{$multiply:["$denomination",-1]},status:lit("completed")})}]),
    union(ChannelJoinLog,[{$match:{telegramId}},{$project:event("channel_join","Channel join recorded",{detail:"$chatId",status:lit("recorded")})}]),
    union(User,[{$match:{referredBy:telegramId}},{$project:event("referral_join","Referral joined",{status:{$cond:["$banned","banned",{$cond:["$verified","verified","pending"]}]}})}]),
    // Legacy gift claims have no individual timestamp. Exclude claims already recorded in the new ledger.
    union(GiftCode,[{$match:{claimedBy:telegramId}},{$lookup:{from:UserActivity.collection.name,let:{ref:{$toString:"$_id"}},pipeline:[{$match:{telegramId,type:"gift_code",$expr:{$eq:["$reference","$$ref"]}}},{$limit:1}],as:"logged"}},{$match:{"logged.0":{$exists:false}}},{$project:event("gift_code","Gift code claimed (legacy)",{createdAt:lit(null),amount:"$amountPerUser",detail:lit("Claim date not recorded"),status:lit("recorded")})}])
  ];
  if(filters[category])pipeline.push({$match:{type:{$in:filters[category]}}});
  pipeline.push({$sort:{createdAt:-1,_id:-1,type:1}},{$facet:{items:[{$skip:(page-1)*limit},{$limit:limit}],count:[{$count:"total"}]}});
  const [result]=await UserActivity.aggregate(pipeline).allowDiskUse(true);
  const total=result?.count?.[0]?.total||0;
  res.json({page,limit,total,items:result?.items||[],hasMore:page*limit<total});
});

app.get("/api", (req, res) => res.send(`⚡ ${APP_NAME} backend is running.`));
app.use((err,req,res,next)=>{
  if(res.headersSent)return next(err);
  console.error("API error:",err.name);
  res.status(err.name==="VersionError"||err.code===11000?409:500).json({error:"Request could not be completed. Refresh your balance and history before retrying."});
});

// ---------- LOCAL DEV ----------
if (require.main === module) {
  // Render runs a persistent HTTP web service. Telegram updates arrive via webhook.
  // Polling and webhooks must not be enabled together.
  app.listen(PORT, "0.0.0.0", () => console.log(`Earn Pe listening on port ${PORT}`));
  connectDB().then(async()=>{
    // Isolated rollback probe: never touches user balances or payout providers.
    const db=mongoose.connection.db;
    const collection=db.collection("earnpe_transaction_probe");
    try{await db.createCollection("earnpe_transaction_probe");}catch(e){if(e.code!==48)throw e;}
    const session=await mongoose.startSession();
    const id=new mongoose.Types.ObjectId();
    try{
      session.startTransaction();
      await collection.insertOne({_id:id,createdAt:new Date()},{session});
      if(!await collection.findOne({_id:id},{session}))throw Error("Transaction read failed");
      await session.abortTransaction();
      if(await collection.findOne({_id:id}))throw Error("Rollback failed");
      console.log("Earn Pe transaction probe PASS: insert/read/rollback");
    }finally{if(session.inTransaction())await session.abortTransaction();await session.endSession();}
  }).catch(err=>console.error("Earn Pe transaction probe FAILED:",err.name));
  if (process.env.BOT_MODE === "polling") {
    console.warn("BOT_MODE=polling: disable Telegram webhook before using this local-only mode");
    bot.startPolling().catch(err => console.error("Telegram polling failed:", err.message));
  } else if (process.env.AUTO_REGISTER_WEBHOOK === "true") {
    async function registerWebhook(attempt=1) {
      let stage="getMe";
      try {
        const me=await bot.getMe();
        stage="username";
        if (!me.username || me.username.toLowerCase() !== BOT_USERNAME.replace(/^@/, "").toLowerCase()) {
          console.error("Telegram webhook registration blocked: BOT_USERNAME does not match token bot @"+(me.username||"unknown"));
          return;
        }
        stage="setWebhook";
        const ok=await bot.setWebHook(`${APP_URL}/api/webhook`,{allowed_updates:["message","callback_query","chat_join_request"],secret_token:TELEGRAM_WEBHOOK_SECRET});
        if(!ok)throw Error("Rejected");
        console.log("Telegram webhook registered for @"+me.username);
      } catch(err) {
        const code=Number(err.response?.statusCode||err.response?.body?.error_code||0);
        console.error("Telegram webhook registration failed: stage="+stage+" HTTP="+(code||"unavailable")+" attempt="+attempt);
        if(attempt<3 && code!==401 && code!==403 && code!==400) setTimeout(()=>registerWebhook(attempt+1),10000*attempt);
      }
    }
    registerWebhook();
  }
}

module.exports = app;
