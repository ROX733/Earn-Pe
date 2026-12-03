const express = require("express");
const cors = require("cors");
const path = require("path");
const mongoose = require("mongoose");


// ==================================================
// CONFIG — environment variables (see .env.example)
// ==================================================
const { MONGO_URI, ADMIN_PASSWORD, DEV_VERIFY_PASSWORD } = require("./config");

const APP_NAME = "Earn Pe";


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

    captchaAnswer: { type: Number, default: null },
    captchaExpiresAt: { type: Date, default: null },
    verifiedViaFallbackChannel: { type: Boolean, default: false },

    lastCheckinDate: { type: String, default: "" },
    checkinStreak: { type: Number, default: 0 },
  },
  { timestamps: true }
);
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
    method: { type: String, enum: ["upi", "giftcard"], default: "upi" },
    upiId: { type: String, default: "" },
    amount: { type: Number, required: true },
    taxPercent: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    payoutAmount: { type: Number, required: true },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
    adminMessages: { type: [{ chatId: String, messageId: Number }], default: [] },
    channelMsgChatId: { type: String, default: "" },
    channelMsgId: { type: Number, default: null },
  },
  { timestamps: true }
);
const WithdrawalRequest = mongoose.models.WithdrawalRequest || mongoose.model("WithdrawalRequest", withdrawalRequestSchema);

const withdrawalLogSchema = new mongoose.Schema(
  {
    telegramId: { type: String, required: true },
    method: { type: String, enum: ["wallet", "upi"], required: true },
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
  },
  { timestamps: true }
);
const GiftCardCode = mongoose.models.GiftCardCode || mongoose.model("GiftCardCode", giftCardCodeSchema);

// ==================================================
// DB CONNECTION (cached across serverless invocations)
// ==================================================
let dbReady = null;
async function connectDB() {
  if (mongoose.connection.readyState === 1) return;
  if (!dbReady) {
    dbReady = mongoose.connect(MONGO_URI).then(
      () => console.log("✅ MongoDB connected"),
      (err) => {
        dbReady = null; // allow retry on next request instead of caching the failure forever
        throw err;
      }
    );
  }
  await dbReady;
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
  const lower = String(responseText || "").toLowerCase();
  if (lower.includes("insufficient")) return { success: false, reason: "Insufficient Balance" };
  if (lower.includes("unauthorized") || lower.includes("invalid token") || lower.includes("auth fail") || lower.includes("bad auth")) {
    return { success: false, reason: "Unauthorized Token" };
  }
  if (lower.includes("min payout") || lower.includes("minimum payout") || lower.includes("min amount") || lower.includes("minimum amount")) {
    return { success: false, reason: "Min Payout" };
  }
  if (lower.includes("own account") || lower.includes("self account") || lower.includes("same account")) {
    return { success: false, reason: "Own Account" };
  }
  if (lower.includes("account not found") || lower.includes("not found") || lower.includes("invalid account")) {
    return { success: false, reason: "Not Found Account" };
  }
  if (lower.includes("fail") || lower.includes("declined") || lower.includes("rejected") || lower.includes("error")) {
    return { success: false, reason: "Failed" };
  }
  return { success: true, reason: "Success" };
}

// Without a messaging integration, membership cannot be verified. Preserve existing forced-channel restrictions.
async function getForcedPendingChannels(_userId, channels) {
  return (channels || []).filter(ch => ch.forced !== false).map(ch => ({ name: ch.name, url: ch.url }));
}


async function resolveUpiRequest(requestId, approve) {
  const reqDoc = await WithdrawalRequest.findById(requestId).catch(() => null);
  if (!reqDoc || reqDoc.status !== "pending") return null;

  reqDoc.status = approve ? "approved" : "rejected";
  await reqDoc.save();

  const user = await User.findOne({ telegramId: reqDoc.telegramId });

  if (!approve) {
    if (user) {
      user.balance += reqDoc.amount;
      await user.save();
    }


  } else {
    await WithdrawalLog.create({ telegramId: reqDoc.telegramId, method: "upi", amount: reqDoc.amount, gatewayName: "UPI" });


  }


  return reqDoc;
}


async function banUser(telegramId, reason) {
  const user = await User.findOne({ telegramId });
  if (user) {
    user.banned = true;
    user.banReason = reason || "Verification failed";
    await user.save();
  }

}


