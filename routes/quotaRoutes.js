const express = require("express");
const { getQuotaState } = require("../services/quotaService");
const { logLine } = require("../utils/helpers");
const { ADS_ENABLED } = require("../config/env");

const router = express.Router();

router.get("/api/quota/status", async (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    const state = await getQuotaState(req);
    return res.json({ ok: true, ...state, ads_enabled: ADS_ENABLED });
  } catch (e) {
    logLine(`QUOTA status error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Unable to check quota" });
  }
});

module.exports = router;
