const fs = require('node:fs');
const path = require('node:path');
const g = require('./general');

const file = path.join(__dirname, '../data/stats-panels.json');
const refreshMs = 5 * 60 * 1000;
let busy = false;

function read() {
    if (!fs.existsSync(file)) return {};
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('stats-panels.json invalide');
    return data;
}
function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
    fs.renameSync(`${file}.tmp`, file);
}
async function embed(client, guild) {
    let fresh = guild;
    try { fresh = await client.guilds.fetch({ guild: guild.id, force: true, withCounts: true }); }
    catch (error) { console.error(`Actualisation stats ${guild.id} :`, error.message); }
    const members = fresh.memberCount ?? fresh.approximateMemberCount ?? guild.memberCount ?? guild.members.cache.size;
    const online = fresh.approximatePresenceCount ?? guild.presences.cache.filter(presence => ['online', 'idle', 'dnd'].includes(presence.status)).size;
    const voice = guild.voiceStates.cache.filter(state => state.channelId).size;
    const streaming = guild.voiceStates.cache.filter(state => state.channelId && state.streaming).size;
    const card = g.embed('Statistiques', [
        `*Membres :* **${members}**`,
        `*En ligne :* **${online}**`,
        `*En vocal :* **${voice}**`,
        `*En stream :* **${streaming}**`,
        `*Boosts :* **${guild.premiumSubscriptionCount || 0}**`
    ].join('\n'));
    card.setTitle(null).setColor(null);
    const botAvatar = client.user?.displayAvatarURL({ size: 64 });
    card.setAuthor({ name: `${guild.name} # Statistiques !`, ...(botAvatar ? { iconURL: botAvatar } : {}) });
    const thumbnail = client.user?.displayAvatarURL({ size: 256 }) || guild.iconURL({ size: 256 });
    if (thumbnail) card.setThumbnail(thumbnail);
    return card;
}
async function publish(message, client) {
    const guild = message.guild, channel = message.channel;
    if (!guild || !channel?.isTextBased()) throw new Error('La commande stats nécessite un salon textuel sur un serveur.');
    const data = read(), existingId = data[guild.id]?.[channel.id];
    const payload = { embeds: [await embed(client, guild)], allowedMentions: { parse: [], repliedUser: false } };
    if (existingId) {
        const existing = await channel.messages.fetch(existingId).catch(() => null);
        if (existing) {
            await existing.edit(payload);
            return g.reply(message, g.embed('📊 Stats actualisées', `[Voir le panneau qui se rafraîchit automatiquement](${existing.url})`));
        }
        delete data[guild.id][channel.id];
        if (!Object.keys(data[guild.id]).length) delete data[guild.id];
    }
    const sent = await message.reply(payload);
    data[guild.id] ||= {};
    data[guild.id][channel.id] = sent.id;
    try { write(data); }
    catch (error) { await sent.delete().catch(() => {}); throw error; }
    return sent;
}
async function refresh(client) {
    if (busy) return;
    busy = true;
    try {
        const data = read();
        let changed = false;
        for (const [guildId, panels] of Object.entries(data)) {
            const guild = client.guilds.cache.get(guildId);
            if (!guild) continue;
            const card = await embed(client, guild);
            for (const [channelId, messageId] of Object.entries(panels)) {
                const channel = await guild.channels.fetch(channelId).catch(() => null);
                const panel = channel?.isTextBased() ? await channel.messages.fetch(messageId).catch(() => null) : null;
                if (!panel) {
                    delete panels[channelId];
                    changed = true;
                    continue;
                }
                try { await panel.edit({ embeds: [card], allowedMentions: { parse: [] } }); }
                catch (error) { console.error(`Actualisation panneau stats ${guildId}/${channelId} :`, error.message); }
            }
            if (!Object.keys(panels).length) { delete data[guildId]; changed = true; }
        }
        if (changed) write(data);
    } finally { busy = false; }
}
async function start(client) {
    if (client.statsPanelsTimer) clearInterval(client.statsPanelsTimer);
    client.statsPanelsTimer = setInterval(() => refresh(client).catch(error => console.error('Panneaux stats :', error.message)), refreshMs);
    client.statsPanelsTimer.unref();
    await refresh(client);
}
module.exports = { publish, refresh, start, refreshMs };