// ==================================================
// EXPRESS APP
// ==================================================
const app = express();
app.use(cors());
app.use(express.json());
app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));
app.use(express.static(path.join(__dirname, "../public")));
// Temporary safe-mode guard: no reward credits, payouts or balance-changing
// actions until Telegram initData authentication and atomic accounting land.
// Keep this guard before the database middleware and all API routes.
const SAFE_MODE = true; // No authenticated independent user sessions or atomic payout accounting yet.
const safeModeBlockedRoutes = new Set([
  "/api/verify", "/api/captcha/submit", "/api/captcha/fallback-check",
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

function checkAdmin(req, res, next) {
  const pass = req.headers["x-admin-password"];
  if (pass !== ADMIN_PASSWORD) return res.status(401).json({ error: "Unauthorized" });
  next();
}

function checkDevVerifyAdmin(req, res, next) {
  const pass = req.headers["x-admin-password"] || req.body.adminPassword || req.query.adminPassword;
  if (pass !== DEV_VERIFY_PASSWORD && pass !== ADMIN_PASSWORD) return res.status(401).json({ error: "Unauthorized" });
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
    realName: user.realName,
    username: user.username,
    firstName: user.firstName,
    profilePhotoUrl: null,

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

    botUsername: "", // legacy frontend field; no linked bot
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

  });
});

app.post("/api/verify", async (req, res) => {
  const { telegramId, passed, fingerprint, canvasFingerprint, webglFingerprint, chatId, messageId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });

  const ip = getClientIp(req);

  if (user.verified) {

    return res.json({ verified: true });
  }

  // Already banned — never let a banned account re-attempt verification.
  // (Previously this fell through and re-ran every check on every retry,
  // which is exactly what let airplane-mode IP-cycling slip through: a
  // banned user's fingerprint/IP were only ever saved on SUCCESS, so a
  // repeat attempt had nothing on file to compare against.)
  if (user.banned) {


    return res.json({ banned: true });
  }

  // Record this attempt's device signal on the account immediately —
  // regardless of pass/fail — so every account always has a fingerprint/IP
  // on file for future duplicate checks to compare against.
  if (fingerprint) user.deviceFingerprint = fingerprint;
  if (canvasFingerprint) user.canvasFingerprint = canvasFingerprint;
  if (webglFingerprint) user.webglFingerprint = webglFingerprint;
  if (ip) {
    user.lastIp = ip;
    if (!user.ipHistory) user.ipHistory = [];
    if (!user.ipHistory.includes(ip)) user.ipHistory.push(ip);
  }
  await user.save();

  const referrer = user.referredBy ? await User.findOne({ telegramId: user.referredBy }) : null;
  const settings = await Settings.getSettings();

  let banReason = null;

  if (!passed) {
    banReason = "Verification check failed";
  } else {
    if (referrer) {
      const sameDeviceAsReferrer =
        (fingerprint && referrer.deviceFingerprint && referrer.deviceFingerprint === fingerprint) ||
        (canvasFingerprint && referrer.canvasFingerprint && referrer.canvasFingerprint === canvasFingerprint) ||
        (webglFingerprint && referrer.webglFingerprint && referrer.webglFingerprint === webglFingerprint);
      const sameIpAsReferrer =
        (ip && referrer.lastIp && referrer.lastIp === ip) ||
        (ip && referrer.ipHistory && referrer.ipHistory.includes(ip));
      if (sameDeviceAsReferrer || sameIpAsReferrer) {
        banReason = "Same device/network as referrer detected — self-referral is not allowed";
      }
    }
    if (!banReason) {
      const orConditions = [];
      if (fingerprint) orConditions.push({ deviceFingerprint: fingerprint });
      if (canvasFingerprint) orConditions.push({ canvasFingerprint: canvasFingerprint });
      if (webglFingerprint) orConditions.push({ webglFingerprint: webglFingerprint });
      if (ip) orConditions.push({ lastIp: ip }, { ipHistory: ip });
      if (orConditions.length) {
        // Match against ANY other account that has this fingerprint/IP on file —
        // verified OR already-banned — since fingerprint/IP are now saved on
        // every attempt, not just successful ones.
        const duplicate = await User.findOne({
          telegramId: { $ne: telegramId },
          $and: [{ $or: orConditions }, { $or: [{ verified: true }, { banned: true }] }],
        });
        if (duplicate) banReason = "Duplicate device/network detected — is device se pehle hi ek account verify ho chuka hai";
      }
    }
  }

  let skipReferralBonus = false;

  // Device Verification Panel: artificial random-fail roll, applied only
  // when the real checks above found nothing wrong. This is separate from
  // genuine fraud detection — it's an admin-configured percentage.
  if (!banReason && settings.deviceVerificationFailPercent > 0 && Math.random() * 100 < settings.deviceVerificationFailPercent) {
    if (settings.deviceVerificationFailAction === "ban") {
      banReason = "Device verification failed";
    } else {
      skipReferralBonus = true;
    }
  }

  if (banReason) {
    await banUser(telegramId, banReason);


    return res.json({ banned: true });
  }

  user.verified = true;
  await user.save();

  if (referrer && !skipReferralBonus) await creditReferralBonus(user, referrer);


  res.json({ verified: true });
});

