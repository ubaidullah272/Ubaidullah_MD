
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { rateLimit } = require("express-rate-limit");
const pino = require("pino");
const fs = require("fs");
const path = require("path");
const createSessionManager = require("./session-manager");
const handleMenuCommand = require("./menu-handler");

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} = require("@whiskeysockets/baileys");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "10kb" }));
app.use(cors({origin:"https://ubaidullah272.github.io",methods:["GET","POST","PUT","PATCH","DELETE","OPTIONS"],allowedHeaders:["Content-Type","x-owner-key"]}));

app.get("/owner.jpg", (req, res) => {
  res.sendFile(path.join(__dirname, "owner.jpg"));
});

app.use("/api", rateLimit({
  windowMs: 60000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false
}));

const OWNER_KEY = process.env.OWNER_KEY;
const OWNER_PHONE = (process.env.OWNER_PHONE || "").replace(/\D/g, "");

const authFolder = path.join(__dirname, "sessions", "owner-pairing");
const logger = pino({ level: "silent" });

let sock = null;
let status = "disconnected";
let pairingCode = null;
let starting = false;
let qrReady = false;

function waitForPairingReady(bot, timeoutMs = 30000) {
  if (qrReady) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      bot.ev.off("connection.update", onUpdate);
    };

    const onUpdate = (update) => {
      if (update.qr) {
        qrReady = true;
        cleanup();
        resolve();
      } else if (update.connection === "close") {
        cleanup();
        reject(new Error("WhatsApp connection closed before pairing was ready."));
      }
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("WhatsApp QR event timeout."));
    }, timeoutMs);

    bot.ev.on("connection.update", onUpdate);
  });
}


const sessionManager = createSessionManager(
  __dirname,
  async (user, message, userSocket) => {
    console.log("User message received:", user.phone);
    await handleMenuCommand(user, message, userSocket);
  },
  () => sock
);

// USER MANAGEMENT DATABASE
const usersFile = path.join(__dirname, "users.json");

let usersData = { users: [] };

function loadUsers() {
  try {
    if (fs.existsSync(usersFile)) {
      usersData = JSON.parse(fs.readFileSync(usersFile, "utf8"));
    }
    if (!Array.isArray(usersData.users)) {
      usersData = { users: [] };
    }
  } catch (error) {
    console.error("Users database error:", error.message);
    usersData = { users: [] };
  }
}

function saveUsers() {
  fs.writeFileSync(
    usersFile,
    JSON.stringify(usersData, null, 2)
  );
}

function registerUser(jid, name) {
  let user = usersData.users.find(u => u.jid === jid);

  if (!user) {
    user = {
      jid,
      name: name || "Unknown",
      phone: jid.split("@")[0],
      blocked: false,
      blockNoticeSent: false,
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString()
    };

    usersData.users.push(user);
  } else {
    user.name = name || user.name;
    user.lastSeen = new Date().toISOString();
  }

  saveUsers();
  return user;
}

loadUsers();

function ownerOnly(req, res, next) {
  if (!OWNER_KEY || req.headers["x-owner-key"] !== OWNER_KEY) {
    return res.status(401).json({
      message: "Owner access denied"
    });
  }
  next();
}

