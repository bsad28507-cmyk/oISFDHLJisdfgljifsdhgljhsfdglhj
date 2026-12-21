const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, StringSelectMenuBuilder, MessageFlags, ComponentType, ChannelType } = require('discord.js');
const { randomUUID } = require('node:crypto');
const settings = require('./settings');
const g = require('./general');
const configMessages = require('./configMessages');
const sessions = new Map(), textWaiters = new Map();
async function confirm(message, text, action, authorize = interaction => settings.isOwner(interaction.user.id)) {
    const key = randomUUID();
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`${key}:yes`).setLabel('Confirmer').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId(`${key}:no`).setLabel('Annuler').setStyle(ButtonStyle.Secondary));
    const sent = await message.reply({ content: text, components: [row], allowedMentions: { parse: [] } });
    const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 60000 });
    let finished = false;
    collector.on('collect', async interaction => {
        try {
            if (interaction.user.id !== message.author.id || !await authorize(interaction)) return await interaction.reply({ content: 'Ce menu est réservé à son auteur autorisé.', flags: MessageFlags.Ephemeral });
            if (finished) return await interaction.deferUpdate();
            finished = true;
            await interaction.update({ content: 'Traitement…', components: [] });
            if (interaction.customId.endsWith(':yes')) { const result = await action(); if (!result?.completionHandled) await sent.edit({ content: '✅ Action effectuée.', components: [] }); }
            else await sent.edit({ content: 'Action annulée.', components: [] });
            collector.stop();
        } catch (error) { collector.stop(); await sent.edit({ content: `❌ ${error.message}`, components: [], allowedMentions: { parse: [] } }).catch(() => {}); }
    });
    collector.on('end', () => { if (!finished) sent.edit({ content: 'Confirmation expirée.', components: [] }).catch(() => {}); });
}
async function form(message, title, fields, action, authorize = interaction => settings.isOwner(interaction.user.id)) {
    const key = randomUUID();
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ui:form:${key}:open`).setLabel('Configurer avec le menu').setStyle(ButtonStyle.Primary));
    const sent = await message.reply({ embeds: [g.embed(title, 'Ouvre le menu pour choisir les salons, rôles et options. Les textes libres se saisissent directement dans ce salon, étape par étape.')], components: [row], allowedMentions: { parse: [] } });
    const session = { key, title, fields, action, authorize, userId: message.author.id, guildId: message.guild?.id, values: Object.fromEntries(fields.map(field => [field.id, String(field.value ?? '').trim()])), current: 0, opened: false, messages: configMessages.create(message, sent), notice: '' };
    session.timer = setTimeout(() => {
        sessions.delete(key);
        cancelWaiter(session.userId, session.key);
        void session.messages.clear();
        if (session.dashboardInteraction) void configMessages.dismiss(session.dashboardInteraction);
    }, 15 * 60 * 1000);
    session.timer.unref?.();
    sessions.set(key, session);
    return sent;
}

function fieldType(field) {
    if (['channel', 'voice', 'category'].includes(field.type)) return 'channel';
    if (field.type) return field.type;
    const id = String(field.id).toLowerCase(), label = String(field.label).toLowerCase();
    if (id === 'enabled' || /on\s*\/\s*off/.test(label)) return 'boolean';
    if (/rôle|role/.test(label) || ['role', 'roles', 'staff', 'muterole'].includes(id)) return 'role';
    if (/salon|channel|catégorie|category|vocal|voice/.test(label) || ['channel', 'panel', 'logs', 'hub', 'category'].includes(id)) return 'channel';
    return 'text';
}
function channelTypes(field) {
    const value = `${field.id} ${field.label}`.toLowerCase();
    if (field.channelType === 'category' || field.type === 'category' || /catégorie|category/.test(value)) return [ChannelType.GuildCategory];
    if (field.channelType === 'voice' || field.type === 'voice' || /vocal|voice/.test(value)) return [ChannelType.GuildVoice];
    return [ChannelType.GuildText, ChannelType.GuildAnnouncement];
}
function valueSummary(field, value) {
    if (!value) return field.required ? 'À renseigner' : 'Non défini';
    if (fieldType(field) === 'channel' && /^\d{15,22}$/.test(value)) return `<#${value}>`;
    if (fieldType(field) === 'role') return value.split(',,').map(id => /^\d{15,22}$/.test(id) ? `<@&${id}>` : id).join(', ');
    return `\`${String(value).replace(/`/g, 'ˋ').slice(0, 400)}\``;
}
function render(session) {
    const field = session.fields[session.current];
    const current = session.values[field.id] || '';
    const rows = [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`ui:form:${session.key}:field`).setPlaceholder('Choisir un réglage à modifier')
        .setMinValues(1).setMaxValues(1).addOptions(session.fields.map((item, index) => ({
            label: String(item.label || item.id).slice(0, 100), value: String(index),
            description: valueSummary(item, session.values[item.id]).replace(/[`*]/g, '').slice(0, 100)
        }))))];
    const type = fieldType(field);
    if (type === 'channel') {
        rows.push(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
            .setCustomId(`ui:form:${session.key}:channel:${session.current}`)
            .setPlaceholder(String(field.label || 'Choisir un salon').slice(0, 150))
            .setChannelTypes(channelTypes(field)).setMinValues(field.required ? 1 : 0).setMaxValues(1)));
    } else if (type === 'role') {
        const multiple = /rôles|roles|séparés|plusieurs/i.test(field.label) || field.multiple;
        rows.push(new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder()
            .setCustomId(`ui:form:${session.key}:role:${session.current}`)
            .setPlaceholder(String(field.label || 'Choisir un rôle').slice(0, 150))
            .setMinValues(field.required ? 1 : 0).setMaxValues(multiple ? 25 : 1)));
    } else if (type === 'boolean') {
        rows.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ui:form:${session.key}:toggle:${session.current}:on`).setLabel('Activer').setStyle(current === 'on' ? ButtonStyle.Success : ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`ui:form:${session.key}:toggle:${session.current}:off`).setLabel('Désactiver').setStyle(current === 'off' ? ButtonStyle.Danger : ButtonStyle.Secondary)));
    } else {
        rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ui:form:${session.key}:text:${session.current}`).setLabel(session.waiting === session.current ? 'Réponse attendue…' : 'Saisir dans le salon').setEmoji('✏️').setStyle(ButtonStyle.Primary).setDisabled(session.waiting === session.current)));
    }
    const actions = [];
    if (!field.required && current) actions.push(new ButtonBuilder().setCustomId(`ui:form:${session.key}:clear:${session.current}`).setLabel('Vider').setStyle(ButtonStyle.Secondary));
    actions.push(new ButtonBuilder().setCustomId(`ui:form:${session.key}:save`).setLabel('Enregistrer').setEmoji('✅').setStyle(ButtonStyle.Success));
    actions.push(new ButtonBuilder().setCustomId(`ui:form:${session.key}:cancel`).setLabel('Annuler').setStyle(ButtonStyle.Danger));
    rows.push(new ActionRowBuilder().addComponents(actions));
    const description = [
        `**Réglage ${session.current + 1}/${session.fields.length} :** ${field.label}`,
        `**Valeur actuelle :** ${valueSummary(field, current)}`,
        `**Renseignés :** ${session.fields.filter(item => !item.required || Boolean(session.values[item.id]?.trim())).length}/${session.fields.length}`,
        '', session.notice || 'Choisis une option, un salon ou un rôle ci-dessous. Tu peux parcourir les réglages avec le premier menu.'
    ].join('\n');
    return { embeds: [g.embed(`⚙️ ${session.title}`, description)], components: rows, allowedMentions: { parse: [] } };
}
function discard(session) { clearTimeout(session.timer); sessions.delete(session.key); }
function cancelWaiter(userId, sessionKey) {
    const waiter = textWaiters.get(userId);
    if (!waiter || (sessionKey && waiter.session.key !== sessionKey)) return;
    clearTimeout(waiter.timer);
    textWaiters.delete(userId);
    waiter.resolve({ cancelled: true });
}
async function waitForText(session, channelId, field) {
    return new Promise(resolve => {
        const max = Math.min(field.max || 500, 2000);
        const userId = session.userId;
        const waiter = { userId, channelId, max, resolve, session, timer: null };
        waiter.timer = setTimeout(() => {
            if (textWaiters.get(userId) === waiter) textWaiters.delete(userId);
            resolve({ timeout: true });
        }, 180000);
        waiter.timer.unref?.();
        textWaiters.set(userId, waiter);
    });
}
async function onMessage(message) {
    if (message.author.bot) return false;
    const waiter = textWaiters.get(message.author.id);
    if (!waiter || message.channelId !== waiter.channelId) return false;
    waiter.session.messages.track(message);
    const text = message.content.trim();
    if (text.toLowerCase() === 'annuler') {
        clearTimeout(waiter.timer); textWaiters.delete(waiter.userId); waiter.resolve({ cancelled: true }); return true;
    }
    if (text.length > waiter.max) {
        clearTimeout(waiter.timer); textWaiters.delete(waiter.userId); waiter.resolve({ error: `Maximum ${waiter.max} caractères.` }); return true;
    }
    clearTimeout(waiter.timer); textWaiters.delete(waiter.userId); waiter.resolve({ value: text });
    return true;
}
async function handle(interaction) {
    if (!interaction.customId?.startsWith('ui:form:')) return false;
    const [, , key, action, rawIndex, toggleValue] = interaction.customId.split(':');
    if (action === 'open') await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    else if (!interaction.deferred && !interaction.replied) await interaction.deferUpdate();
    const session = sessions.get(key);
    if (!session || interaction.user.id !== session.userId || !(await session.authorize(interaction))) {
        const payload = { content: 'Ce menu a expiré ou tu n’es pas autorisé.', allowedMentions: { parse: [] } };
        if (action === 'open') await interaction.editReply({ ...payload, components: [] }).catch(() => {});
        else await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => {});
        return true;
    }
    if (action !== 'open' && session.dashboardMessageId && interaction.message?.id !== session.dashboardMessageId) {
        await interaction.followUp({ content: 'Ce menu de configuration a été remplacé.', flags: MessageFlags.Ephemeral }); return true;
    }
    if (action === 'open') {
        if (session.opened) { await interaction.editReply({ content: 'Ce menu de configuration est déjà ouvert.' }); return true; }
        session.opened = true;
        const sent = await interaction.editReply(render(session));
        session.dashboardMessageId = sent.id;
        session.dashboardInteraction = interaction;
        return true;
    }
    if (action === 'field' && interaction.isStringSelectMenu()) {
        session.current = Math.max(0, Math.min(session.fields.length - 1, Number(interaction.values[0]) || 0));
        session.notice = '';
        await interaction.editReply(render(session)); return true;
    }
    if (action === 'channel' && interaction.isChannelSelectMenu()) {
        const field = session.fields[Number(rawIndex)];
        if (!field) { await interaction.followUp({ content: 'Réglage introuvable.', flags: MessageFlags.Ephemeral }); return true; }
        session.values[field.id] = interaction.values.join(',,'); session.current = Number(rawIndex); session.notice = '';
        await interaction.editReply(render(session)); return true;
    }
    if (action === 'role' && interaction.isRoleSelectMenu()) {
        const field = session.fields[Number(rawIndex)];
        if (!field) { await interaction.followUp({ content: 'Réglage introuvable.', flags: MessageFlags.Ephemeral }); return true; }
        session.values[field.id] = interaction.values.join(',,'); session.current = Number(rawIndex); session.notice = '';
        await interaction.editReply(render(session)); return true;
    }
    if (action === 'toggle' && interaction.isButton()) {
        const field = session.fields[Number(rawIndex)];
        if (!field || !['on', 'off'].includes(toggleValue)) { await interaction.followUp({ content: 'Réglage invalide.', flags: MessageFlags.Ephemeral }); return true; }
        session.values[field.id] = toggleValue; session.current = Number(rawIndex); session.notice = '';
        await interaction.editReply(render(session)); return true;
    }
    if (action === 'clear' && interaction.isButton()) {
        const field = session.fields[Number(rawIndex)];
        if (!field || field.required) { await interaction.followUp({ content: 'Ce champ est obligatoire.', flags: MessageFlags.Ephemeral }); return true; }
        session.values[field.id] = ''; session.notice = 'Valeur supprimée.';
        await interaction.editReply(render(session)); return true;
    }
    if (action === 'text' && interaction.isButton()) {
        const index = Number(rawIndex), field = session.fields[index];
        if (!field) { await interaction.followUp({ content: 'Réglage introuvable.', flags: MessageFlags.Ephemeral }); return true; }
        if (textWaiters.has(interaction.user.id)) { await interaction.followUp({ content: 'Termine d’abord la saisie déjà ouverte dans le salon.', flags: MessageFlags.Ephemeral }); return true; }
        session.current = index; session.waiting = index; session.notice = 'Envoie simplement ta valeur dans ce salon, sans répondre au message du bot. La saisie expire après 3 minutes.';
        await interaction.editReply(render(session));
        try {
            const channel = interaction.channel, max = Math.min(field.max || 500, 2000);
            if (!channel?.isTextBased()) throw new Error('Impossible d’écrire dans le salon de la commande.');
            session.messages.track(await channel.send(`✏️ **${field.label}**\nEnvoie ta valeur dans ce salon : le prochain message que tu envoies sera utilisé. Pas besoin de répondre à ce message. Maximum ${max} caractères. Envoie « annuler » pour garder la valeur actuelle.`));
            if (sessions.get(session.key) !== session || session.saving) return true;
            const result = await waitForText(session, channel.id, field);
            if (session.saving || sessions.get(session.key) !== session) return true;
            if (result.value !== undefined) { session.values[field.id] = result.value.trim(); session.notice = 'Valeur enregistrée dans le menu.'; }
            else if (result.error) session.notice = `❌ ${result.error}`;
            else if (result.cancelled) session.notice = 'Saisie annulée ; la valeur précédente est conservée.';
            else session.notice = 'Délai dépassé. Rouvre la saisie depuis ce menu.';
        } catch (error) { session.notice = `Impossible de saisir dans ce salon : ${error.message}`; }
        session.waiting = null;
        await interaction.editReply(render(session)).catch(() => {});
        return true;
    }
    if (action === 'save' && interaction.isButton()) {
        const missing = session.fields.findIndex(field => field.required && !session.values[field.id]?.trim());
        if (missing >= 0) {
            session.current = missing; session.notice = `❌ Le champ « ${session.fields[missing].label} » est obligatoire.`;
            await interaction.editReply(render(session)); return true;
        }
        session.saving = true;
        session.waiting = null;
        cancelWaiter(session.userId, session.key);
        try {
            if (!(await session.authorize(interaction))) throw new Error('Accès retiré.');
            await session.action(Object.fromEntries(session.fields.map(field => [field.id, session.values[field.id] || ''])));
            discard(session);
            await configMessages.dismiss(interaction, { content: '✅ Modification enregistrée.', embeds: [], components: [] });
            await session.messages.clear();
        } catch (error) {
            session.saving = false;
            session.notice = `❌ ${error.message}`;
            await interaction.editReply(render(session)).catch(() => {});
        }
        return true;
    }
    if (action === 'cancel' && interaction.isButton()) {
        cancelWaiter(session.userId, session.key);
        discard(session);
        await configMessages.dismiss(interaction, { content: 'Configuration annulée.', embeds: [], components: [] });
        await session.messages.clear(); return true;
    }
    return false;
}
module.exports = { confirm, form, handle, onMessage };