async function creditReferralBonus(user, referrer) {
  if (!referrer || referrer.banned) return;
  const settings = await Settings.getSettings();
  referrer.referCount += 1;


  if (settings.referMode === "chance") {
    referrer.spinChances = (referrer.spinChances || 0) + 1;

  } else {
    referrer.balance += settings.referAmount;

  }

  // Scratch Card — only for fixed-amount refer mode, every Nth referral
  let earnedScratchCard = false;
  if (settings.referMode === "amount" && settings.scratchCardReferThreshold > 0 && referrer.referCount % settings.scratchCardReferThreshold === 0) {
    referrer.pendingScratchCards = (referrer.pendingScratchCards || 0) + 1;

  }

  await referrer.save();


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
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });
  if (user.verified) return res.json({ alreadyVerified: true });

  const settings = await Settings.getSettings();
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
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });
  if (user.verified) return res.json({ passed: true, alreadyVerified: true });

  const expired = !user.captchaExpiresAt || Date.now() > new Date(user.captchaExpiresAt).getTime();
  const correct = !expired && Number(selectedAnswer) === user.captchaAnswer;

  if (correct) {
    const referrer = user.referredBy ? await User.findOne({ telegramId: user.referredBy }) : null;
    user.verified = true;
    user.captchaAnswer = null;
    user.captchaExpiresAt = null;
    await user.save();

    if (referrer) await creditReferralBonus(user, referrer);


    return res.json({ passed: true });
  }

  const settings = await Settings.getSettings();
  res.json({
    passed: false,
    reason: expired ? "timeout" : "wrong",
    fallbackChannel: settings.captchaForceChannel?.chatId ? settings.captchaForceChannel : null,
  });
});

app.post("/api/captcha/fallback-check", (_req, res) => res.status(410).json({ error: "Channel-based verification is no longer available." }));


// ---------- DAILY CHECK-IN ----------

app.post("/api/checkin", async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });
  if (!settings.dailyCheckinEnabled) return res.status(403).json({ error: "Daily check-in is currently off" });

  const t = today();
  if (user.lastCheckinDate === t) return res.status(400).json({ error: "Aap aaj already check-in kar chuke ho" });

  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  user.checkinStreak = user.lastCheckinDate === yesterday ? user.checkinStreak + 1 : 1;
  user.lastCheckinDate = t;
  user.balance += settings.dailyCheckinAmount;
  await user.save();


  res.json({ success: true, amount: settings.dailyCheckinAmount, balance: user.balance, streak: user.checkinStreak });
});

// ---------- CLAIM BONUS (one-time, right after verification) ----------

app.post("/api/claim-bonus", async (req, res) => {
  const { telegramId, name, username, realNumber, upiId, email, chatId, messageId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });
  if (!user.verified) return res.status(403).json({ error: "Please complete verification first" });
  if (user.claimedBonus) return res.status(400).json({ error: "Bonus already claimed", balance: user.balance });

  if (!name || !name.trim() || !realNumber || !realNumber.trim() || !upiId || !upiId.trim() || !email || !email.trim()) {
    return res.status(400).json({ error: "All fields are required" });
  }
  if (!/^\d{10}$/.test(realNumber.trim())) return res.status(400).json({ error: "Enter a valid 10-digit number" });
  if (!/^\S+@\S+\.\S+$/.test(email.trim())) return res.status(400).json({ error: "Enter a valid email address" });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });

  user.realName = name.trim();
  if (username) user.username = String(username).replace(/^@/, "").trim();
  user.realNumber = realNumber.trim();
  user.upiId = upiId.trim();
  user.email = email.trim();
  user.claimedBonus = true;

  const t = today();
  const bonusAmount = settings.dailyCheckinAmount;
  user.balance += bonusAmount;
  // Counts as today's daily check-in too, so it isn't double-claimed the same day.
  user.lastCheckinDate = t;
  user.checkinStreak = 1;
  await user.save();


  if (chatId && messageId) await editToMiniAppButton(chatId, messageId, telegramId);

  res.json({ success: true, amount: bonusAmount, balance: user.balance });
});

