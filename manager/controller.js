const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { duration, id } = require('./rentals');
const { randomUUID } = require('node:crypto');
const embed = (title, description) => new EmbedBuilder().setColor(0xED1515).setTitle(`Protect • ${title}`).setDescription(description).setFooter({ text: 'Protect Gestion' });
async function validateToken(token) {
    let response;
    try { response = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(15000) }); }
    catch { throw new Error('Discord est indisponible. Réessaie avec le bouton.'); }
    if (!response.ok) throw new Error('Token de bot invalide ou refusé par Discord.');
    const user = await response.json();
    if (!user.bot) throw new Error('Un token de bot Discord est requis.');
    return user;
}
class Controller {
    constructor(client, config, rentals, supervisor, validate = validateToken, forbiddenTokens = []) {
        Object.assign(this, { client, config, rentals, supervisor, validate, forbiddenTokens }); this.activating = new Set(); this.removals = new Map(); this.setupSessions = new Map();
    }
    owner(userId) { return userId === this.config.ownerId; }
    async message(message) {
        if (message.author.bot) return;
        if (!message.guild && await this.setupMessage(message)) return;
        const prefix = /^!(?:help|remove)(?:\s|$)/i.test(message.content) ? '!' : this.config.prefix;
        if (!message.content.startsWith(prefix)) return;
        const args = message.content.slice(prefix.length).trim().split(/\s+/), command = args.shift()?.toLowerCase();
        if (!['create', 'mybot', 'renew', 'help', 'remove'].includes(command)) return;
        const reply = payload => message.reply({ ...(typeof payload === 'string' ? { content: payload } : payload), allowedMentions: { parse: [], repliedUser: false } });
        try {
            if (['create', 'renew', 'remove'].includes(command) && !this.owner(message.author.id)) throw new Error('Commande réservée au propriétaire du gestionnaire.');
            if (command === 'help') {
                const help = embed('Gestion des bots', 'Commandes disponibles pour tes bots personnels.').addFields(
                    { name: '!help', value: `Affiche ce menu. Disponible aussi avec \`${this.config.prefix}help\`.` },
                    { name: `${this.config.prefix}mybot`, value: 'Affiche tes bots, leur état, leur durée restante et leur lien d’invitation.' }
                );
                if (this.owner(message.author.id)) help.addFields(
                    { name: `${this.config.prefix}create @client <durée>`, value: 'Crée une location et envoie au client les étapes privées pour son token et son owner ID.\nExemple : `'+this.config.prefix+'create @client 30j`' },
                    { name: `${this.config.prefix}renew <ID location ou @client> <durée>`, value: 'Prolonge une location ou relance un bot expiré.\nExemple : `'+this.config.prefix+'renew @client 7j`' },
                    { name: '!remove <ID location ou @client>', value: 'Après confirmation, arrête le bot et supprime sa location ainsi que son token du gestionnaire. Les données du bot sont conservées sur l’hébergement.' },
                    { name: 'Durées', value: '`30m` • `2h` • `7j` • `30j` — de 1 minute à 365 jours par commande. Les commandes create et renew te sont réservées.' }
                );
                return reply({ embeds: [help] });
            }
            if (command === 'remove') {
                if (args.length !== 1) throw new Error('Utilise !remove @client ou !remove <ID location>.');
                const record = this.rentals.find(args[0]), nonce = randomUUID();
                for (const [key, value] of this.removals) if (value.expiresAt <= Date.now()) this.removals.delete(key);
                this.removals.set(nonce, { recordId: record.id, expiresAt: Date.now() + 60000 });
                return reply({ embeds: [embed('Retirer un bot', `**Client :** <@${record.clientId}>\n**Location :** \`${record.id}\`\n\nConfirmer l’arrêt du bot et la suppression de sa location et de son token du gestionnaire ? Les données du bot resteront sur l’hébergement.\nConfirmation valable une minute.`)],
                    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`mgr:remove:${record.id}:${nonce}`).setLabel('Confirmer le retrait').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId(`mgr:remove-cancel:${record.id}:${nonce}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary))] });
            }
            if (command === 'create') {
                if (args.length !== 2) throw new Error(`Utilise ${this.config.prefix}create @client 30j.`);
                const clientId = id(args[0]), time = duration(args[1]);
                const customer = await this.client.users.fetch(clientId);
                if (customer.bot) throw new Error('Choisis un client humain.');
                const record = this.rentals.create(clientId, time);
                try {
                    await customer.send({ embeds: [embed('Ton bot personnel', `Une location de **${args[1]}** a été créée pour toi.\nClique sur le bouton pour commencer les étapes privées : token du bot, puis ID Discord de son owner. Réponds directement aux messages du bot en MP.\n\nLa durée commence à l’activation. Ce lien est valable 24 heures. Active Server Members Intent, Message Content Intent et Presence Intent dans le portail développeur Discord avant l’activation.\n\n**ID de location :** \`${record.id}\``)],
                        components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`mgr:setup:${record.id}:${record.nonce}`).setLabel('Configurer mon bot').setStyle(ButtonStyle.Primary))], allowedMentions: { parse: [] } });
                } catch { this.rentals.store.mutate(all => { delete all[record.id]; }); throw new Error('Le client bloque les MP. Il doit les autoriser avant de recréer la location.'); }
                return reply({ embeds: [embed('Location créée', `Les étapes de configuration ont été envoyées en MP au client.\n**ID :** \`${record.id}\`\n**Durée :** ${args[1]}`)] });
            }
            if (command === 'renew') {
                if (args.length !== 2) throw new Error(`Utilise ${this.config.prefix}renew <ID location ou @client> 30j.`);
                const record = this.rentals.renew(args[0], duration(args[1]));
                await this.supervisor.tick();
                try { await (await this.client.users.fetch(record.clientId)).send({ embeds: [embed('Location renouvelée', `**Location :** \`${record.id}\`\n**Durée ajoutée :** ${args[1]}\n${record.expiresAt ? `**Nouvelle échéance :** <t:${Math.floor(record.expiresAt / 1000)}:F>` : 'La durée commencera après configuration de ton bot.'}`)], allowedMentions: { parse: [] } }); } catch { /* Le renouvellement reste enregistré si le client bloque les MP. */ }
                return reply('✅ Location renouvelée.');
            }
            let records = Object.values(this.rentals.store.read()).filter(r => this.owner(message.author.id) || r.clientId === message.author.id);
            if (args[0]) records = records.filter(r => r.id === args[0] || r.clientId === id(args[0]));
            if (!records.length) return reply('Aucun bot personnel trouvé.');
            let description = '';
            for (const record of records) {
                const status = record.expiresAt <= Date.now() ? 'Expiré' : record.state === 'pending' ? (record.signupExpiresAt <= Date.now() ? 'Invitation expirée' : 'À configurer') : record.state === 'failed' ? 'Démarrage en échec' : this.supervisor.children.has(record.id) ? 'Lancé' : 'En attente de lancement';
                const line = `**${status}** • Client <@${record.clientId}>\nID : \`${record.id}\`\n${record.botId ? `[Inviter le bot](https://discord.com/oauth2/authorize?client_id=${record.botId}&permissions=8&scope=bot%20applications.commands)\n` : ''}${record.expiresAt ? `Échéance : <t:${Math.floor(record.expiresAt / 1000)}:F>` : 'La durée commence à l’activation.'}\n\n`;
                if (description.length + line.length > 3500) { await reply({ embeds: [embed('Mes bots', description)] }); description = ''; }
                description += line;
            }
            if (description) await reply({ embeds: [embed('Mes bots', description)] });
        } catch (error) { await reply(`❌ ${error.message}`).catch(() => {}); }
    }
    async setupMessage(message) {
        const session = this.setupSessions.get(message.author.id);
        if (!session || message.reference?.messageId !== session.promptId) return false;
        const value = message.content.trim();
        const deleted = await message.delete().then(() => true).catch(() => false);
        const dm = message.channel;
        if (value.toLowerCase() === 'annuler') {
            clearTimeout(session.timer); this.setupSessions.delete(session.userId); session.token = '';
            await dm.send('Configuration annulée.').catch(() => {});
            return true;
        }
        if (session.stage === 'token') {
            const token = value.replace(/^Bot\s+/i, '');
            if (!/^[\w.-]{20,200}$/.test(token) || this.forbiddenTokens.includes(token)) {
                const prompt = await dm.send('❌ Token invalide ou réservé. Réponds à ce message avec le token du bot, ou écris « annuler ».').catch(() => null);
                if (prompt) session.promptId = prompt.id;
                return true;
            }
            session.token = token;
            if (!deleted) {
                session.stage = 'token_cleanup';
                const prompt = await dm.send('⚠️ Discord ne m’a pas permis de supprimer ta réponse. Supprime le message du token manuellement, puis réponds « supprimé » ici pour continuer.').catch(() => null);
                if (prompt) session.promptId = prompt.id;
                return true;
            }
            session.stage = 'owner';
            const prompt = await dm.send('👤 Réponds directement à ce message avec l’**ID Discord de l’owner du bot** (15 à 22 chiffres). Écris « annuler » pour arrêter.').catch(() => null);
            if (!prompt) { clearTimeout(session.timer); this.setupSessions.delete(session.userId); session.token = ''; return true; }
            session.promptId = prompt.id;
            return true;
        }
        if (session.stage === 'token_cleanup') {
            if (!['supprimé', 'supprime', 'delete'].includes(value.toLowerCase())) {
                const prompt = await dm.send('Supprime d’abord le message qui contient le token, puis réponds « supprimé ».').catch(() => null);
                if (prompt) session.promptId = prompt.id;
                return true;
            }
            session.stage = 'owner';
            const prompt = await dm.send('👤 Réponds directement à ce message avec l’**ID Discord de l’owner du bot** (15 à 22 chiffres). Écris « annuler » pour arrêter.').catch(() => null);
            if (!prompt) { clearTimeout(session.timer); this.setupSessions.delete(session.userId); session.token = ''; return true; }
            session.promptId = prompt.id;
            return true;
        }
        if (!/^\d{15,22}$/.test(value)) {
            const prompt = await dm.send('❌ L’ID doit contenir entre 15 et 22 chiffres. Réponds à ce message avec l’ID Discord de l’owner, ou écris « annuler ».').catch(() => null);
            if (prompt) session.promptId = prompt.id;
            return true;
        }
        clearTimeout(session.timer);
        this.setupSessions.delete(session.userId);
        const token = session.token;
        session.token = '';
        await this.activateSetup(session.recordId, session.nonce, session.userId, token, value, dm);
        return true;
    }
    async activateSetup(recordId, nonce, userId, token, ownerId, dm) {
        if (this.activating.has(recordId)) throw new Error('Activation déjà en cours.');
        this.activating.add(recordId);
        try {
            const record = this.rentals.store.read()[recordId];
            if (!record || record.clientId !== userId || record.nonce !== nonce || record.state !== 'pending' || record.signupExpiresAt <= Date.now()) throw new Error('Invitation expirée ou déjà utilisée. Relance la configuration depuis le bouton reçu en MP.');
            if (this.forbiddenTokens.includes(token)) throw new Error('Le token du gestionnaire ou du bot principal ne peut pas être utilisé.');
            const owner = await this.client.users.fetch(ownerId).catch(() => null);
            if (!owner || owner.bot) throw new Error('L’owner doit être un utilisateur Discord existant. Recommence avec le bouton reçu en MP.');
            const bot = await this.validate(token);
            if (bot.id === this.client.user.id) throw new Error('Le bot de gestion ne peut pas être loué. Recommence avec le bouton reçu en MP.');
            const active = this.rentals.activate(recordId, userId, nonce, token, ownerId, bot.id);
            await this.supervisor.tick();
            const latest = this.rentals.store.read()[recordId];
            await dm.send({ embeds: [embed('Activation enregistrée', `**Bot :** ${bot.username}\n**Owner :** <@${ownerId}>\n**Échéance :** <t:${Math.floor(active.expiresAt / 1000)}:F>\n\n${latest.state === 'failed' ? 'Le lancement a échoué : contacte le gestionnaire.' : 'Le lancement est en cours. Consulte +mybot pour son état.'}\n\n[Inviter ton bot avec slash](https://discord.com/oauth2/authorize?client_id=${bot.id}&permissions=8&scope=bot%20applications.commands)`)], allowedMentions: { parse: [] } });
        } catch (error) {
            await dm.send(`❌ ${error.message}`).catch(() => {});
        } finally { this.activating.delete(recordId); }
    }
    async interaction(interaction) {
        if (!interaction.customId?.startsWith('mgr:')) return;
        const [, action, recordId, nonce] = interaction.customId.split(':');
        try {
            if (['remove', 'remove-cancel'].includes(action)) {
                const confirmation = this.removals.get(nonce);
                if (!this.owner(interaction.user.id)) throw new Error('Retrait réservé au propriétaire du gestionnaire.');
                if (!interaction.isButton() || !confirmation || confirmation.recordId !== recordId || confirmation.expiresAt <= Date.now()) throw new Error('Confirmation expirée ou déjà utilisée. Relance !remove.');
                this.removals.delete(nonce);
                if (action === 'remove-cancel') return interaction.update({ content: 'Retrait annulé.', embeds: [], components: [] });
                await interaction.update({ content: 'Arrêt et retrait du bot…', embeds: [], components: [] });
                await this.supervisor.remove(recordId);
                return interaction.editReply({ content: '✅ Bot arrêté et location retirée. Son token a été supprimé du gestionnaire.', embeds: [], components: [] });
            }
            const record = this.rentals.store.read()[recordId];
            if (!record || record.clientId !== interaction.user.id || record.nonce !== nonce || record.state !== 'pending' || record.signupExpiresAt <= Date.now()) throw new Error('Invitation réservée à son client, expirée ou déjà utilisée.');
            if (interaction.isButton() && action === 'setup') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                if (this.setupSessions.has(interaction.user.id)) throw new Error('Une configuration est déjà en cours en MP. Écris « annuler » pour la fermer.');
                const dm = await interaction.user.createDM();
                const prompt = await dm.send('🔐 **Étape 1/2 — token du bot**\nRéponds directement à ce message avec le token. Le bot essaiera de supprimer ta réponse dès sa réception. Si Discord le bloque, il te demandera de la supprimer manuellement. Écris « annuler » pour arrêter.');
                const session = { userId: interaction.user.id, recordId, nonce, stage: 'token', token: '', promptId: prompt.id, timer: null };
                session.timer = setTimeout(() => {
                    if (this.setupSessions.get(session.userId) !== session) return;
                    this.setupSessions.delete(session.userId); session.token = '';
                    dm.send('Configuration expirée. Clique de nouveau sur « Configurer mon bot » pour recommencer.').catch(() => {});
                }, 10 * 60 * 1000);
                session.timer.unref?.();
                this.setupSessions.set(interaction.user.id, session);
                return interaction.editReply('Je t’ai envoyé l’étape de configuration en MP. Réponds directement au message du bot.');
            }
            if (!interaction.isButton()) return;
        } catch (error) {
            const payload = { content: `❌ ${error.message}`, allowedMentions: { parse: [] } };
            if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => {});
            else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    }
}
module.exports = { Controller, validateToken, embed };
