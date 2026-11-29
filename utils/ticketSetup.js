const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
    ChannelSelectMenuBuilder, RoleSelectMenuBuilder, ChannelType, MessageFlags, parseEmoji
} = require('discord.js');
const { randomUUID } = require('node:crypto');
const store = require('./serverConfigStore');
const tools = require('./managementTools');
const g = require('./general');

const prefix = 'cfg:ticketcfg:';
const pending = new Map();
const dashboards = new Map();
const textWaiters = new Map();
const dashboardKey = (guildId, userId) => `${guildId}:${userId}`;
const id = () => randomUUID().replace(/-/g, '').slice(0, 20);

function emojiOption(value) {
    if (!value) return undefined;
    const parsed = parseEmoji(value);
    if (!parsed) return undefined;
    return parsed.id ? { id: parsed.id, name: parsed.name, animated: parsed.animated } : { name: parsed.name };
}
function emojiText(value) { return emojiOption(value) ? `${value} ` : ''; }
function categoriesOf(config) { return Array.isArray(config.categories) ? config.categories.slice(0, 25) : []; }
function categoryOptions(categories) {
    return categories.map(category => ({
        label: String(category.name || 'Ticket').slice(0, 100),
        value: category.id,
        description: String(category.description || 'Ouvre un ticket dans cette catégorie.').slice(0, 100),
        ...(emojiOption(category.emoji) ? { emoji: emojiOption(category.emoji) } : {})
    }));
}
function dashboardPayload(guildId) {
    const config = store.get(guildId).tickets, categories = categoriesOf(config);
    const rows = [];
    const categoryRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${prefix}add-category`).setLabel('Ajouter une catégorie').setEmoji('➕').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`${prefix}manage-categories`).setLabel('Modifier / supprimer').setEmoji('🗂️').setStyle(ButtonStyle.Secondary));
    if (!categories.length && config.categoryId) categoryRow.addComponents(new ButtonBuilder().setCustomId(`${prefix}migrate`).setLabel('Créer « Support » depuis l’ancien réglage').setStyle(ButtonStyle.Secondary));
    rows.push(categoryRow);
    rows.push(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId(`${prefix}set-panel-channel`).setPlaceholder('Salon où publier le panneau')
        .setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)));
    rows.push(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId(`${prefix}set-log-channel`).setPlaceholder(config.logChannelId ? `Logs : ${config.logChannelId}` : 'Salon de logs (facultatif)')
        .setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)));
    rows.push(new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder()
        .setCustomId(`${prefix}set-staff-role`).setPlaceholder(config.staffRoleId ? 'Remplacer le rôle du staff' : 'Choisir le rôle du staff')
        .setMinValues(1).setMaxValues(1)));
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${prefix}toggle`).setLabel(config.enabled ? 'Désactiver' : 'Activer').setEmoji(config.enabled ? '⏸️' : '▶️').setStyle(config.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`${prefix}publish`).setLabel('Publier / actualiser').setEmoji('📨').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`${prefix}panel-text`).setLabel('Personnaliser le panneau').setEmoji('🎨').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`${prefix}clear-staff`).setLabel('Retirer le rôle').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`${prefix}clear-log`).setLabel('Retirer les logs').setStyle(ButtonStyle.Secondary)));
    const categorySummary = categories.length ? categories.map(category => `• ${emojiText(category.emoji)}**${category.name}** → <#${category.parentCategoryId || config.categoryId || '0'}>`).join('\n') : 'Aucune catégorie de ticket configurée.';
    const description = [
        `**État :** ${config.enabled ? '✅ Activé' : '⏸️ Désactivé'}`,
        `**Panneau :** ${config.panelChannelId ? `<#${config.panelChannelId}>` : 'à choisir'}`,
        `**Rôle staff :** ${config.staffRoleId ? `<@&${config.staffRoleId}>` : 'aucun'}`,
        `**Logs :** ${config.logChannelId ? `<#${config.logChannelId}>` : 'aucun'}`,
        '', '**Catégories de tickets :**', categorySummary,
        '', 'Ajoute des catégories, choisis leur catégorie Discord de création, puis publie le panneau. Les champs texte se règlent dans ce salon.'
    ].join('\n').replace(/<#0>/g, 'à définir');
    return { embeds: [g.embed('🎟️ Paramètres des tickets', description)], components: rows, allowedMentions: { parse: [] } };
}
async function open(message) {
    const sent = await message.reply(dashboardPayload(message.guild.id));
    dashboards.set(dashboardKey(message.guild.id, message.author.id), { channelId: sent.channelId, messageId: sent.id });
    return sent;
}
async function refreshDashboard(guild, userId, client) {
    const location = dashboards.get(dashboardKey(guild.id, userId));
    if (!location) return;
    const channel = await client.channels.fetch(location.channelId).catch(() => null);
    const message = channel?.isTextBased() ? await channel.messages.fetch(location.messageId).catch(() => null) : null;
    if (message) await message.edit(dashboardPayload(guild.id)).catch(() => {});
}
function panelPayload(config, guild) {
    const categories = categoriesOf(config);
    const embed = g.embed(config.panelTitle || '🎟️・Contactez-nous', config.panelDescription || 'Sélectionne la catégorie qui correspond à ta demande.');
    const icon = guild.iconURL({ size: 256 });
    if (icon) embed.setThumbnail(icon);
    const components = categories.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId('cfg:ticket-open').setPlaceholder('Sélectionne ta catégorie…').setMinValues(1).setMaxValues(1)
        .addOptions(categoryOptions(categories)))] : [];
    return { embeds: [embed], components, allowedMentions: { parse: [] } };
}
async function publishPanel(guild) {
    const config = store.get(guild.id).tickets;
    if (!config.panelChannelId) throw new Error('Choisis le salon du panneau dans le menu.');
    if (!categoriesOf(config).length) throw new Error('Ajoute au moins une catégorie avant de publier le panneau.');
    const channel = await guild.channels.fetch(config.panelChannelId).catch(() => null);
    if (!channel?.isTextBased() || !channel.permissionsFor(guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) throw new Error('Le salon du panneau est introuvable ou inaccessible au bot.');
    let sent = null;
    if (config.panelMessageId && config.panelMessageChannelId === channel.id) {
        const previous = await channel.messages.fetch(config.panelMessageId).catch(() => null);
        if (previous) sent = await previous.edit(panelPayload(config, guild));
    }
    if (!sent) sent = await channel.send(panelPayload(config, guild));
    store.mutate(guild.id, state => {
        state.tickets.panelChannelId = channel.id;
        state.tickets.panelMessageChannelId = channel.id;
        state.tickets.panelMessageId = sent.id;
    });
    return sent;
}
async function refreshPanel(guild) {
    const config = store.get(guild.id).tickets;
    if (config.panelChannelId && config.panelMessageId && categoriesOf(config).length) await publishPanel(guild).catch(error => console.error('Panneau tickets :', error.message));
}
async function ask(channel, userId, prompt, current, required = true, max = 1200) {
    const hint = current ? `\nValeur actuelle : ${current}\nEnvoie un point pour la garder.` : '';
    if (textWaiters.has(userId)) throw new Error('Une autre saisie de ticket est déjà ouverte pour toi. Termine-la avant de recommencer.');
    const message = await channel.send({ content: `✏️ **${prompt}**${hint}\nRéponds directement à ce message dans le salon.${max > 2000 ? ' Pour un texte long, envoie plusieurs réponses puis écris « terminé ».' : ''} Écris « annuler » pour arrêter.`, allowedMentions: { parse: [] } });
    return new Promise((resolve, reject) => {
        const waiter = { userId, channelId: channel.id, promptId: message.id, current, required, max, multiple: max > 2000, parts: [], resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
            if (textWaiters.get(userId) !== waiter) return;
            textWaiters.delete(userId);
            reject(new Error('Temps écoulé. Relance le menu des tickets pour reprendre.'));
        }, 180000);
        waiter.timer.unref?.();
        textWaiters.set(userId, waiter);
    });
}
async function beginCategory(interaction, existing = null) {
    const config = store.get(interaction.guildId).tickets;
    if (!existing && categoriesOf(config).length >= 25) throw new Error('Discord limite le panneau à 25 catégories.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        const channel = interaction.channel;
        if (!channel?.isTextBased()) throw new Error('Impossible d’écrire dans le salon de la commande.');
        await channel.send({ content: `🛠️ Configuration ${existing ? `de « ${existing.name} »` : 'd’une nouvelle catégorie de ticket'}. Réponds aux étapes dans ce salon.`, allowedMentions: { parse: [] } });
        const name = await ask(channel, interaction.user.id, '1/4 • Nom de la catégorie (ex. Gestion staff)', existing?.name || '', true, 80);
        const description = await ask(channel, interaction.user.id, '2/4 • Courte description affichée sur le panneau', existing?.description || '', true, 100);
        const emoji = await ask(channel, interaction.user.id, '3/4 • Émoji de la catégorie (ou `-` pour aucun)', existing?.emoji || '🎫', false, 50);
        const openingMessage = await ask(channel, interaction.user.id, '4/4 • Message de bienvenue envoyé dans le ticket. Tu peux écrire `{member}`.', existing?.openingMessage || 'Bonjour {member}, décris ta demande ici.', true, 1200);
        const normalizedEmoji = emoji === '-' ? '' : emoji;
        if (normalizedEmoji && !emojiOption(normalizedEmoji)) throw new Error('Émoji invalide. Recommence et envoie un émoji valide ou `-`.');
        const token = id();
        pending.set(token, { guildId: interaction.guildId, userId: interaction.user.id, data: { name, description, emoji: normalizedEmoji, openingMessage }, categoryId: existing?.id || null, dashboardKey: dashboardKey(interaction.guildId, interaction.user.id), createdAt: Date.now() });
        const timer = setTimeout(() => pending.delete(token), 5 * 60 * 1000); timer.unref?.();
        await interaction.editReply({ content: 'Choisis où les salons de cette catégorie seront créés, ou laisse le bot créer la catégorie Discord automatiquement.', components: [
            new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`${prefix}parent-select:${token}`).setPlaceholder('Catégorie Discord où créer les tickets').setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(1)),
            new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`${prefix}parent-auto:${token}`).setLabel('Créer la catégorie Discord automatiquement').setEmoji('✨').setStyle(ButtonStyle.Success), new ButtonBuilder().setCustomId(`${prefix}parent-cancel:${token}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary))
        ] });
    } catch (error) {
        await interaction.editReply({ content: `Je n’ai pas pu terminer la configuration : ${error.message}`, components: [] }).catch(() => {});
    }
}
async function beginPanelText(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        const channel = interaction.channel, config = store.get(interaction.guildId).tickets;
        if (!channel?.isTextBased()) throw new Error('Impossible d’écrire dans le salon de la commande.');
        await channel.send({ content: '🎨 Personnalisation du panneau de tickets. Réponds aux étapes dans ce salon.', allowedMentions: { parse: [] } });
        const title = await ask(channel, interaction.user.id, '1/2 • Titre du panneau', config.panelTitle || '🎟️・Contactez-nous', true, 256);
        const description = await ask(channel, interaction.user.id, '2/2 • Message général affiché avant les catégories', config.panelDescription || 'Sélectionne la catégorie qui correspond à ta demande.', true, 3500);
        store.mutate(interaction.guildId, state => { state.tickets.panelTitle = title; state.tickets.panelDescription = description; });
        await refreshPanel(interaction.guild);
        await refreshDashboard(interaction.guild, interaction.user.id, interaction.client);
        await interaction.editReply('✅ Texte du panneau enregistré et publié si un panneau existe déjà.');
    } catch (error) { await interaction.editReply(`Personnalisation annulée : ${error.message}`).catch(() => {}); }
}
async function saveCategory(interaction, token, parentId) {
    const entry = pending.get(token);
    if (!entry || entry.guildId !== interaction.guildId || entry.userId !== interaction.user.id || Date.now() - entry.createdAt > 5 * 60 * 1000) throw new Error('Cette configuration a expiré. Relance `ticket settings`.');
    const parent = await interaction.guild.channels.fetch(parentId).catch(() => null);
    if (!parent || parent.type !== ChannelType.GuildCategory) throw new Error('Catégorie Discord introuvable.');
    const current = store.get(interaction.guildId).tickets, categories = categoriesOf(current);
    if (categories.some(category => category.id !== entry.categoryId && category.name.toLowerCase() === entry.data.name.toLowerCase())) throw new Error('Une catégorie de ticket porte déjà ce nom.');
    const item = { id: entry.categoryId || id(), ...entry.data, parentCategoryId: parent.id };
    store.mutate(interaction.guildId, state => {
        const list = categoriesOf(state.tickets), index = list.findIndex(category => category.id === entry.categoryId);
        if (index >= 0) list[index] = item; else list.push(item);
        state.tickets.categories = list;
    });
    pending.delete(token);
    await refreshPanel(interaction.guild);
    await refreshDashboard(interaction.guild, interaction.user.id, interaction.client);
    return item;
}
async function authorize(interaction) {
    const member = typeof interaction.member?.permissions?.has === 'function' ? interaction.member : await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
    return tools.authorized(interaction.guild, interaction.user.id, member);
}
async function ephemeral(interaction, content, components = []) {
    const payload = { content, components, allowedMentions: { parse: [] }, flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) return interaction.editReply(payload);
    return interaction.reply(payload);
}
async function handle(interaction) {
    if (!interaction.customId?.startsWith(prefix)) return false;
    if (!interaction.guild || !(await authorize(interaction))) { await ephemeral(interaction, 'Accès réservé aux administrateurs, au propriétaire du serveur et aux owners de Protect.'); return true; }
    const [, , action, itemId] = interaction.customId.split(':');
    const config = store.get(interaction.guildId).tickets;
    if (action === 'add-category') { await beginCategory(interaction); return true; }
    if (action === 'migrate') {
        if (!config.categoryId || categoriesOf(config).length) throw new Error('Aucun ancien réglage à migrer, ou les catégories sont déjà configurées.');
        store.mutate(interaction.guildId, state => { state.tickets.categories = [{ id: id(), name: 'Support', description: 'Ouvre un ticket auprès de notre équipe.', emoji: '🎫', openingMessage: 'Bonjour {member}, décris ta demande ici.', parentCategoryId: config.categoryId }]; });
        await refreshPanel(interaction.guild); await refreshDashboard(interaction.guild, interaction.user.id, interaction.client);
        await ephemeral(interaction, '✅ Ancien réglage converti en catégorie **Support**.'); return true;
    }
    if (action === 'manage-categories') {
        const categories = categoriesOf(config);
        if (!categories.length) { await ephemeral(interaction, 'Aucune catégorie à modifier. Utilise **Ajouter une catégorie**.'); return true; }
        await ephemeral(interaction, 'Choisis la catégorie à modifier ou supprimer :', [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId(`${prefix}manage-category`).setPlaceholder('Choisir une catégorie')
            .setMinValues(1).setMaxValues(1).addOptions(categoryOptions(categories)))]); return true;
    }
    if (action === 'manage-category' && interaction.isStringSelectMenu()) {
        const category = categoriesOf(config).find(item => item.id === interaction.values[0]);
        if (!category) { await ephemeral(interaction, 'Catégorie introuvable.'); return true; }
        await ephemeral(interaction, `**${emojiText(category.emoji)}${category.name}**\n${category.description}\nSalon de création : ${category.parentCategoryId ? `<#${category.parentCategoryId}>` : 'non défini'}`, [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${prefix}edit-category:${category.id}`).setLabel('Modifier').setEmoji('✏️').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`${prefix}delete-category:${category.id}`).setLabel('Supprimer').setEmoji('🗑️').setStyle(ButtonStyle.Danger))]); return true;
    }
    if (action === 'edit-category') {
        const category = categoriesOf(config).find(item => item.id === itemId);
        if (!category) throw new Error('Catégorie de ticket introuvable.');
        await beginCategory(interaction, category); return true;
    }
    if (action === 'delete-category') {
        const category = categoriesOf(config).find(item => item.id === itemId);
        if (!category) throw new Error('Catégorie de ticket introuvable.');
        await interaction.update({ content: `Supprimer **${category.name}** du panneau ? Les salons Discord déjà créés et les tickets existants ne seront pas supprimés.`, components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${prefix}confirm-delete:${category.id}`).setLabel('Confirmer').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`${prefix}cancel`).setLabel('Annuler').setStyle(ButtonStyle.Secondary))], embeds: [], allowedMentions: { parse: [] } }); return true;
    }
    if (action === 'confirm-delete') {
        const name = categoriesOf(config).find(item => item.id === itemId)?.name;
        if (!name) throw new Error('Catégorie déjà supprimée.');
        store.mutate(interaction.guildId, state => { state.tickets.categories = categoriesOf(state.tickets).filter(item => item.id !== itemId); });
        await refreshPanel(interaction.guild); await refreshDashboard(interaction.guild, interaction.user.id, interaction.client);
        await interaction.update({ content: `✅ Catégorie **${name}** retirée. Les salons et tickets existants sont conservés.`, components: [], embeds: [] }); return true;
    }
    if (action === 'cancel') { await interaction.update({ content: 'Action annulée.', components: [], embeds: [] }); return true; }
    if (action === 'set-panel-channel' && interaction.isChannelSelectMenu()) {
        const previous = store.get(interaction.guildId).tickets;
        if (previous.panelMessageId && previous.panelMessageChannelId && previous.panelMessageChannelId !== interaction.values[0]) {
            const oldChannel = await interaction.guild.channels.fetch(previous.panelMessageChannelId).catch(() => null);
            const oldPanel = oldChannel?.isTextBased() ? await oldChannel.messages.fetch(previous.panelMessageId).catch(() => null) : null;
            if (oldPanel) await oldPanel.edit({ components: [] }).catch(() => {});
        }
        store.mutate(interaction.guildId, state => { state.tickets.panelChannelId = interaction.values[0]; state.tickets.panelMessageId = null; state.tickets.panelMessageChannelId = null; });
        await interaction.update(dashboardPayload(interaction.guildId)); return true;
    }
    if (action === 'set-log-channel' && interaction.isChannelSelectMenu()) {
        store.mutate(interaction.guildId, state => { state.tickets.logChannelId = interaction.values[0]; });
        await interaction.update(dashboardPayload(interaction.guildId)); return true;
    }
    if (action === 'set-staff-role' && interaction.isRoleSelectMenu()) {
        const role = await interaction.guild.roles.fetch(interaction.values[0]).catch(() => null);
        if (!role || role.id === interaction.guild.id || role.managed) throw new Error('Choisis un rôle de staff valide, différent de @everyone.');
        store.mutate(interaction.guildId, state => { state.tickets.staffRoleId = interaction.values[0]; });
        await interaction.update(dashboardPayload(interaction.guildId)); return true;
    }
    if (action === 'clear-staff' || action === 'clear-log') {
        store.mutate(interaction.guildId, state => { state.tickets[action === 'clear-staff' ? 'staffRoleId' : 'logChannelId'] = null; });
        await interaction.update(dashboardPayload(interaction.guildId)); return true;
    }
    if (action === 'toggle') {
        const next = !config.enabled;
        if (next && (!config.panelChannelId || !categoriesOf(config).length)) throw new Error('Choisis un salon de panneau et ajoute au moins une catégorie avant d’activer les tickets.');
        store.mutate(interaction.guildId, state => { state.tickets.enabled = next; });
        await interaction.update(dashboardPayload(interaction.guildId)); return true;
    }
    if (action === 'publish') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const sent = await publishPanel(interaction.guild);
        await refreshDashboard(interaction.guild, interaction.user.id, interaction.client);
        await interaction.editReply(`✅ Panneau ${sent.editable ? 'publié ou actualisé' : 'publié'} dans <#${sent.channelId}>.`); return true;
    }
    if (action === 'panel-text') { await beginPanelText(interaction); return true; }
    if (action === 'parent-select' && interaction.isChannelSelectMenu()) {
        const item = await saveCategory(interaction, itemId, interaction.values[0]);
        await interaction.update({ content: `✅ Catégorie **${item.name}** enregistrée dans <#${item.parentCategoryId}>. Le panneau est actualisé si un ancien panneau était publié.`, components: [], embeds: [] }); return true;
    }
    if (action === 'parent-auto') {
        const entry = pending.get(itemId);
        if (!entry || entry.guildId !== interaction.guildId || entry.userId !== interaction.user.id) throw new Error('Cette configuration a expiré.');
        await interaction.deferUpdate();
        const slug = entry.data.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'support';
        const channel = await interaction.guild.channels.create({ name: `🎫 ${slug}`.slice(0, 100), type: ChannelType.GuildCategory, reason: 'Configuration du système de tickets' });
        let item;
        try { item = await saveCategory(interaction, itemId, channel.id); }
        catch (error) { await channel.delete('Annulation de la création de la catégorie tickets').catch(() => {}); throw error; }
        await interaction.editReply({ content: `✅ Catégorie **${item.name}** enregistrée. Catégorie Discord créée : <#${channel.id}>.`, components: [], embeds: [] }); return true;
    }
    if (action === 'parent-cancel') {
        const entry = pending.get(itemId);
        if (entry && entry.userId === interaction.user.id) pending.delete(itemId);
        await interaction.update({ content: 'Configuration annulée. Aucune catégorie n’a été ajoutée.', components: [], embeds: [] }); return true;
    }
    return false;
}
async function onMessage(message) {
    if (message.author.bot) return false;
    const waiter = textWaiters.get(message.author.id);
    if (!waiter || message.channelId !== waiter.channelId || message.reference?.messageId !== waiter.promptId) return false;
    const text = message.content.trim();
    const finish = (value, error = null) => {
        clearTimeout(waiter.timer);
        textWaiters.delete(waiter.userId);
        if (error) waiter.reject(error); else waiter.resolve(value);
    };
    if (text.toLowerCase() === 'annuler') finish(null, new Error('Configuration annulée.'));
    else if (text === '.' && waiter.current) finish(String(waiter.current));
    else if (waiter.multiple && text.toLowerCase() === 'terminé') {
        const value = waiter.parts.join('\n');
        if (!value && waiter.required) finish(null, new Error('La réponse ne peut pas être vide. Relance le menu et réessaie.'));
        else finish(value);
    }
    else {
        const combined = [...waiter.parts, text].join('\n');
        if (!text && waiter.required) finish(null, new Error('La réponse ne peut pas être vide. Relance le menu et réessaie.'));
        else if (combined.length > waiter.max) finish(null, new Error(`Maximum ${waiter.max} caractères.`));
        else if (waiter.multiple) waiter.parts.push(text);
        else finish(text);
    }
    return true;
}
module.exports = { open, handle, onMessage, panelPayload, publishPanel };