// ---------- SPIN WHEEL (referral chance reward) ----------

app.post("/api/spin/wheel", async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });
  if (!user.spinChances || user.spinChances <= 0) return res.status(400).json({ error: "No spin chances left" });

  const segments = settings.spinWheelSegments && settings.spinWheelSegments.length ? settings.spinWheelSegments : [10];
  const segmentIndex = Math.floor(Math.random() * segments.length);
  const reward = segments[segmentIndex];

  user.spinChances -= 1;
  user.balance += reward;
  await user.save();


  res.json({ segmentIndex, segments, reward, balance: user.balance, spinChancesLeft: user.spinChances });
});

// ---------- GIFT CODE ----------

app.post("/api/giftcode/claim", async (req, res) => {
  const { telegramId, code } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });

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
  await gift.save();

  user.balance += gift.amountPerUser;
  await user.save();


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
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });

  const min = settings.scratchCardMinReward;
  const max = settings.scratchCardMaxReward;
  const reward = Math.round((Math.random() * (max - min) + min) * 100) / 100;

  user.pendingScratchCards -= 1;
  user.balance += reward;
  await user.save();


  res.json({ success: true, reward, balance: user.balance, cardsLeft: user.pendingScratchCards });
});

// ---------- WITHDRAW — WALLET (instant) ----------

app.post("/api/withdraw", async (req, res) => {
  const { telegramId, walletNumber, gatewayId, amount } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });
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

  const payoutUrl = gateway.apiUrl.replace("{wallet}", walletNumber).replace("{amount}", payoutAmount);

  try {
    const response = await fetch(payoutUrl);
    const resultText = await response.text();
    const gatewayResult = parseGatewayResult(resultText);


    if (!gatewayResult.success) {
      // Gateway rejected the payout — refund nothing (balance was never deducted yet), just report.


      return res.status(400).json({ error: `Withdrawal failed: ${gatewayResult.reason}` });
    }

    user.balance -= amt;
    user.withdrawalsToday += 1;
    user.walletNumber = walletNumber;
    user.lastWalletWithdrawAt = new Date();
    await user.save();

    await WithdrawalLog.create({ telegramId, method: "wallet", amount: amt, gatewayName: gateway.name });


    res.json({ success: true, balance: user.balance, requestedAmount: amt, taxPercent, taxAmount, payoutAmount, gatewayResponse: resultText });
  } catch (err) {
    console.error("Gateway payout failed:", err.message);
    res.status(500).json({ error: "Gateway request failed, try again later" });
  }
});

// ---------- WITHDRAW — UPI (manual, admin-approved) ----------

app.post("/api/withdraw/upi", async (req, res) => {
  const { telegramId, upiId, amount } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });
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
  if (amt < settings.upiMin || amt > settings.upiMax) {
    return res.status(400).json({ error: `Amount must be between ₹${settings.upiMin} and ₹${settings.upiMax}` });
  }
  if (amt > user.balance) return res.status(400).json({ error: "Insufficient balance" });

  const taxPercent = settings.upiWithdrawTaxPercent || 0;
  const taxAmount = Math.round(((amt * taxPercent) / 100) * 100) / 100;
  const payoutAmount = Math.round((amt - taxAmount) * 100) / 100;

  user.balance -= amt;
  user.withdrawalsToday += 1;
  user.lastUpiWithdrawAt = new Date();
  await user.save();

  const reqDoc = await WithdrawalRequest.create({
    telegramId,
    upiId: cleanUpi,
    amount: amt,
    taxPercent,
    taxAmount,
    payoutAmount,
    status: "pending",
  });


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
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.banned) return res.status(403).json({ error: "You are banned by an admin. Please contact admin." });

  const settings = await Settings.getSettings();
  if (!settings.botEnabled) return res.status(403).json({ error: "Mini app is currently off" });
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
  if (denom > user.balance) return res.status(400).json({ error: "Insufficient balance" });

  // Atomically claim one unused code of this denomination — prevents two users
  // grabbing the same code in a race condition.
  const claimedCode = await GiftCardCode.findOneAndUpdate(
    { denomination: denom, claimed: false },
    { claimed: true, claimedBy: telegramId, claimedAt: new Date() },
    { new: true }
  );

  if (!claimedCode) return res.status(400).json({ error: "Is denomination ka koi code stock me nahi hai" });

  user.balance -= denom;
  user.withdrawalsToday += 1;
  user.lastGiftCardWithdrawAt = new Date();
  await user.save();

  await WithdrawalLog.create({ telegramId, method: "giftcard", amount: denom, gatewayName: "Google Play" });


  res.json({ success: true, code: claimedCode.code, denomination: denom, balance: user.balance });
});

