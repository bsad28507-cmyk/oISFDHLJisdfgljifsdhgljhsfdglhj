const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '../data/previous-names.json');
function read() {
    if (!fs.existsSync(file)) return { users: {}, guilds: {} };
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('previous-names.json invalide');
    data.users ||= {};
    data.guilds ||= {};
    return data;
}
function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
    fs.renameSync(`${file}.tmp`, file);
}
function add(history, value) {
    if (typeof value !== 'string' || !value.trim()) return false;
    const name = value.trim();
    if (history.at(-1)?.name === name) return false;
    history.push({ name, at: Date.now() });
    if (history.length > 20) history.splice(0, history.length - 20);
    return true;
}
function trackUserUpdate(before, after) {
    if (!before?.id || before.id !== after?.id) return;
    const data = read();
    const record = data.users[after.id] ||= { usernames: [], globalNames: [] };
    record.usernames ||= [];
    record.globalNames ||= [];
    let changed = false;
    if (before.username !== after.username) {
        changed = add(record.usernames, before.username) || changed;
        changed = add(record.usernames, after.username) || changed;
    }
    if (before.globalName !== after.globalName) {
        changed = add(record.globalNames, before.globalName) || changed;
        changed = add(record.globalNames, after.globalName) || changed;
    }
    if (changed) write(data);
}
function trackMemberUpdate(before, after) {
    if (!after?.guild?.id || before?.nickname === after.nickname) return;
    const data = read();
    const members = data.guilds[after.guild.id] ||= {};
    const record = members[after.id] ||= { nicknames: [] };
    record.nicknames ||= [];
    let changed = false;
    changed = add(record.nicknames, before?.nickname) || changed;
    changed = add(record.nicknames, after.nickname) || changed;
    if (changed) write(data);
}
function get(guildId, user, member) {
    const data = read();
    const record = data.users[user.id] ||= { usernames: [], globalNames: [] };
    record.usernames ||= [];
    record.globalNames ||= [];
    let changed = add(record.usernames, user.username) || false;
    changed = add(record.globalNames, user.globalName) || changed;
    let nicknames = [];
    if (member) {
        const members = data.guilds[guildId] ||= {};
        const guildRecord = members[user.id] ||= { nicknames: [] };
        guildRecord.nicknames ||= [];
        changed = add(guildRecord.nicknames, member.nickname) || changed;
        nicknames = guildRecord.nicknames;
    } else nicknames = data.guilds[guildId]?.[user.id]?.nicknames || [];
    if (changed) write(data);
    return { usernames: record.usernames, globalNames: record.globalNames, nicknames };
}
module.exports = { trackUserUpdate, trackMemberUpdate, get };
