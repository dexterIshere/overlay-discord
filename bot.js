const { Client, GatewayIntentBits } = require('discord.js');

let client = null;

/**
 * On démarre le bot Discord.
 * @param {string} token      - Le token du bot (depuis le portail dev Discord)
 * @param {string} channelId  - L'ID du salon qu'on veut écouter
 * @param {Function} onMessage - On rappelle ça à chaque message reçu
 */
async function start(token, channelId, onMessage) {
  if (client) {
    await stop();
  }

  return new Promise((resolve, reject) => {
    const TIMEOUT_MS = 15_000;

    const timer = setTimeout(() => {
      if (client) client.destroy().catch(() => {});
      reject(new Error('Timeout de connexion. Vérifiez votre token.'));
    }, TIMEOUT_MS);

    client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
      ]
    });

    client.once('ready', () => {
      clearTimeout(timer);
      console.log(`[Bot] Connecté en tant que ${client.user.tag}`);
      resolve();
    });

    client.on('error', (err) => {
      console.error('[Bot] Erreur :', err.message);
    });

    const handleMessage = (message) => {
      if (message.author.bot) return;
      if (message.channelId !== channelId) return;

      const msg = {
        id: message.id,
        author: message.author.username,
        avatar: message.author.displayAvatarURL({ size: 64, extension: 'png' }),
        content: message.content || '',
        timestamp: Date.now(),
        attachments: []
      };

      // Dédup : un même média peut venir du texte ET d'un embed Discord
      const seenUrls = new Set();
      const pushMedia = (att) => {
        if (!att || !att.url || seenUrls.has(att.url)) return;
        seenUrls.add(att.url);
        msg.attachments.push(att);
      };

      // Fichiers directement attachés (drag/drop, paste d'image)
      for (const [, att] of message.attachments) {
        const ct = att.contentType || '';
        const url = att.url;

        if (ct.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(url)) {
          pushMedia({ type: 'image', url });
        } else if (ct.startsWith('video/') || /\.(mp4|webm|mov)(\?|$)/i.test(url)) {
          pushMedia({ type: 'video', url });
        }
      }

      // Liens média collés en texte (ex. media.discordapp.net/.../x.gif).
      // Discord ne génère pas toujours d'embed pour ces liens déjà proxifiés,
      // donc on parse l'URL du contenu directement.
      for (const url of msg.content.match(/https?:\/\/\S+/gi) || []) {
        if (/\.(jpg|jpeg|png|gif|webp|avif)(\?|$)/i.test(url)) {
          pushMedia({ type: 'image', url });
        } else if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) {
          pushMedia({ type: 'video', url });
        }
      }

      // Embeds. On ne garde QUE les embeds média (Tenor/Giphy = gifv, image,
      // vidéo). Les embeds de type link/article/rich (prévisualisation de site,
      // YouTube, article…) ont une vignette mais ce ne sont PAS des médias :
      // on les ignore pour ne pas afficher de simples liens.
      for (const embed of message.embeds) {
        const type = embed.data?.type || embed.type || '';
        const vurl = embed.video?.url || embed.video?.proxyURL;
        const iurl = embed.image?.url || embed.image?.proxyURL;
        const turl = embed.thumbnail?.url || embed.thumbnail?.proxyURL;

        if (type === 'gifv' || type === 'video') {
          if (vurl) pushMedia({ type: 'video', url: vurl, loop: type === 'gifv' });
        } else if (type === 'image') {
          if (iurl) pushMedia({ type: 'image', url: iurl });
          else if (turl) pushMedia({ type: 'image', url: turl });
        }
      }

      // On n'affiche que les messages qui contiennent un média
      if (msg.attachments.length === 0) return;

      // On retire les URLs du texte (le média est déjà affiché à part) mais on
      // garde le commentaire de l'utilisateur, ex. "nathan c pas bien de feed".
      if (msg.content) {
        msg.content = msg.content
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/[ \t]{2,}/g, ' ')
          .trim();
      }

      onMessage(msg);
    };

    // Messages déjà affichés + timers d'attente d'embed en cours
    const sentIds = new Set();
    const pendingEmbeds = new Map(); // id → { timer, message }

    function flush(message) {
      if (sentIds.has(message.id)) return;
      sentIds.add(message.id);
      const pending = pendingEmbeds.get(message.id);
      if (pending) {
        clearTimeout(pending.timer);
        pendingEmbeds.delete(message.id);
      }
      handleMessage(message);
    }

    client.on('messageCreate', (message) => {
      if (message.author.bot) return;
      if (message.channelId !== channelId) return;

      const hasUrl = /https?:\/\/\S+/i.test(message.content);
      const hasEmbed = message.embeds.length > 0;
      const hasAttachment = message.attachments.size > 0;
      // Lien média direct dans le texte → pas besoin d'attendre un embed
      const hasDirectMedia =
        /https?:\/\/\S+\.(jpg|jpeg|png|gif|webp|avif|mp4|webm|mov)(\?|\s|$)/i.test(message.content);

      if (hasUrl && !hasEmbed && !hasAttachment && !hasDirectMedia) {
        const timer = setTimeout(() => flush(message), 3000);
        pendingEmbeds.set(message.id, { timer, message });
        return;
      }

      flush(message);
    });

    client.on('messageUpdate', (_oldMsg, newMsg) => {
      if (newMsg.author?.bot) return;
      if (newMsg.channelId !== channelId) return;
      if (sentIds.has(newMsg.id)) return;

      if (newMsg.embeds.length > 0 || newMsg.attachments.size > 0) {
        flush(newMsg);
      }
    });

    // Plafond mémoire (les 250 derniers IDs suffisent pour la dédup)
    setInterval(() => {
      if (sentIds.size > 500) {
        const arr = Array.from(sentIds);
        sentIds.clear();
        arr.slice(-250).forEach((id) => sentIds.add(id));
      }
    }, 60_000).unref?.();

    client.login(token).catch((err) => {
      clearTimeout(timer);
      reject(new Error(`Connexion échouée : ${err.message}`));
    });
  });
}

async function stop() {
  if (!client) return;
  const c = client;
  client = null;
  try { c.removeAllListeners(); } catch (_) {}
  try {
    await Promise.race([
      c.destroy(),
      new Promise((r) => setTimeout(r, 3000))
    ]);
  } catch (_) {}
  try { if (c.ws) c.ws.destroy?.({ closeCode: 1000, reset: true }); } catch (_) {}
  console.log('[Bot] Déconnecté.');
}

module.exports = { start, stop };
