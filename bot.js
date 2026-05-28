const { Client, GatewayIntentBits } = require('discord.js');

let client = null;

/**
 * Starts the Discord bot.
 * @param {string} token      - Bot token from Discord Developer Portal
 * @param {string} channelId  - Target channel ID to listen to
 * @param {Function} onMessage - Callback with parsed message object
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

    client.on('messageCreate', (message) => {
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

      for (const [, att] of message.attachments) {
        const ct = att.contentType || '';
        const url = att.url;

        if (ct.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp)(\?|$)/i.test(url)) {
          msg.attachments.push({ type: 'image', url });
        } else if (ct.startsWith('video/') || /\.(mp4|webm|mov)(\?|$)/i.test(url)) {
          msg.attachments.push({ type: 'video', url });
        }
      }

      onMessage(msg);
    });

    client.login(token).catch((err) => {
      clearTimeout(timer);
      reject(new Error(`Connexion échouée : ${err.message}`));
    });
  });
}

/**
 * Disconnects and destroys the bot client.
 */
async function stop() {
  if (client) {
    client.removeAllListeners();
    await client.destroy().catch(() => {});
    client = null;
    console.log('[Bot] Déconnecté.');
  }
}

module.exports = { start, stop };
