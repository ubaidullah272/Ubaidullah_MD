const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pino = require("pino");

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} = require("@whiskeysockets/baileys");

function createSessionManager(
  baseDir,
  onMessage = async () => {},
  getOwnerSocket = () => null
) {
  const usersFile = path.join(baseDir, "data", "multi-users.json");
  const sessions = new Map();
  const pending = new Set();
  const reconnecting = new Set();
  const logger = pino({ level: "silent" });

  function loadUsers() {
    try {
      const data = JSON.parse(fs.readFileSync(usersFile, "utf8"));
      return Array.isArray(data.users) ? data.users : [];
    } catch {
      return [];
    }
  }

  let users = loadUsers();

  function saveUsers() {
    const temp = usersFile + ".tmp";
    fs.writeFileSync(temp, JSON.stringify({ users }, null, 2));
    fs.renameSync(temp, usersFile);
  }

  function normalizePhone(value) {
    const phone = String(value || "").replace(/\D/g, "");
    if (!/^\d{10,15}$/.test(phone)) {
      throw new Error("Invalid WhatsApp number");
    }
    return phone;
  }

  function publicUser(user) {
    return {
      id: user.id,
      phone: user.phone,
      name: user.name,
      role: user.role,
      blocked: user.blocked,
      status: user.status,
      createdAt: user.createdAt
    };
  }

  async function startUserSession(user) {
    if (!users.some(u => u.id === user.id) || user.removing || sessions.has(user.id) || user.blocked) return;

    const folder = path.join(baseDir, "sessions", "users", user.id);
    fs.mkdirSync(folder, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(folder);

    if (!state.creds.registered) {
      user.status = "not_linked";
      saveUsers();
      return;
    }

    const socket = makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: ["UBAIDULLAH_MD", "Chrome", "1.0.0"]
    });

    sessions.set(user.id, socket);
    socket.ev.on("creds.update", saveCreds);

    socket.ev.on("connection.update", update => {
      if (update.connection === "open") {
        user.status = "connected";
        saveUsers();
      }

      if (update.connection === "connecting") {
        user.status = "connecting";
        saveUsers();
      }

      if (update.connection === "close") {
        if (sessions.get(user.id) === socket) {
          sessions.delete(user.id);
        }

        const code = update.lastDisconnect?.error?.output?.statusCode;

        if (code === DisconnectReason.loggedOut) {
          user.status = "logged_out";
          saveUsers();
          return;
        }

        user.status = "reconnecting";
        saveUsers();

        if (!reconnecting.has(user.id)) {
          reconnecting.add(user.id);
          setTimeout(async () => {
            reconnecting.delete(user.id);
            try {
              await startUserSession(user);
            } catch (error) {
              console.error("User reconnect error:", error.message);
            }
          }, 5000);
        }
      }
    });

    socket.ev.on("messages.upsert", async ({ messages }) => {
      for (const message of messages) {
        if (!message.message || message.key.fromMe || user.blocked) continue;

        if (message.pushName) {
          user.name = message.pushName;
          saveUsers();
        }

        try {
          await onMessage(user, message, socket);
        } catch (error) {
          console.error("User message error:", error.message);
        }
      }
    });
  }

  async function createPairing(number) {
    const phone = normalizePhone(number);

    if (pending.has(phone)) {
      throw new Error("Pairing request already in progress");
    }

    pending.add(phone);

    let user;

    try {
      user = users.find(u => u.phone === phone);

      if (user?.blocked) throw new Error("This user is blocked");

      if (user?.status === "connected" || sessions.has(user?.id)) {
        throw new Error("This number already has an active session");
      }

      if (!user) {
        user = {
          id: crypto.randomUUID(),
          phone,
          name: "Unknown",
          role: "user",
          blocked: false,
          status: "starting",
          createdAt: new Date().toISOString()
        };

        users.push(user);
        saveUsers();
      }

      const folder = path.join(baseDir, "sessions", "users", user.id);
      fs.mkdirSync(folder, { recursive: true });

      const { state, saveCreds } = await useMultiFileAuthState(folder);

      if (state.creds.registered) {
        await startUserSession(user);
        throw new Error("This number is already registered; reconnecting session");
      }

      const socket = makeWASocket({
        auth: state,
        logger,
        printQRInTerminal: false,
        browser: ["UBAIDULLAH_MD", "Chrome", "1.0.0"]
      });

      sessions.set(user.id, socket);
      socket.ev.on("creds.update", saveCreds);

      socket.ev.on("connection.update", update => {
        if (update.connection === "open") {
          user.status = "connected";
          saveUsers();
        }

        if (update.connection === "connecting") {
          user.status = "connecting";
          saveUsers();
        }

        if (update.connection === "close") {
          if (sessions.get(user.id) === socket) {
            sessions.delete(user.id);
          }

          user.status = "disconnected";
          saveUsers();
        }
      });

      socket.ev.on("messages.upsert", async ({ messages }) => {
        for (const message of messages) {
          if (!message.message || message.key.fromMe || user.blocked) continue;

          if (message.pushName) {
            user.name = message.pushName;
            saveUsers();
          }

          try {
            await onMessage(user, message, socket);
          } catch (error) {
            console.error("User message error:", error.message);
          }
        }
      });

      try {
        const pairingCode = await socket.requestPairingCode(phone);
        user.status = "waiting";
        saveUsers();

        return {
          userId: user.id,
          pairingCode
        };
      } catch (error) {
        if (sessions.get(user.id) === socket) sessions.delete(user.id);
        socket.end(new Error("Pairing failed"));
        user.status = "pairing_failed";
        saveUsers();
        throw error;
      }
    } finally {
      pending.delete(phone);
    }
  }

  async function startExistingSessions() {
    for (const user of users) {
      if (user.blocked) continue;

      try {
        const folder = path.join(baseDir, "sessions", "users", user.id);
        if (!fs.existsSync(folder)) continue;

        const { state } = await useMultiFileAuthState(folder);
        if (state.creds.registered) {
          await startUserSession(user);
        }
      } catch (error) {
        console.error("Session restore error:", error.message);
      }
    }
  }

  function listUsers() {
    return users.map(publicUser);
  }

  async function setBlocked(id, blocked) {
    const user = users.find(u => u.id === id);
    if (!user) throw new Error("User not found");

    user.blocked = Boolean(blocked);
    saveUsers();

    let notificationSent = false;

    if (user.blocked) {
      try {
        const ownerSocket = getOwnerSocket();

        if (ownerSocket) {
          await ownerSocket.sendMessage(
            `${user.phone}@s.whatsapp.net`,
            {
              text: "⚠️ *UBAIDULLAH_MD BOT*\n\nآپ کو بوٹ کے مالک کی جانب سے بلاک کر دیا گیا ہے۔ اب آپ اس بوٹ کے کمانڈز استعمال نہیں کر سکیں گے۔\n\nمزید معلومات یا رابطے کے لیے ہمارے آفیشل چینل پر تشریف لائیں:\n\nhttps://whatsapp.com/channel/0029VbDwibU3LdQW7rLxdj3b"
            }
          );
          notificationSent = true;
        }
      } catch (error) {
        console.error("Block notification error:", error.message);
      }
    }

    return {
      user: publicUser(user),
      notificationSent
    };
  }


  async function removeUser(id) {
    const user = users.find(u => u.id === id);
    if (!user) throw new Error("User not found");

    if (pending.has(user.phone)) {
      throw new Error("Pairing is in progress. Try again later.");
    }

    user.removing = true;

    const socket = sessions.get(user.id);
    if (socket) {
      sessions.delete(user.id);
      try {
        await socket.logout();
      } catch (error) {
        console.error("User logout error:", error.message);
        try { socket.end(undefined); } catch {}
      }
    }

    reconnecting.delete(user.id);

    const folder = path.join(baseDir, "sessions", "users", user.id);
    fs.rmSync(folder, { recursive: true, force: true });

    users = users.filter(u => u.id !== id);
    saveUsers();

    return { success: true, removed: true };
  }

  return {
    createPairing,
    startExistingSessions,
    listUsers,
    setBlocked,
    removeUser
  };
}

module.exports = createSessionManager;
