"use strict";
require("dotenv").config();
for (const name of ["MONGO_URI", "ADMIN_PASSWORD"]) {
  if (!process.env[name]?.trim()) throw new Error(`Missing required environment variable: ${name}`);
}
module.exports = {
  MONGO_URI: process.env.MONGO_URI.trim(),
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  DEV_VERIFY_PASSWORD: process.env.DEV_VERIFY_PASSWORD || process.env.ADMIN_PASSWORD,
};