// ---------- WITHDRAWAL HISTORY (for user dashboard) ----------

app.get("/api/withdrawals/:telegramId", async (req, res) => {
  const { telegramId } = req.params;
  const completed = await WithdrawalLog.find({ telegramId }).sort({ createdAt: -1 }).limit(50);
  const pendingUpi = await WithdrawalRequest.find({ telegramId, status: { $in: ["pending", "rejected"] } })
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
      method: "upi",
      gateway: "UPI",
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


app.post("/api/admin/channels/add", checkAdmin, (_req, res) => res.status(410).json({ error: "Channel integration is no longer available." }));


app.post("/api/admin/channels/remove", checkAdmin, async (req, res) => {
  const { channelId } = req.body;
  const settings = await Settings.getSettings();
  settings.channels = settings.channels.filter((c) => String(c._id) !== channelId);
  await settings.save();
  res.json(settings.channels);
});

app.post("/api/admin/channels/toggle-force", checkAdmin, (_req, res) => res.status(410).json({ error: "Channel integration is no longer available." }));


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
  const result = await User.updateMany({}, { $set: { balance: 0 } });
  res.json({ success: true, modifiedCount: result.modifiedCount });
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

app.post("/api/admin/captcha-channel", checkAdmin, (_req, res) => res.status(410).json({ error: "Channel integration is no longer available." }));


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

// Messaging and payout-channel administration removed; use the web admin panel.


app.post("/api/admin/balance/add", checkAdmin, async (req, res) => {
  const { telegramId, amount } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  user.balance += Number(amount);
  await user.save();

  res.json({ success: true, balance: user.balance });
});

app.post("/api/admin/balance/deduct", checkAdmin, async (req, res) => {
  const { telegramId, amount } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "User not found" });
  user.balance = Math.max(0, user.balance - Number(amount));
  await user.save();

  res.json({ success: true, balance: user.balance });
});

app.post("/api/admin/ban", checkAdmin, async (req, res) => {
  const { identifier } = req.body;
  if (!identifier) return res.status(400).json({ error: "User ID or username required" });
  const clean = identifier.replace(/^@/, "").trim();
  const user = await User.findOne({ $or: [{ telegramId: clean }, { username: clean }] });
  if (!user) return res.status(404).json({ error: "User not found" });
  user.banned = true;
  user.banReason = "Banned by admin";
  await user.save();
  res.json({ success: true, telegramId: user.telegramId });
});

app.get("/api/admin/users", checkAdmin, async (req, res) => {
  const users = await User.find().sort({ createdAt: -1 }).limit(200);
  res.json(users);
});

app.post("/api/admin/users/unban", checkAdmin, async (req, res) => {
  const { telegramId } = req.body;
  const user = await User.findOne({ telegramId });
  if (!user) return res.status(404).json({ error: "Not found" });
  user.banned = false;
  user.banReason = "";
  await user.save();
  res.json({ success: true });
});

app.post("/api/admin/giftcode/create", checkAdmin, async (req, res) => {
  const { maxClaims, amountPerUser } = req.body;
  if (!maxClaims || !amountPerUser) return res.status(400).json({ error: "maxClaims and amountPerUser required" });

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
  const list = await WithdrawalRequest.find().sort({ createdAt: -1 }).limit(100);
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

app.get("/api", (req, res) => res.send(`⚡ ${APP_NAME} backend is running.`));

// ---------- LOCAL DEV ----------
if (require.main === module) {


  app.listen(PORT, "0.0.0.0", () => console.log(`Earn Pe listening on port ${PORT}`));
  connectDB().catch(err => console.error("Initial database connection failed:", err.message));


}

module.exports = app;
