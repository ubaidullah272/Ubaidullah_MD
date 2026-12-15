const OWNER_PHONE = (process.env.OWNER_PHONE || "").replace(/\D/g, "");

function getMessageText(message) {
  const m = message.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ""
  ).trim();
}

async function handleMenuCommand(user, message, socket) {
  const text = getMessageText(message);
  if (!text.startsWith(".")) return;

  const command = text.split(/\s+/)[0].toLowerCase();
  const chat = message.key.remoteJid;

  const senderJid = message.key.participant || chat;
  const senderPhone = senderJid.split("@")[0].replace(/\D/g, "");
  const isOwner = OWNER_PHONE && senderPhone === OWNER_PHONE;

  let reply = "";

  if (command === ".menu") {
    reply = `*UBAIDULLAH_MD*

*MAIN MENU*
│✾├─⋄ .ownermenu
│✾├─⋄ .downloadmenu
│✾├─⋄ .groupmenu
│✾├─⋄ .islamicmenu
│✾├─⋄ .toolsmenu
│✾├─⋄ .links
│✾├─⋄ .help

*Hamara Pyara Islam*`;
  }

  else if (command === ".ownermenu") {
    reply = isOwner
      ? `*OWNER COMMANDS*
│✾├─⋄ .report
│✾├─⋄ .block
│✾├─⋄ .unblock
│✾├─⋄ .checkban
│✾├─⋄ .users
│✾├─⋄ .settings
│✾├─⋄ .logs
│✾├─⋄ .restart`
      : "معذرت، یہ کمانڈ صرف بوٹ کے مالک کے لیے ہے۔";
  }

  else if (command === ".downloadmenu") {
    reply = `*DOWNLOAD MENU*
│✾├─⋄ .apkdl
│✾├─⋄ .download
│✾├─⋄ .pinterest
│✾├─⋄ .song
│✾├─⋄ .facebook
│✾├─⋄ .tiktok
│✾├─⋄ .video
│✾├─⋄ .mp3

نوٹ: عام صارفین کے لیے صرف اسلامی مواد کی اجازت ہوگی۔`;
  }

  else if (command === ".groupmenu") {
    reply = `*GROUP MENU*
│✾├─⋄ .ginfo
│✾├─⋄ .glink
│✾├─⋄ .admins
│✾├─⋄ .hidetag
│✾├─⋄ .kick
│✾├─⋄ .promote
│✾├─⋄ .demote
│✾├─⋄ .tagall`;
  }

  else if (command === ".islamicmenu") {
    reply = `*ISLAMIC MENU*
│✾├─⋄ .ayatulkursi
│✾├─⋄ .ayah
│✾├─⋄ .tafsir
│✾├─⋄ .hijri
│✾├─⋄ .hadees
│✾├─⋄ .dua
│✾├─⋄ .darood
│✾├─⋄ .quran
│✾├─⋄ .namaz`;
  }

  else if (command === ".toolsmenu") {
    reply = `*TOOLS MENU*
│✾├─⋄ .date
│✾├─⋄ .weather
│✾├─⋄ .myinfo
│✾├─⋄ .alive
│✾├─⋄ .ping`;
  }

  else if (command === ".links") {
    reply = `*OFFICIAL LINKS*

اسلامی گروپ:
https://chat.whatsapp.com/ElFGHl55hrCCpdLSmMVkwX

آفیشل چینل:
https://whatsapp.com/channel/0029VbDwibU3LdQW7rLxdj3b`;
  }

  else if (command === ".help") {
    reply = "مدد کے لیے .menu لکھیں۔ مزید معلومات کے لیے آفیشل چینل دیکھیں۔\nhttps://whatsapp.com/channel/0029VbDwibU3LdQW7rLxdj3b";
  }

  if (reply) {
    await socket.sendMessage(chat, { text: reply }, { quoted: message });
  }
}

module.exports = handleMenuCommand;
