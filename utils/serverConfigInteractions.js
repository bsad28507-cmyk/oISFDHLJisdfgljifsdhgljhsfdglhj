const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits: P, ChannelType } = require('discord.js');
const store = require('./serverConfigStore');
const tools = require('./managementTools');
const g = require('./general');
const settings = require('./settings');
const locks = new Set(), reportCooldown = new Map();
function safeRole(role, guild) {
    return role && role.id !== guild.id && !role.managed && role.editable && !require('./antiraid').danger(role.permissions);
}
function ticketAccess(guild, userId, member, ticket, staffOnly = false) {
    const staff = tools.authorized(guild, userId, member) || Boolean(store.get(guild.id).tickets.staffRoleId && member?.roles.cache.has(store.get(guild.id).tickets.staffRoleId));
    return staff || (!staffOnly && ticket?.ownerId === userId);
}
async function closeTicket(guild, channelId, reason) {
    const record = store.get(guild.id).openTickets[channelId];
    if (!record) throw new Error('Ce salon n’est pas un ticket.');
    const config = store.get(guild.id).tickets, channel = await guild.channels.fetch(channelId);
    if (config.logChannelId) {
        const log = await guild.channels.fetch(config.logChannelId);
        if (!log?.isTextBased()) throw new Error('Salon de logs des tickets indisponible.');
        await log.send({ embeds: [g.embed('Ticket fermé', `**Salon :** ${channel.name}\n**Membre :** <@${record.ownerId}>\n**Raison :** ${reason || 'Aucune'}\nLes messages du ticket ne sont pas archivés.`)], allowedMentions: { parse: [] } });
    }
    await channel.delete(`Ticket fermé : ${String(reason || 'Aucune raison').slice(0, 350)}`);
    store.mutate(guild.id, state => { delete state.openTickets[channelId]; });
}
async function handle(interaction) {
    if (interaction.isMessageContextMenuCommand?.() && interaction.commandName === 'Signaler le message') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const config = store.get(interaction.guildId).report;
        if (!config.enabled || settings.blacklisted(interaction.user.id)) { await interaction.editReply('Signalements désactivés ou accès refusé.'); return true; }
        const key = `${interaction.guildId}:${interaction.user.id}`, now = Date.now();
        for (const [id, time] of reportCooldown) if (now - time > 60000) reportCooldown.delete(id);
        if (reportCooldown.has(key)) { await interaction.editReply('Attends une minute entre les signalements.'); return true; }
        const message = interaction.targetMessage;
        if (!message.channel.permissionsFor(interaction.member)?.has(P.ViewChannel)) { await interaction.editReply('Message inaccessible.'); return true; }
        const channel = await interaction.guild.channels.fetch(config.logChannelId);
        await channel.send({ embeds: [g.embed('🚩 Signalement', `**Auteur du signalement :** <@${interaction.user.id}>\n**Auteur du message :** <@${message.author.id}>\n[Voir le message](${message.url})\n\n${(message.content || '[Sans texte]').slice(0, 2800)}`)], allowedMentions: { parse: [] } });
        reportCooldown.set(key, now); await interaction.editReply('Signalement envoyé à l’équipe.'); return true;
    }
    if (!interaction.customId?.startsWith('cfg:')) return false;
    if (!interaction.guild || settings.blacklisted(interaction.user.id)) { await interaction.reply({ content: 'Accès refusé.', flags: MessageFlags.Ephemeral }); return true; }
    if (interaction.customId.startsWith('cfg:ticketcfg:')) return require('./ticketSetup').handle(interaction);
    const [, action, id] = interaction.customId.split(':');
    if (interaction.isStringSelectMenu?.() && action === 'roles') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const menu = store.get(interaction.guildId).roleMenus[id];
        if (!menu || menu.messageId !== interaction.message.id || menu.channelId !== interaction.channelId || interaction.values.some(value => !menu.roleIds.includes(value))) { await interaction.editReply('Menu de rôles introuvable ou invalide.'); return true; }
        const member = await interaction.guild.members.fetch(interaction.user.id), roles = await interaction.guild.roles.fetch();
        if (menu.roleIds.some(id => !safeRole(roles.get(id), interaction.guild))) { await interaction.editReply('Un rôle du menu n’est plus attribuable sans risque. Un administrateur doit corriger le menu.'); return true; }
        const remove = menu.roleIds.filter(id => !interaction.values.includes(id) && member.roles.cache.has(id)), add = interaction.values.filter(id => !member.roles.cache.has(id));
        if (remove.length) await member.roles.remove(remove, 'Menu de rôles');
        if (add.length) await member.roles.add(add, 'Menu de rôles');
        await interaction.editReply('Rôles mis à jour.'); return true;
    }
    if ((interaction.isButton() || interaction.isStringSelectMenu?.()) && action === 'ticket-open') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const key = `${interaction.guildId}:${interaction.user.id}`;
        if (locks.has(key)) { await interaction.editReply('Création déjà en cours.'); return true; }
        locks.add(key);
        try {
            const state = store.get(interaction.guildId), config = state.tickets;
            if (!config.enabled) throw new Error('Tickets désactivés.');
            const selectedId = interaction.isStringSelectMenu?.() ? interaction.values?.[0] : null;
            const categories = Array.isArray(config.categories) ? config.categories : [];
            const category = selectedId ? categories.find(item => item.id === selectedId) : categories[0];
            if (selectedId && !category) throw new Error('Catégorie de ticket invalide. Relance le panneau.');
            const parentId = category?.parentCategoryId || config.categoryId;
            const parent = parentId ? await interaction.guild.channels.fetch(parentId).catch(() => null) : null;
            if (!parent || parent.type !== ChannelType.GuildCategory) throw new Error('La catégorie Discord de création est introuvable. Contacte le staff.');
            const existing = Object.entries(state.openTickets).find(([, record]) => record.ownerId === interaction.user.id);
            if (existing && await interaction.guild.channels.fetch(existing[0]).catch(() => null)) { await interaction.editReply(`Tu as déjà un ticket : <#${existing[0]}>.`); return true; }
            const overwrites = [{ id: interaction.guildId, deny: [P.ViewChannel] }, { id: interaction.guild.client.user.id, allow: [P.ViewChannel, P.SendMessages, P.ManageChannels] }, { id: interaction.user.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] }];
            if (config.staffRoleId) overwrites.push({ id: config.staffRoleId, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] });
            const slug = String(category?.name || 'ticket').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'ticket';
            const channelName = `${slug}-${interaction.user.username}`.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 95) || `ticket-${interaction.user.id}`;
            const channel = await interaction.guild.channels.create({ name: channelName, type: ChannelType.GuildText, parent: parent.id, permissionOverwrites: overwrites, reason: `Ticket ${category?.name || 'support'} demandé par un membre` });
            try {
                store.mutate(interaction.guildId, state => { if (existing) delete state.openTickets[existing[0]]; state.openTickets[channel.id] = { ownerId: interaction.user.id, claimedBy: null, createdAt: Date.now(), categoryId: category?.id || null }; });
                const welcome = String(category?.openingMessage || 'Bonjour {member}, décris ta demande ici.').replaceAll('{member}', `<@${interaction.user.id}>`).replaceAll('{server}', interaction.guild.name);
                await channel.send({ embeds: [g.embed(category ? `🎫 ${category.name}` : '🎫 Ticket ouvert', welcome)], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('cfg:ticket-close').setLabel('Fermer le ticket').setStyle(ButtonStyle.Danger))], allowedMentions: { parse: [], users: [interaction.user.id] } });
            } catch (error) { await channel.delete('Annulation ticket').catch(() => {}); store.mutate(interaction.guildId, state => { delete state.openTickets[channel.id]; }); throw error; }
            await interaction.editReply(`Ticket créé : <#${channel.id}>.`);
        } catch (error) { await interaction.editReply(`Création impossible : ${error.message}`); }
        finally { locks.delete(key); }
        return true;
    }
    if (interaction.isButton() && action === 'ticket-close') {
        const ticket = store.get(interaction.guildId).openTickets[interaction.channelId];
        if (!ticket || !ticketAccess(interaction.guild, interaction.user.id, interaction.member, ticket)) { await interaction.reply({ content: 'Accès refusé.', flags: MessageFlags.Ephemeral }); return true; }
        await interaction.reply({ content: 'Veux-tu vraiment fermer ce ticket ?', flags: MessageFlags.Ephemeral, components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('cfg:ticket-close-confirm').setLabel('Confirmer').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId('cfg:ticket-close-cancel').setLabel('Annuler').setStyle(ButtonStyle.Secondary))] }); return true;
    }
    if (interaction.isButton() && action === 'ticket-close-cancel') {
        await interaction.update({ content: 'Fermeture annulée.', components: [] }); return true;
    }
    if (interaction.isButton() && action === 'ticket-close-confirm') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const ticket = store.get(interaction.guildId).openTickets[interaction.channelId];
        const member = await interaction.guild.members.fetch(interaction.user.id);
        if (!ticketAccess(interaction.guild, interaction.user.id, member, ticket)) { await interaction.editReply('Accès refusé.'); return true; }
        await closeTicket(interaction.guild, interaction.channelId, 'Fermé par un membre du ticket.');
        await interaction.editReply('Ticket fermé.'); return true;
    }
    return false;
}
module.exports = { handle, closeTicket, ticketAccess, safeRole };