async function startBot() {
  if (sock) return sock;
  if (starting) throw new Error("Bot is already starting");

  starting = true;

  try {
    fs.mkdirSync(authFolder, { recursive: true });

    const { state, saveCreds } =
      await useMultiFileAuthState(authFolder);

    qrReady = false;

    const bot = makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: ["Ubuntu", "Chrome", "1.0.0"]
    });

    sock = bot;
    bot.ev.on("creds.update", saveCreds);

    bot.ev.on("connection.update", (update) => {
      if (update.qr) qrReady = true;

      console.log("CONNECTION EVENT:", {
        connection: update.connection,
        isNewLogin: update.isNewLogin,
        hasQR: !!update.qr,
        hasReceivedPendingNotifications: update.receivedPendingNotifications
      });

      if (update.connection === "open") {
        status = "connected";
        pairingCode = null;
        console.log("WhatsApp connected!");
      }

      if (update.connection === "connecting") {
        status = "connecting";
      }

      if (update.connection === "close") {
        status = "disconnected";
        sock = null;

        const disconnectError = update.lastDisconnect?.error;
        const code = disconnectError?.output?.statusCode;

        console.error("WhatsApp Disconnect Details:", disconnectError);
        console.error("Disconnect Status Code:", code);

        if (code !== DisconnectReason.loggedOut) {
          console.log("Connection closed. Restart backend to reconnect.");
        }
      }
    });


    // AUTOMATIC USER REGISTRATION
    bot.ev.on("messages.upsert", async ({ messages }) => {
      for (const msg of messages) {
        if (!msg.message) continue;

        const jid = msg.key.remoteJid;

        // Owner ke apne WhatsApp messages sirf self-chat mein process hon
        if (msg.key.fromMe) {
          const botPhone = (bot.user?.id || "").split(":")[0].replace(/\D/g, "");
          const selfChat = jid === bot.user?.id?.split(":")[0] + "@s.whatsapp.net";

          if (!botPhone || !selfChat) continue;

          try {
            await handleMenuCommand(
              { phone: botPhone, role: "owner" },
              msg,
              bot
            );
          } catch (error) {
            console.error("Owner self-chat error:", error.message);
          }
          continue;
        }

        if (!jid || jid === "status@broadcast" || jid.endsWith("@g.us")) {
          continue;
        }

        const name = msg.pushName || "Unknown";
        const user = registerUser(jid, name);

        if (user.blocked) continue;

        console.log("User registered:", name, jid);

        try {
          await handleMenuCommand(user, msg, bot);
        } catch (error) {
          console.error("Owner session menu error:", error.message);
        }

      }
    });

    return bot;
  } finally {
    starting = false;
  }
}

app.get("/", (req, res) => {
  res.send("UBAIDULLAH_MD Backend is Running!");
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

app.get("/api/status", ownerOnly, (req, res) => {
  res.json({
    bot: "UBAIDULLAH_MD",
    owner: "Ubaidullah BaLoch",
    status,
    pairingCode
  });
});


// BOT SETTINGS DATABASE
const settingsFile = path.join(__dirname, "data", "bot-settings.json");

const defaultSettings = {
  ownerAccess: "full",
  otherUsersAccess: "islamic_only",
  warningEnabled: true,
  activityLogs: true,
  commands: {}
};

function loadBotSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });

    if (fs.existsSync(settingsFile)) {
      const saved = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      return {
        ...defaultSettings,
        ...saved,
        commands: saved.commands && typeof saved.commands === "object"
          ? saved.commands : {}
      };
    }
  } catch (error) {
    console.error("Settings load error:", error.message);
  }

  return { ...defaultSettings };
}

let botSettings = loadBotSettings();

function saveBotSettings() {
  fs.writeFileSync(settingsFile, JSON.stringify(botSettings, null, 2));
}

// OWNER: VIEW SETTINGS
app.get("/api/settings", ownerOnly, (req, res) => {
  res.json({ success: true, settings: botSettings });
});

// OWNER: UPDATE SETTINGS
app.post("/api/settings", ownerOnly, (req, res) => {
  try {
    const body = req.body || {};

    if (body.commands !== undefined) {
      if (!body.commands || typeof body.commands !== "object" || Array.isArray(body.commands)) {
        return res.status(400).json({
          success: false,
          message: "Invalid commands settings."
        });
      }

      for (const [name, enabled] of Object.entries(body.commands)) {
        if (!/^[a-z0-9_-]{1,40}$/i.test(name) || typeof enabled !== "boolean") {
          return res.status(400).json({
            success: false,
            message: "Invalid command setting."
          });
        }
      }

      botSettings.commands = {
        ...botSettings.commands,
        ...body.commands
      };
    }

    if (body.warningEnabled !== undefined) {
      if (typeof body.warningEnabled !== "boolean") {
        return res.status(400).json({ success: false, message: "Invalid warning setting." });
      }
      botSettings.warningEnabled = body.warningEnabled;
    }

    if (body.activityLogs !== undefined) {
      if (typeof body.activityLogs !== "boolean") {
        return res.status(400).json({ success: false, message: "Invalid activity log setting." });
      }
      botSettings.activityLogs = body.activityLogs;
    }

    saveBotSettings();
    res.json({ success: true, settings: botSettings });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Settings save failed."
    });
  }
});

// PUBLIC USER PAIRING
app.post("/api/users/pair", async (req, res) => {
  try {
    const result = await sessionManager.createPairing(req.body.phone);
    res.json({
      success: true,
      ...result,
      message: "Enter this code in WhatsApp Linked Devices."
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// OWNER: LIST USERS
app.get("/api/users", ownerOnly, (req, res) => {
  res.json({ users: sessionManager.listUsers() });
});

// OWNER: BLOCK USER
app.post("/api/users/:id/block", ownerOnly, async (req, res) => {
  try {
    const result = await sessionManager.setBlocked(req.params.id, true);
    writeActivityLog("USER BLOCKED", "A user was blocked by owner.");
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(404).json({ success: false, message: error.message });
  }
});

// OWNER: REMOVE USER
app.delete("/api/users/:id", ownerOnly, async (req, res) => {
  try {
    const result = await sessionManager.removeUser(req.params.id);
    writeActivityLog("USER REMOVED", "A user was removed by owner.");
    res.json(result);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
});

// OWNER: UNBLOCK USER
app.post("/api/users/:id/unblock", ownerOnly, async (req, res) => {
  try {
    const result = await sessionManager.setBlocked(req.params.id, false);
    writeActivityLog("USER UNBLOCKED", "A user was unblocked by owner.");
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(404).json({ success: false, message: error.message });
  }
});

app.post("/api/pair", ownerOnly, async (req, res) => {
  try {
    if (!/^\d{10,15}$/.test(OWNER_PHONE)) {
      return res.status(400).json({
        message: "Owner phone is not configured."
      });
    }

    if (status === "connected") {
      return res.json({
        message: "Bot is already connected."
      });
    }

    const bot = await startBot();

    const { state } = await useMultiFileAuthState(authFolder);

    if (state.creds.registered) {
      return res.status(409).json({
        message: "This WhatsApp account is already registered. Do not pair again."
      });
    }


    await waitForPairingReady(bot);
    const code = await bot.requestPairingCode(OWNER_PHONE);

    pairingCode = code;
    status = "waiting";
    writeActivityLog("OWNER PAIRING CODE GENERATED", "Owner requested a WhatsApp pairing code.");

    res.json({
      pairingCode: code,
      message: "Enter this code in your WhatsApp Linked Devices."
    });

  } catch (error) {
    console.error("PAIRING ERROR:", {
      message: error.message,
      statusCode: error.output?.statusCode,
      data: error.data,
      stack: error.stack
    });

    res.status(500).json({
      message: "Pairing failed. Check Termux."
    });
  }
});

sessionManager.startExistingSessions().catch(error => {
  console.error("User session restore error:", error.message);
});



// ACTIVITY LOGS DATABASE
const activityLogsFile = path.join(__dirname, "data", "activity-logs.json");

function writeActivityLog(action, details = "") {
  try {
    fs.mkdirSync(path.dirname(activityLogsFile), { recursive: true });
    let logs = [];
    if (fs.existsSync(activityLogsFile)) {
      logs = JSON.parse(fs.readFileSync(activityLogsFile, "utf8"));
      if (!Array.isArray(logs)) logs = [];
    }
    logs.unshift({
      action: String(action).slice(0, 80),
      details: String(details).slice(0, 200),
      timestamp: new Date().toISOString()
    });
    fs.writeFileSync(activityLogsFile, JSON.stringify(logs.slice(0, 500), null, 2));
  } catch (error) {
    console.error("Activity log error:", error.message);
  }
}

// OWNER: VIEW ACTIVITY LOGS
app.get("/api/activity-logs", ownerOnly, (req, res) => {
  try {
    if (!fs.existsSync(activityLogsFile)) {
      return res.json({ success: true, logs: [] });
    }
    const logs = JSON.parse(fs.readFileSync(activityLogsFile, "utf8"));
    res.json({ success: true, logs: Array.isArray(logs) ? logs.slice(0, 500) : [] });
  } catch (error) {
    res.status(500).json({ success: false, message: "Activity logs load failed." });
  }
});


app.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log(" UBAIDULLAH_MD BACKEND STARTED");
  console.log(" Local: http://127.0.0.1:" + PORT);
  console.log("--------------------------------");
});
